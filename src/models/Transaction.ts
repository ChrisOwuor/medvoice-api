import mongoose, { Schema, Types } from 'mongoose';

export type TransactionType = 'earning_pending' | 'earning_released' | 'earning_reversed' | 'pair_default';
export interface ITransaction {
  userId: Types.ObjectId;
  recordingId: Types.ObjectId;
  type: TransactionType;
  amountCents: number;
  createdAt: Date;
}

const transactionSchema = new Schema<ITransaction>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  recordingId: { type: Schema.Types.ObjectId, ref: 'Recording', required: true },
  type: { type: String, enum: ['earning_pending', 'earning_released', 'earning_reversed', 'pair_default'], required: true },
  amountCents: { type: Number, required: true, min: 0 },
}, { timestamps: { createdAt: true, updatedAt: false } });
transactionSchema.index({ userId: 1, recordingId: 1, type: 1 }, { unique: true });

export const Transaction = mongoose.model<ITransaction>('Transaction', transactionSchema);
