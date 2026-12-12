import mongoose, { Schema, Types } from 'mongoose';

export type WithdrawalStatus = 'pending_review' | 'approved' | 'rejected' | 'paid';

export interface IWithdrawal {
  userId: Types.ObjectId;
  amountCents: number;
  payoutMethod: string;
  payoutDetails: string;
  status: WithdrawalStatus;
  createdAt: Date;
  reviewedBy?: Types.ObjectId;
  reviewedAt?: Date;
  rejectReason?: string;
  paidBy?: Types.ObjectId;
  paidAt?: Date;
  paymentReference?: string;
}

const withdrawalSchema = new Schema<IWithdrawal>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  amountCents: { type: Number, required: true, min: 1 },
  payoutMethod: { type: String, required: true, trim: true, maxlength: 50 },
  payoutDetails: { type: String, required: true, trim: true, maxlength: 500 },
  status: { type: String, enum: ['pending_review', 'approved', 'rejected', 'paid'], default: 'pending_review', required: true, index: true },
  reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  reviewedAt: Date,
  rejectReason: { type: String, trim: true, maxlength: 1000 },
  paidBy: { type: Schema.Types.ObjectId, ref: 'User' },
  paidAt: Date,
  paymentReference: { type: String, trim: true, maxlength: 200 },
}, { timestamps: { createdAt: true, updatedAt: false } });

withdrawalSchema.index({ status: 1, createdAt: -1 });
withdrawalSchema.index({ userId: 1, createdAt: -1 });

export const Withdrawal = mongoose.model<IWithdrawal>('Withdrawal', withdrawalSchema);
