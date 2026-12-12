import mongoose from 'mongoose';
import { Withdrawal } from '../models/Withdrawal';
import { User } from '../models/User';

export async function requestWithdrawal(input: { userId: string; amountCents: number; payoutMethod: string; payoutDetails: string }) {
  const session = await mongoose.startSession();
  let withdrawalId = '';
  try {
    await session.withTransaction(async () => {
      const debited = await User.updateOne(
        { _id: input.userId, 'balance.availableCents': { $gte: input.amountCents } },
        { $inc: { 'balance.availableCents': -input.amountCents, 'balance.withdrawalCents': input.amountCents } },
        { session },
      );
      if (debited.modifiedCount !== 1) throw new Error('INSUFFICIENT_BALANCE');
      const [withdrawal] = await Withdrawal.create([{
        userId: input.userId,
        amountCents: input.amountCents,
        payoutMethod: input.payoutMethod,
        payoutDetails: input.payoutDetails,
        status: 'pending_review',
      }], { session });
      withdrawalId = withdrawal.id;
    });
    return Withdrawal.findById(withdrawalId);
  } finally { await session.endSession(); }
}

export async function approveWithdrawal(withdrawalId: string, adminId: string) {
  return Withdrawal.findOneAndUpdate(
    { _id: withdrawalId, status: 'pending_review' },
    { $set: { status: 'approved', reviewedBy: adminId, reviewedAt: new Date() } },
    { new: true },
  );
}

export async function rejectWithdrawal(withdrawalId: string, adminId: string, reason: string) {
  const session = await mongoose.startSession();
  let updatedId = '';
  try {
    await session.withTransaction(async () => {
      const withdrawal = await Withdrawal.findOneAndUpdate(
        { _id: withdrawalId, status: 'pending_review' },
        { $set: { status: 'rejected', reviewedBy: adminId, reviewedAt: new Date(), rejectReason: reason } },
        { new: true, session },
      );
      if (!withdrawal) throw new Error('WITHDRAWAL_CONFLICT');
      const credited = await User.updateOne(
        { _id: withdrawal.userId, 'balance.withdrawalCents': { $gte: withdrawal.amountCents } },
        { $inc: { 'balance.withdrawalCents': -withdrawal.amountCents, 'balance.availableCents': withdrawal.amountCents } },
        { session },
      );
      if (credited.modifiedCount !== 1) throw new Error('BALANCE_CONFLICT');
      updatedId = withdrawal.id;
    });
    return Withdrawal.findById(updatedId);
  } finally { await session.endSession(); }
}

export async function markWithdrawalPaid(withdrawalId: string, adminId: string, paymentReference?: string) {
  const session = await mongoose.startSession();
  let updatedId = '';
  try {
    await session.withTransaction(async () => {
      const withdrawal = await Withdrawal.findOneAndUpdate(
        { _id: withdrawalId, status: 'approved' },
        { $set: { status: 'paid', paidBy: adminId, paidAt: new Date(), ...(paymentReference ? { paymentReference } : {}) } },
        { new: true, session },
      );
      if (!withdrawal) throw new Error('WITHDRAWAL_CONFLICT');
      const debited = await User.updateOne(
        { _id: withdrawal.userId, 'balance.withdrawalCents': { $gte: withdrawal.amountCents } },
        { $inc: { 'balance.withdrawalCents': -withdrawal.amountCents } },
        { session },
      );
      if (debited.modifiedCount !== 1) throw new Error('BALANCE_CONFLICT');
      updatedId = withdrawal.id;
    });
    return Withdrawal.findById(updatedId);
  } finally { await session.endSession(); }
}
