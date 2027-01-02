import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { Room } from '../models/Room';
import { Pair } from '../models/Pair';
import { Specialty } from '../models/Specialty';
import { createRoom, joinRoom, confirmRoomAudio, startRoom, endRecordingRoom, retryRoomUpload, setRecordingPaused, cancelRecordingRoom } from '../services/rooms';
import { emitRoomCancelled } from '../services/realtime';

export const roomsRouter = Router();
const idSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid room id');
roomsRouter.use(requireAuth);
roomsRouter.use((req, res, next) => req.user?.role === 'admin' ? res.status(403).json({ error: 'Room actions are not available to admins' }) : next());

roomsRouter.post('/', async (req, res, next) => {
  try {
    const input = z.object({ pairId: z.string().trim().toUpperCase().regex(/^PAIR-[A-Z0-9-]{1,30}$/), specialty: z.string().trim().min(1).max(120), topic: z.string().trim().min(1).max(120), rtcProvider: z.enum(['webrtc', 'agora']).default('webrtc') }).parse(req.body);
    if (!(await Specialty.exists({ name: input.specialty }))) return res.status(400).json({ error: 'Choose a medical specialty from the available list' });
    const room = await createRoom(req.user!.id, input);
    return res.status(201).json({ id: room.id });
  } catch (err) {
    if (err instanceof Error && err.message === 'PAIR_NOT_ASSIGNED') return res.status(403).json({ error: 'You must be assigned to the selected pair to create a room' });
    next(err);
  }
});

roomsRouter.post('/:id/join', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id); const userId = new mongoose.Types.ObjectId(req.user!.id);
    const room = await joinRoom(id, req.user!.id);
    if (room) return res.json({ id: room.id, status: room.status });
    const existing = await Room.findById(id); if (!existing) return res.status(404).json({ error: 'Room not found' });
    return res.status(409).json({ error: existing.members.some(m => m.equals(userId)) ? 'Already joined' : existing.members.length >= 2 ? 'Room is full' : 'Room is closed' });
  } catch (err) { next(err); }
});

roomsRouter.get('/:id', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id);
    const room = await Room.findById(id).populate('members', 'name').populate('recording', 'earningCents');
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (!room.members.some(member => (member as unknown as { _id: mongoose.Types.ObjectId })._id.toString() === req.user!.id)) return res.status(403).json({ error: 'Room members only' });
    const members = room.members.map(member => {
      const populated = member as unknown as { _id: mongoose.Types.ObjectId; name: string };
      const memberId = populated._id.toString();
      return { id: memberId, name: populated.name, confirmed: room.confirmed.some(confirmed => confirmed.toString() === memberId) };
    });
    const recording = room.recording as unknown as { _id: mongoose.Types.ObjectId; earningCents: number } | undefined;
    const pair = await Pair.findById(room.pair).select('pairId').lean();
    res.json({
      id: room.id,
      pairId: pair?.pairId ?? '',
      recordingId: room.recordingId,
      specialty: room.specialty,
      topic: room.topic,
      rtcProvider: room.rtcProvider ?? 'webrtc',
      creatorId: room.creator.toString(),
      status: room.status,
      startedAt: room.startedAt,
      endedAt: room.endedAt,
      paused: Boolean(room.pausedAt),
      totalPausedMs: (room.totalPausedMs || 0) + (room.pausedAt ? Math.max(0, Date.now() - room.pausedAt.getTime()) : 0),
      serverNow: new Date().toISOString(),
      members,
      recording: recording?._id ? { id: recording._id.toString(), earningCents: recording.earningCents } : undefined,
    });
  } catch (err) { next(err); }
});
roomsRouter.post('/:id/pause', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id);
    const input = z.object({ paused: z.boolean() }).parse(req.body);
    const room = await setRecordingPaused(id, req.user!.id, input.paused);
    if (!room) return res.status(409).json({ error: 'Room is not recording or you are not a member' });
    return res.json({ id, status: room.status, paused: Boolean(room.pausedAt), totalPausedMs: room.totalPausedMs || 0 });
  } catch (err) { next(err); }
});
roomsRouter.post('/:id/confirm-audio', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id); const userId = new mongoose.Types.ObjectId(req.user!.id);
    z.object({ consentConfirmed: z.literal(true) }).parse(req.body);
    const room = await Room.findOne({ _id: id, members: userId });
    if (!room) return res.status(404).json({ error: 'Room not found or you are not a member' });
    if (room.confirmed.some(x => x.equals(userId))) return res.json({ id, status: room.status, confirmed: room.confirmed.length });
    const result = await confirmRoomAudio(id, req.user!.id);
    if (!result) return res.status(409).json({ error: 'Room is not accepting audio confirmations' });
    res.json({ id, status: result.status, confirmed: result.confirmed.length });
  } catch (err) { next(err); }
});

