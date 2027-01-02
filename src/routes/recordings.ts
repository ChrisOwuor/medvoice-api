import { Router } from 'express';
import mongoose, { Types } from 'mongoose';
import type { HydratedDocument } from 'mongoose';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config';
import { requireAuth } from '../middleware/auth';
import { Recording } from '../models/Recording';
import { Room, type IRoom } from '../models/Room';
import { Pair } from '../models/Pair';
import { User } from '../models/User';
import { Transaction } from '../models/Transaction';
import { storage } from '../services/storage';
import { calcEarningCents } from '../services/earnings';
import { failRoom, roomSubmissionCommitted } from '../services/rooms';
import { presignS3Get, presignS3Put, verifyS3Object } from '../services/s3';

export const uploadRouter = Router();
const upload = multer({ dest: 'uploads/tmp', limits: { fileSize: 512 * 1024 * 1024 }, fileFilter: (_req, file, cb) => {
  if (['audio/webm', 'audio/mpeg', 'audio/webm;codecs=opus'].includes(file.mimetype.toLowerCase())) cb(null, true);
  else cb(new Error('Only audio/webm and audio/mpeg are accepted'));
} });
uploadRouter.use(async (_req, _res, next) => { try { await mkdir('uploads/tmp', { recursive: true }); next(); } catch (err) { next(err); } });
const paramsSchema = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) });

async function finalizeRecording(room: HydratedDocument<IRoom> | null, input: { storageKey: string; storageProvider: 'local' | 's3'; sizeBytes: number; mimeType: string; sha256?: string }) {
  if (!room?.startedAt || !room.endedAt || room.members.length !== 2) throw new Error('Room is missing recording participants or timestamps');
  const foundPair = room.pair ? await Pair.findById(room.pair).select('pairId members').lean() : null;
  let pairId = foundPair?.pairId;
  let pairMembers: Types.ObjectId[] = foundPair?.members ?? [];
  let recordingId = room.recordingId;
  if (!pairId || !recordingId) {
    let legacyPair = await Pair.findOne({ pairId: 'PAIR-LEGACY' });
    if (!legacyPair) legacyPair = await Pair.create({ pairId: 'PAIR-LEGACY' });
    legacyPair = await Pair.findByIdAndUpdate(legacyPair._id, { $inc: { lastRecordingNumber: 1 } }, { new: true });
    if (!legacyPair) throw new Error('Could not allocate a legacy recording ID');
    pairId = legacyPair.pairId;
    pairMembers = legacyPair.members;
    recordingId = `SCIL24-AUD-${pairId}-RECORDING${String(legacyPair.lastRecordingNumber).padStart(3, '0')}`;
    await Room.updateOne({ _id: room._id }, { $set: { pair: legacyPair._id, recordingId, recordingNumber: legacyPair.lastRecordingNumber, specialty: room.specialty || 'General', topic: room.topic || 'Legacy room' } });
  }
  if (!pairId) throw new Error('Room pair was not found');
  const measuredDurationSec = Math.max(0, Math.floor((room.endedAt.getTime() - room.startedAt.getTime() - (room.totalPausedMs || 0)) / 1000));
  const durationSec = Math.min(measuredDurationSec, 5460);
  const earningCents = calcEarningCents(Math.min(durationSec, 5400));
  const session = await mongoose.startSession();
  let result: { recordingId: string; url: string } | undefined;
  try {
    await session.withTransaction(async () => {
      const extension = input.mimeType.toLowerCase().startsWith('audio/webm') ? 'webm' : 'mp3';
      const originalName = `${recordingId}.${extension}`;
      const actualParticipantIds = new Set(room.members.map(member => member.toString()));
      const defaultCreditedTo = pairMembers.filter(member => !actualParticipantIds.has(member.toString()));
      const recording = new Recording({
        roomId: room._id, pairId,
        recordingId, specialty: room.specialty || 'General', topic: room.topic || 'Legacy room',
        participants: room.members, storageKey: input.storageKey, storageProvider: input.storageProvider, url: '',
        mimeType: input.mimeType, sizeBytes: input.sizeBytes,
        fileMetadata: { originalName, format: extension, contentType: input.mimeType, sizeBytes: input.sizeBytes },
        durationSec, ...(input.sha256 ? { sha256: input.sha256 } : {}), earningCents, defaultCreditedTo, reviewStatus: 'pending_review',
        startedAt: room.startedAt, endedAt: room.endedAt,
      });
      recording.url = storage.getUrl(recording.id);
      await recording.save({ session });
      const submitted = await Room.findOneAndUpdate({ _id: room._id, status: 'processing' }, { $set: { status: 'submitted', recording: recording._id } }, { new: true, session });
      if (!submitted) throw new Error('Room has already been submitted');
      const update = await User.updateMany({ _id: { $in: room.members } }, { $inc: { submittedCount: 1, 'balance.pendingCents': earningCents } }, { session });
      if (update.matchedCount !== 2) throw new Error('Could not credit every participant');
      await Transaction.insertMany(room.members.map(userId => ({ userId, recordingId: recording._id, type: 'earning_pending', amountCents: earningCents })), { session });
      if (defaultCreditedTo.length) {
        await User.updateMany({ _id: { $in: defaultCreditedTo } }, { $inc: { 'balance.defaultCents': earningCents } }, { session });
        await Transaction.insertMany(defaultCreditedTo.map(userId => ({ userId, recordingId: recording._id, type: 'pair_default', amountCents: earningCents })), { session });
      }
      result = { recordingId: recording.id, url: recording.url };
    });
  } finally { await session.endSession(); }
  return { ...result!, durationSec, earningCents, earningUsd: earningCents / 100 };
}

