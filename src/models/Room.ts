import mongoose, { Schema, Types } from 'mongoose';

export type RoomStatus = 'waiting' | 'joined' | 'audio_check' | 'recording' | 'processing' | 'submitted' | 'failed';
export type RoomEndReason = 'manual' | 'timeout' | 'interrupted';
export interface IRoom {
  creator: Types.ObjectId;
  members: Types.ObjectId[];
  status: RoomStatus;
  startedAt?: Date;
  endedAt?: Date;
  recording?: Types.ObjectId;
  createdAt: Date;
  confirmed: Types.ObjectId[];
  endReason?: RoomEndReason;
  updatedAt: Date;
}

const roomSchema = new Schema<IRoom>({
  creator: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  members: { type: [Schema.Types.ObjectId], ref: 'User', required: true, validate: (v: Types.ObjectId[]) => v.length <= 2 },
  status: { type: String, enum: ['waiting', 'joined', 'audio_check', 'recording', 'processing', 'submitted', 'failed'], default: 'waiting', required: true },
  confirmed: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
  startedAt: Date,
  endedAt: Date,
  endReason: { type: String, enum: ['manual', 'timeout', 'interrupted'] },
  recording: { type: Schema.Types.ObjectId, ref: 'Recording' },
}, { timestamps: true });

export const Room = mongoose.model<IRoom>('Room', roomSchema);
