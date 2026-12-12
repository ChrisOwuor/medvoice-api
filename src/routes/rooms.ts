import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { config } from '../config';
import { requireAuth } from '../middleware/auth';
import { Room } from '../models/Room';
import { createRoom, joinRoom, confirmRoomAudio, startRoom, endRecordingRoom, retryRoomUpload } from '../services/rooms';
import { emitRoomCancelled } from '../services/realtime';

export const roomsRouter = Router();
const idSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid room id');
roomsRouter.use(requireAuth);
roomsRouter.use((req, res, next) => req.user?.role === 'admin' ? res.status(403).json({ error: 'Room actions are not available to admins' }) : next());

roomsRouter.post('/', async (req, res, next) => {
  try { const room = await createRoom(req.user!.id); res.status(201).json({ id: room.id }); }
  catch (err) { next(err); }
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
    res.json({
      id: room.id,
      creatorId: room.creator.toString(),
      status: room.status,
      startedAt: room.startedAt,
      endedAt: room.endedAt,
      maxSec: config.MAX_RECORDING_SEC,
      serverNow: new Date().toISOString(),
      members,
      recording: recording?._id ? { id: recording._id.toString(), earningCents: recording.earningCents } : undefined,
    });
  } catch (err) { next(err); }
});
roomsRouter.post('/:id/confirm-audio', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id); const userId = new mongoose.Types.ObjectId(req.user!.id);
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
    res.json({ id: room.id, status: room.status, startedAt: room.startedAt, maxSec: config.MAX_RECORDING_SEC });
  } catch (err) { next(err); }
});

roomsRouter.post('/:id/end', async (req, res, next) => {
  try {
    const id = idSchema.parse(req.params.id); const existing = await Room.findById(id);
    if (!existing) return res.status(404).json({ error: 'Room not found' });
    if (!existing.creator.equals(req.user!.id)) return res.status(403).json({ error: 'Room creator only' });
    if (existing.status === 'processing') return res.json({ id, status: existing.status, endedAt: existing.endedAt });
    const ended = await endRecordingRoom(id, 'manual', req.user!.id);
    if (ended) return res.json({ id, status: ended.status, endedAt: ended.endedAt, endReason: ended.endReason });
    return res.status(409).json({ error: `Room cannot be ended while ${existing.status}` });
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