uploadRouter.post('/rooms/:id/recording', requireAuth, upload.single('audio'), async (req, res, next) => {
  const file = req.file;
  try {
    if (config.STORAGE_PROVIDER === 's3') return res.status(409).json({ error: 'Use the direct S3 upload endpoint for this server' });
    const { id } = paramsSchema.parse(req.params);
    const room = await Room.findById(id);
    if (!room) { if (file) await unlink(file.path).catch(() => undefined); return res.status(404).json({ error: 'Room not found' }); }
    if (!room.members.some(member => member.toString() === req.user!.id)) { if (file) await unlink(file.path).catch(() => undefined); return res.status(403).json({ error: 'Room members only' }); }
    if (room.status !== 'processing') { if (file) await unlink(file.path).catch(() => undefined); return res.status(409).json({ error: 'Room must be processing before upload' }); }
    if (!file) return res.status(400).json({ error: 'Audio file is required' });
    if (room.members.length !== 2 || !room.startedAt || !room.endedAt || !room.recordingId) return res.status(409).json({ error: 'Room is missing recording participants, ID, or timestamps' });
    const extension = file.mimetype.toLowerCase().startsWith('audio/webm') ? 'webm' : 'mp3';
    const pair = await Pair.findById(room.pair).select('pairId').lean();
    if (!pair) return res.status(409).json({ error: 'Room pair was not found' });
    const storageKey = `pairs/${pair.pairId}/${room.recordingId}.${extension}`;
    const saved = await storage.save(storageKey, createReadStream(file.path));
    await unlink(file.path).catch(() => undefined);
    const digest = createHash('sha256');
    await new Promise<void>((resolve, reject) => storage.getStream(saved.storageKey).on('data', chunk => digest.update(chunk)).on('error', reject).on('end', resolve));
    const sha256 = digest.digest('hex');
    const receipt = await finalizeRecording(room, { storageKey: saved.storageKey, storageProvider: 'local', sizeBytes: saved.sizeBytes, mimeType: file.mimetype, sha256 });
    roomSubmissionCommitted(id);
    res.status(201).json(receipt);
  } catch (err) {
    try { const { id } = paramsSchema.parse(req.params); await failRoom(id); } catch { /* invalid id */ }
    next(err);
  }
});

