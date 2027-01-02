import mongoose, { Types } from 'mongoose';
import { config } from '../config';
import { Room, type IRoom } from '../models/Room';
import { Pair } from '../models/Pair';
import { emitRoomCancelled, emitRoomChanged } from './realtime';

let roomCleanupTimer: ReturnType<typeof setInterval> | undefined;
let cleanupRunning = false;

export async function createRoom(creatorId: string, input: { pairId: string; specialty: string; topic: string; rtcProvider?: 'webrtc' | 'agora' }) {
  const creator = objectId(creatorId);
  const pair = await Pair.findOne({ pairId: input.pairId, members: creator });
  if (!pair) throw new Error('PAIR_NOT_ASSIGNED');
  const room = await Room.create({ creator, pair: pair._id, specialty: input.specialty, topic: input.topic, rtcProvider: input.rtcProvider ?? 'webrtc', members: [creator], confirmed: [], consentConfirmed: [], status: 'waiting' });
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
    { _id: roomId, members: memberId, status: 'joined', confirmed: { $ne: memberId }, consentConfirmed: { $ne: memberId } },
    { $addToSet: { confirmed: memberId, consentConfirmed: memberId } },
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
  const session = await mongoose.startSession();
  let started = false;
  try {
    await session.withTransaction(async () => {
      const current = await Room.findOne({ _id: roomId, creator: creatorId, status: 'audio_check', members: { $size: 2 }, $expr: { $gte: [{ $size: '$confirmed' }, 2] } }).session(session);
      if (!current) return;
      let pair;
      if (current.pair) {
        pair = await Pair.findByIdAndUpdate(current.pair, { $inc: { lastRecordingNumber: 1 } }, { new: true, session });
      } else {
        pair = await Pair.findOneAndUpdate({ pairId: 'PAIR-LEGACY' }, { $setOnInsert: { pairId: 'PAIR-LEGACY', members: [] }, $inc: { lastRecordingNumber: 1 } }, { new: true, upsert: true, session });
      }
      if (!pair) throw new Error('PAIR_NOT_FOUND');
      const recordingNumber = pair.lastRecordingNumber;
      const recordingId = `SCIL24-AUD-${pair.pairId}-RECORDING${String(recordingNumber).padStart(3, '0')}`;
      const startedRoom = await Room.findOneAndUpdate({ _id: current._id, status: 'audio_check' }, { $set: { status: 'recording', startedAt: new Date(), pair: pair._id, specialty: current.specialty || 'General', topic: current.topic || 'Legacy room', recordingNumber, recordingId } }, { new: true, session });
      started = Boolean(startedRoom);
    });
  } finally { await session.endSession(); }
  if (started) emitRoomChanged(roomId);
  return started ? Room.findById(roomId) : null;
}

export async function endRecordingRoom(roomId: string, userId?: string) {
  const room = await Room.findOne({ _id: roomId, status: 'recording', ...(userId ? { members: userId } : {}) });
  if (!room?.startedAt) return null;
  const endedAt = new Date();
  const totalPausedMs = (room.totalPausedMs || 0) + (room.pausedAt ? Math.max(0, endedAt.getTime() - room.pausedAt.getTime()) : 0);
  const ended = await Room.findOneAndUpdate({ _id: room._id, status: 'recording', ...(userId ? { members: userId } : {}) }, { $set: { status: 'processing', endedAt, endReason: 'manual', totalPausedMs }, $unset: { pausedAt: 1 } }, { new: true });
  if (ended) {
    emitRoomChanged(roomId);
  }
  return ended;
}

export async function setRecordingPaused(roomId: string, userId: string, paused: boolean) {
  const room = await Room.findOne({ _id: roomId, status: 'recording', members: userId });
  if (!room) return null;
  const now = new Date();
  if (paused && !room.pausedAt) room.pausedAt = now;
  else if (!paused && room.pausedAt) {
    room.totalPausedMs = (room.totalPausedMs || 0) + Math.max(0, now.getTime() - room.pausedAt.getTime());
    room.pausedAt = undefined;
  }
  await room.save();
  emitRoomChanged(roomId);
  return room;
}

export async function cancelRecordingRoom(roomId: string, userId: string) {
  const room = await Room.findOneAndUpdate(
    { _id: roomId, members: userId, status: { $in: ['recording', 'processing'] } },
    { $set: { status: 'cancelled', endedAt: new Date(), endReason: 'manual' }, $unset: { pausedAt: 1, uploadObjectKey: 1, uploadMimeType: 1, uploadSizeBytes: 1 } },
    { new: true },
  );
  if (room) emitRoomChanged(roomId);
  return room;
}

export async function recoverRoomsOnStartup() {
  const stuckRecording = await Room.find({ status: 'recording' }).select('_id startedAt').lean();
  for (const room of stuckRecording) {
    if (!room.startedAt) continue;
    const recovered = await Room.findOneAndUpdate({ _id: room._id, status: 'recording' }, { $set: { status: 'processing', endedAt: new Date(), endReason: 'interrupted' } });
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