roomsRouter.post('/:id/start', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id);
    const room = await startRoom(id, req.user!.id);
    if (!room) { const existing = await Room.findById(id); if (!existing) return res.status(404).json({ error: 'Room not found' }); if (!existing.creator.equals(req.user!.id)) return res.status(403).json({ error: 'Room creator only' }); return res.status(409).json({ error: 'Both participants must confirm audio before recording starts' }); }
    res.json({ id: room.id, status: room.status, startedAt: room.startedAt, pairId: room.pair ? (await Pair.findById(room.pair).select('pairId').lean())?.pairId : undefined, recordingId: room.recordingId });
  } catch (err) { next(err); }
});

roomsRouter.post('/:id/end', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id); const existing = await Room.findById(id);
    if (!existing) return res.status(404).json({ error: 'Room not found' });
    if (!existing.members.some(member => member.toString() === req.user!.id)) return res.status(403).json({ error: 'Room members only' });
    if (existing.status === 'processing') return res.json({ id, status: existing.status, endedAt: existing.endedAt });
    const ended = await endRecordingRoom(id, req.user!.id);
    if (ended) return res.json({ id, status: ended.status, endedAt: ended.endedAt, endReason: ended.endReason });
    return res.status(409).json({ error: `Room cannot be ended while ${existing.status}` });
  } catch (err) { next(err); }
});

roomsRouter.post('/:id/cancel-recording', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id);
    const cancelled = await cancelRecordingRoom(id, req.user!.id);
    if (cancelled) return res.json({ id, status: cancelled.status });
    const existing = await Room.findById(id);
    if (!existing) return res.status(404).json({ error: 'Room not found' });
    if (!existing.members.some(member => member.toString() === req.user!.id)) return res.status(403).json({ error: 'Room members only' });
    return res.status(409).json({ error: `Room cannot be cancelled while ${existing.status}` });
  } catch (err) { next(err); }
});

roomsRouter.post('/:id/retry-upload', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id);
    const room = await retryRoomUpload(id, req.user!.id);
    if (room) return res.json({ id: room.id, status: room.status });
    const existing = await Room.findById(id);
    if (!existing) return res.status(404).json({ error: 'Room not found' });
    if (!existing.creator.equals(req.user!.id)) return res.status(403).json({ error: 'Room creator only' });
    return res.status(409).json({ error: `Room cannot retry upload while ${existing.status}` });
  } catch (err) { next(err); }
});
roomsRouter.delete('/:id', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id);
    const room = await Room.findOne({ _id: id, creator: req.user!.id });
    if (!room) {
      const exists = await Room.exists({ _id: id });
      if (!exists) return res.status(404).json({ error: 'Room not found' });
      return res.status(403).json({ error: 'Room creator only' });
    }
    if (!['waiting', 'joined', 'audio_check'].includes(room.status)) return res.status(409).json({ error: 'A room can only be cancelled before recording starts' });
    const deleted = await Room.findOneAndDelete({ _id: id, creator: req.user!.id, status: { $in: ['waiting', 'joined', 'audio_check'] } });
    if (!deleted) return res.status(409).json({ error: 'Room state changed; refresh and try again' });
    emitRoomCancelled(id);
    return res.json({ id, cancelled: true });
  } catch (err) { next(err); }
});