uploadRouter.post('/rooms/:id/recording/upload-intent', requireAuth, async (req, res, next) => {
  try {
    if (config.STORAGE_PROVIDER !== 's3') return res.status(409).json({ error: 'Direct S3 upload is not enabled' });
    const { id } = paramsSchema.parse(req.params);
    const input = z.object({ mimeType: z.enum(['audio/webm', 'audio/webm;codecs=opus', 'audio/mpeg']), sizeBytes: z.number().int().positive().max(512 * 1024 * 1024) }).parse(req.body);
    const room = await Room.findOne({ _id: id, members: req.user!.id, status: 'processing' }).populate('pair', 'pairId');
    if (!room) return res.status(404).json({ error: 'Uploadable room not found' });
    if (!room.startedAt || !room.endedAt || room.members.length !== 2) return res.status(409).json({ error: 'Room is missing recording details' });
    if (!room.recordingId || !room.pair) return res.status(409).json({ error: 'Legacy room upload is not available through direct S3 yet; contact an admin to migrate this active room' });
    const pairId = (room.pair as unknown as { pairId: string }).pairId;
    const extension = input.mimeType.startsWith('audio/webm') ? 'webm' : 'mp3';
    const objectKey = `pairs/${pairId}/${room.recordingId}.${extension}`;
    const signed = presignS3Put(objectKey, input.mimeType);
    await Room.updateOne({ _id: room._id, status: 'processing' }, { $set: { uploadObjectKey: objectKey, uploadMimeType: input.mimeType, uploadSizeBytes: input.sizeBytes } });
    return res.json({ recordingId: room.recordingId, fileName: `${room.recordingId}.${extension}`, uploadUrl: signed.url, headers: { 'Content-Type': input.mimeType }, expiresInSeconds: signed.expiresInSeconds });
  } catch (err) { next(err); }
});

uploadRouter.post('/rooms/:id/recording/complete-upload', requireAuth, async (req, res, next) => {
  try {
    if (config.STORAGE_PROVIDER !== 's3') return res.status(409).json({ error: 'Direct S3 upload is not enabled' });
    const { id } = paramsSchema.parse(req.params);
    const room = await Room.findOne({ _id: id, members: req.user!.id, status: 'processing' });
    if (!room || !room.uploadObjectKey || !room.uploadMimeType || !room.uploadSizeBytes) return res.status(409).json({ error: 'No pending S3 upload was found' });
    const verified = await verifyS3Object(room.uploadObjectKey, room.uploadSizeBytes, room.uploadMimeType);
    const receipt = await finalizeRecording(room, { storageKey: room.uploadObjectKey, storageProvider: 's3', sizeBytes: verified.sizeBytes, mimeType: verified.mimeType });
    roomSubmissionCommitted(id);
    return res.status(201).json(receipt);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('S3 object verification failed')) return res.status(409).json({ error: 'S3 has not confirmed this upload yet. Retry completing the upload.' });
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
        pairId: recording.pairId,
        recordingId: recording.recordingId,
        specialty: recording.specialty,
        topic: recording.topic,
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
        formUploadStatus: recording.formUploadStatus ?? 'pending',
        formUploadedAt: recording.formUploadedAt,
        partner: (recording.participants.find(person => person._id.toString() !== userId) as unknown as { name: string } | undefined)?.name ?? 'Unknown',
        url: recording.url,
      })),
    });
  } catch (err) { next(err); }
});

uploadRouter.post('/recordings/:id/form-uploaded', requireAuth, async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const recording = await Recording.findById(id);
    if (!recording) return res.status(404).json({ error: 'Recording not found' });
    if (req.user!.role !== 'admin' && !recording.participants.some(person => person.toString() === req.user!.id)) return res.status(403).json({ error: 'Recording access denied' });
    recording.formUploadStatus = 'uploaded';
    recording.formUploadedAt = new Date();
    recording.formUploadedBy = new mongoose.Types.ObjectId(req.user!.id);
    await recording.save();
    return res.json({ ok: true, formUploadStatus: recording.formUploadStatus, formUploadedAt: recording.formUploadedAt });
  } catch (err) { next(err); }
});

uploadRouter.get('/recordings/:id/audio', requireAuth, async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const recording = await Recording.findById(id);
    if (!recording) return res.status(404).json({ error: 'Recording not found' });
    if (req.user!.role !== 'admin' && !recording.participants.some(p => p.toString() === req.user!.id)) return res.status(403).json({ error: 'Recording access denied' });
    const download = req.query.download === '1';
    if (recording.storageProvider === 's3') return res.redirect(302, presignS3Get(recording.storageKey, recording.fileMetadata?.originalName ?? `${recording.recordingId}.webm`, download));
    const size = await storage.getSize(recording.storageKey);
    const range = req.headers.range;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', recording.mimeType);
    if (download) res.setHeader('Content-Disposition', `attachment; filename="${(recording.fileMetadata?.originalName ?? 'recording.webm').replace(/["\\\r\n]/g, '_')}"`);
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

