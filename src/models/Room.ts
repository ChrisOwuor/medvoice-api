import mongoose, { Schema, Types } from 'mongoose';

export type RoomStatus = 'waiting' | 'joined' | 'audio_check' | 'recording' | 'processing' | 'submitted' | 'failed' | 'cancelled';
export type RoomEndReason = 'manual' | 'timeout' | 'interrupted';
export type RoomRtcProvider = 'webrtc' | 'agora';
export interface IRoom {
  creator: Types.ObjectId;
  pair: Types.ObjectId;
  specialty: string;
  topic: string;
  rtcProvider?: RoomRtcProvider;
  recordingNumber?: number;
  recordingId?: string;
  uploadObjectKey?: string;
  uploadMimeType?: string;
  uploadSizeBytes?: number;
  members: Types.ObjectId[];
  status: RoomStatus;
  startedAt?: Date;
  endedAt?: Date;
  pausedAt?: Date;
  totalPausedMs: number;
  recording?: Types.ObjectId;
  createdAt: Date;
  confirmed: Types.ObjectId[];
  consentConfirmed: Types.ObjectId[];
  endReason?: RoomEndReason;
  updatedAt: Date;
}

const roomSchema = new Schema<IRoom>({
  creator: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  pair: { type: Schema.Types.ObjectId, ref: 'Pair' },
  specialty: { type: String, trim: true, maxlength: 120 },
  topic: { type: String, trim: true, maxlength: 120 },
  rtcProvider: { type: String, enum: ['webrtc', 'agora'], default: 'webrtc', required: true },
  recordingNumber: Number,
  recordingId: String,
  uploadObjectKey: String,
  uploadMimeType: String,
  uploadSizeBytes: Number,
  members: { type: [Schema.Types.ObjectId], ref: 'User', required: true, validate: (v: Types.ObjectId[]) => v.length <= 2 },
  status: { type: String, enum: ['waiting', 'joined', 'audio_check', 'recording', 'processing', 'submitted', 'failed', 'cancelled'], default: 'waiting', required: true },
  confirmed: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
  consentConfirmed: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
  startedAt: Date,
  endedAt: Date,
  pausedAt: Date,
  totalPausedMs: { type: Number, default: 0, min: 0 },
  endReason: { type: String, enum: ['manual', 'timeout', 'interrupted'] },
  recording: { type: Schema.Types.ObjectId, ref: 'Recording' },
}, { timestamps: true });

export const Room = mongoose.model<IRoom>('Room', roomSchema);
