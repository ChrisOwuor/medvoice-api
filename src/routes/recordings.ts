import { Router } from 'express';
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config';
import { requireAuth } from '../middleware/auth';
import { Recording } from '../models/Recording';
import { Room } from '../models/Room';
import { User } from '../models/User';
import { Transaction } from '../models/Transaction';
import { storage } from '../services/storage';
import { calcEarningCents } from '../services/earnings';
import { failRoom, roomSubmissionCommitted } from '../services/rooms';

export const uploadRouter = Router();
const upload = multer({ dest: 'uploads/tmp', limits: { fileSize: 100 * 1024 * 1024 }, fileFilter: (_req, file, cb) => {
  if (['audio/webm', 'audio/mpeg', 'audio/webm;codecs=opus'].includes(file.mimetype.toLowerCase())) cb(null, true);
  else cb(new Error('Only audio/webm and audio/mpeg are accepted'));
} });
uploadRouter.use(async (_req, _res, next) => { try { await mkdir('uploads/tmp', { recursive: true }); next(); } catch (err) { next(err); } });
const paramsSchema = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) });

uploadRouter.post('/rooms/:id/recording', requireAuth, upload.single('audio'), async (req, res, next) => {
  const file = req.file;
  try {
    const { id } = paramsSchema.parse(req.params);
    const room = await Room.findById(id);
    if (!room) { if (file) await unlink(file.path).catch(() => undefined); return res.status(404).json({ error: 'Room not found' }); }
    if (!room.creator.equals(req.user!.id)) { if (file) await unlink(file.path).catch(() => undefined); return res.status(403).json({ error: 'Room creator only' }); }
    if (room.status !== 'processing') { if (file) await unlink(file.path).catch(() => undefined); return res.status(409).json({ error: 'Room must be processing before upload' }); }
    if (!file) return res.status(400).json({ error: 'Audio file is required' });
    if (room.members.length !== 2 || !room.startedAt || !room.endedAt) return res.status(409).json({ error: 'Room is missing recording participants or timestamps' });
    const extension = file.mimetype.toLowerCase().startsWith('audio/webm') ? 'webm' : 'mp3';
    const storageKey = `${room.id}.${extension}`;
    const saved = await storage.save(storageKey, createReadStream(file.path));
    await unlink(file.path).catch(() => undefined);
    const digest = createHash('sha256');
    await new Promise<void>((resolve, reject) => storage.getStream(saved.storageKey).on('data', chunk => digest.update(chunk)).on('error', reject).on('end', resolve));
    const sha256 = digest.digest('hex');
    const durationSec = Math.min(Math.max(0, Math.floor((room.endedAt.getTime() - room.startedAt.getTime()) / 1000)), config.MAX_RECORDING_SEC);
    const earningCents = calcEarningCents(durationSec);
    const session = await mongoose.startSession();
    let recordingId = '';
    try {
      await session.withTransaction(async () => {
        const originalName = file.originalname.replace(/\\/g, '/').split('/').pop()!.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255) || `recording.${extension}`;
        const recording = new Recording({ roomId: room._id, participants: room.members, storageKey: saved.storageKey, url: '', mimeType: file.mimetype, sizeBytes: saved.sizeBytes, fileMetadata: { originalName, format: extension, contentType: file.mimetype, sizeBytes: saved.sizeBytes }, durationSec, sha256, earningCents, reviewStatus: 'pending_review', startedAt: room.startedAt, endedAt: room.endedAt });
        recording.url = storage.getUrl(recording.id);
        await recording.save({ session });
        const submitted = await Room.findOneAndUpdate({ _id: room._id, status: 'processing' }, { $set: { status: 'submitted', recording: recording._id } }, { new: true, session });
        if (!submitted) throw new Error('Room has already been submitted');
        const update = await User.updateMany({ _id: { $in: room.members } }, { $inc: { submittedCount: 1, 'balance.pendingCents': earningCents } }, { session });
        if (update.matchedCount !== 2) throw new Error('Could not credit every participant');
        await Transaction.insertMany(room.members.map(userId => ({ userId, recordingId: recording._id, type: 'earning_pending', amountCents: earningCents })), { session });
        recordingId = recording.id;
      });
    } finally { await session.endSession(); }
    roomSubmissionCommitted(id);
    res.status(201).json({ recordingId, url: storage.getUrl(recordingId), durationSec, earningCents, earningUsd: earningCents / 100 });
  } catch (err) {
    try { const { id } = paramsSchema.parse(req.params); await failRoom(id); } catch { /* invalid id */ }
    next(err);
  }
});

uploadRouter.get('/recordings/mine', requireAuth, async (req, res, next) => {
  try {
    const query = z.object({ page: z.coerce.number().int().positive().default(1), limit: z.coerce.number().int().positive().max(100).default(20), status: z.enum(['pending_review', 'approved', 'rejected']).optional() }).parse(req.query);
    const userId = req.user!.id;
    const baseFilter = { participants: userId };
    const filter = query.status ? { ...baseFilter, reviewStatus: query.status } : baseFilter;
    const [recordings, total, pendingReview, approved, rejected] = await Promise.all([
      Recording.find(filter).populate('participants', 'name').sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      Recording.countDocuments(filter),
      Recording.countDocuments({ ...baseFilter, reviewStatus: 'pending_review' }),
      Recording.countDocuments({ ...baseFilter, reviewStatus: 'approved' }),
      Recording.countDocuments({ ...baseFilter, reviewStatus: 'rejected' }),
    ]);
    res.json({
      page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit),
      counts: { total: pendingReview + approved + rejected, pendingReview, approved, rejected },
      recordings: recordings.map(recording => ({
        id: recording._id.toString(),
        durationSec: recording.durationSec,
        sizeBytes: recording.sizeBytes,
        fileMetadata: recording.fileMetadata ?? { originalName: 'recording', format: recording.mimeType.includes('webm') ? 'webm' : 'mp3', contentType: recording.mimeType, sizeBytes: recording.sizeBytes },
        mimeType: recording.mimeType,
        startedAt: recording.startedAt,
        endedAt: recording.endedAt,
        earningCents: recording.earningCents,
        earningUsd: recording.earningCents / 100,
        createdAt: recording.createdAt,
        reviewStatus: recording.reviewStatus,
        partner: (recording.participants.find(person => person._id.toString() !== userId) as unknown as { name: string } | undefined)?.name ?? 'Unknown',
        url: recording.url,
      })),
    });
  } catch (err) { next(err); }
});uploadRouter.get('/recordings/:id/audio', requireAuth, async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const recording = await Recording.findById(id);
    if (!recording) return res.status(404).json({ error: 'Recording not found' });
    if (req.user!.role !== 'admin' && !recording.participants.some(p => p.toString() === req.user!.id)) return res.status(403).json({ error: 'Recording access denied' });
    const size = await storage.getSize(recording.storageKey);
    const range = req.headers.range;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', recording.mimeType);
    if (!range) { res.setHeader('Content-Length', size); storage.getStream(recording.storageKey).pipe(res); return; }
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) return res.status(416).end();
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start > end || start >= size) return res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
    res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`).setHeader('Content-Length', end - start + 1);
    storage.getStream(recording.storageKey, { start, end }).pipe(res);
  } catch (err) { next(err); }
});

