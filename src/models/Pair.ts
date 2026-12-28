import mongoose, { Schema, Types } from 'mongoose';

export interface IPair {
  pairId: string;
  members: Types.ObjectId[];
  lastRecordingNumber: number;
  createdAt: Date;
  updatedAt: Date;
}

const pairSchema = new Schema<IPair>({
  pairId: { type: String, required: true, uppercase: true, trim: true, unique: true, match: /^PAIR-[A-Z0-9-]{1,30}$/ },
  members: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  lastRecordingNumber: { type: Number, default: 0, min: 0 },
}, { timestamps: true });

export const Pair = mongoose.model<IPair>('Pair', pairSchema);
