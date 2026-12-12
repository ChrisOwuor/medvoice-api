import mongoose, { Types } from 'mongoose';
import { config } from '../config';
import { Room } from '../models/Room';
import { emitRoomCancelled, emitRoomChanged } from './realtime';

const timers = new Map<string, ReturnType<typeof setTimeout>>();
let roomCleanupTimer: ReturnType<typeof setInterval> | undefined;
let cleanupRunning = false;

export async function createRoom(creatorId: string) {
  const creator = objectId(creatorId);
  const room = await Room.create({ creator, members: [creator], confirmed: [], status: 'waiting' });
  emitRoomChanged(room.id);
  return room;
}

export async function joinRoom(roomId: string, userId: string) {
  const room = await Room.findOneAndUpdate({ _id: roomId, status: { $in: ['waiting', 'joined'] }, members: { $ne: objectId(userId) }, $expr: { $lt: [{ $size: '$members' }, 2] } }, { $addToSet: { members: objectId(userId) }, $set: { status: 'joined' } }, { new: true });
  if (room) emitRoomChanged(roomId);
  return room;
}

export async function confirmRoomAudio(roomId: string, userId: string) {
  const memberId = objectId(userId);
  const confirmed = await Room.findOneAndUpdate(
    { _id: roomId, members: memberId, status: 'joined', confirmed: { $ne: memberId } },
    { $addToSet: { confirmed: memberId } },
    { new: true },
  );
  if (confirmed) {
    let updated = confirmed;
    if (confirmed.confirmed.length >= 2) {
      updated = await Room.findOneAndUpdate(
        { _id: roomId, status: 'joined', confirmed: { $size: 2 } },
        { $set: { status: 'audio_check' } },
        { new: true },
      ) ?? confirmed;
    }
    emitRoomChanged(roomId);
    return updated;
  }
  return Room.findOne({ _id: roomId, members: memberId });
}

export async function startRoom(roomId: string, creatorId: string) {
  const room = await Room.findOneAndUpdate({ _id: roomId, creator: creatorId, status: 'audio_check', members: { $size: 2 }, $expr: { $gte: [{ $size: '$confirmed' }, 2] } }, { $set: { status: 'recording', startedAt: new Date() } }, { new: true });
  if (room?.startedAt) { await scheduleRoomTimeout(room.id, room.startedAt); emitRoomChanged(roomId); }
  return room;
}

export async function scheduleRoomTimeout(roomId: string, startedAt: Date) {
  const old = timers.get(roomId);
  if (old) clearTimeout(old);
  const remaining = Math.max(0, startedAt.getTime() + config.MAX_RECORDING_SEC * 1000 - Date.now());
  const timer = setTimeout(() => { void endRecordingRoom(roomId, 'timeout'); }, remaining);
  timers.set(roomId, timer);
}

export async function endRecordingRoom(roomId: string, reason: 'manual' | 'timeout' | 'interrupted', userId?: string) {
  const room = await Room.findOne({ _id: roomId, status: 'recording', ...(userId ? { creator: userId } : {}) });
  if (!room?.startedAt) return null;
  const now = new Date();
  const endedAt = reason === 'manual' ? new Date(Math.min(now.getTime(), room.startedAt.getTime() + config.MAX_RECORDING_SEC * 1000)) : new Date(room.startedAt.getTime() + config.MAX_RECORDING_SEC * 1000);
  const ended = await Room.findOneAndUpdate({ _id: room._id, status: 'recording', ...(userId ? { creator: userId } : {}) }, { $set: { status: 'processing', endedAt, endReason: reason } }, { new: true });
  if (ended) {
    const timer = timers.get(roomId);
    if (timer) clearTimeout(timer);
    timers.delete(roomId);
    emitRoomChanged(roomId);
  }
  return ended;
}

export async function recoverRoomsOnStartup() {
  const stuckRecording = await Room.find({ status: 'recording' }).select('_id startedAt').lean();
  for (const room of stuckRecording) {
    if (!room.startedAt) continue;
    const recovered = await Room.findOneAndUpdate({ _id: room._id, status: 'recording' }, { $set: { status: 'processing', endedAt: new Date(room.startedAt.getTime() + config.MAX_RECORDING_SEC * 1000), endReason: 'interrupted' } });
    if (recovered) emitRoomChanged(room._id.toString());
  }
  const graceBefore = new Date(Date.now() - config.UPLOAD_GRACE_MIN * 60_000);
  const staleProcessing = await Room.find({ status: 'processing', endedAt: { $lt: graceBefore } }).select('_id').lean();
  for (const room of staleProcessing) {
    const failed = await Room.findOneAndUpdate({ _id: room._id, status: 'processing', endedAt: { $lt: graceBefore } }, { $set: { status: 'failed' } });
    if (failed) emitRoomChanged(room._id.toString());
  }
  await cleanupAbandonedRooms();
  startRoomCleanup();
}

export async function cleanupAbandonedRooms() {
  if (cleanupRunning) return;
  cleanupRunning = true;
  try {
    const cutoff = new Date(Date.now() - config.ROOM_IDLE_MINUTES * 60_000);
    const staleRooms = await Room.find({ status: { $in: ['waiting', 'joined', 'audio_check'] }, updatedAt: { $lt: cutoff } }).select('_id status updatedAt').lean();
    for (const stale of staleRooms) {
      const deleted = await Room.findOneAndDelete({ _id: stale._id, status: stale.status, updatedAt: { $lte: stale.updatedAt } });
      if (deleted) emitRoomCancelled(stale._id.toString());
    }
  } finally { cleanupRunning = false; }
}

export function startRoomCleanup() {
  if (roomCleanupTimer) return;
  roomCleanupTimer = setInterval(() => { void cleanupAbandonedRooms().catch(error => console.error('Room cleanup failed', error)); }, config.ROOM_CLEANUP_INTERVAL_MINUTES * 60_000);
  roomCleanupTimer.unref();
}

export async function retryRoomUpload(roomId: string, creatorId: string) {
  const room = await Room.findOneAndUpdate(
    { _id: roomId, creator: creatorId, status: 'failed', recording: { $exists: false } },
    { $set: { status: 'processing' } },
    { new: true },
  );
  if (room) emitRoomChanged(roomId);
  return room;
}
export async function failRoom(roomId: string) {
  const room = await Room.findOneAndUpdate({ _id: roomId, status: 'processing' }, { $set: { status: 'failed' } });
  if (room) emitRoomChanged(roomId);
  return room;
}

export function roomSubmissionCommitted(roomId: string) { emitRoomChanged(roomId); }

export function objectId(id: string) { return new Types.ObjectId(id); }
export const mongooseSession = () => mongoose.startSession();
