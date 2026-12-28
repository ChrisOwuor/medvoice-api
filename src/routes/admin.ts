import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { z } from 'zod';
import { requireAdmin, requireAuth } from '../middleware/auth';
import { Recording, type IRecording } from '../models/Recording';
import { Transaction } from '../models/Transaction';
import { User } from '../models/User';
import { Pair } from '../models/Pair';
import { Specialty } from '../models/Specialty';
import { Room } from '../models/Room';
import { Withdrawal, type IWithdrawal } from '../models/Withdrawal';
import { approveWithdrawal, markWithdrawalPaid, rejectWithdrawal } from '../services/withdrawals';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);

adminRouter.get('/pairs', async (_req, res, next) => {
  try {
    const pairs = await Pair.find().populate('members', 'name email').sort({ pairId: 1 }).lean();
    res.json({ pairs: pairs.map(pair => ({ id: pair._id.toString(), pairId: pair.pairId, lastRecordingNumber: pair.lastRecordingNumber, members: pair.members })) });
  } catch (err) { next(err); }
});
adminRouter.post('/pairs', async (req, res, next) => {
  try {
    const { pairId } = z.object({ pairId: z.string().trim().toUpperCase().regex(/^PAIR-[A-Z0-9-]{1,30}$/) }).parse(req.body);
    const pair = await Pair.create({ pairId });
    return res.status(201).json({ id: pair.id, pairId: pair.pairId, lastRecordingNumber: pair.lastRecordingNumber, members: [] });
  } catch (err) { next(err); }
});
adminRouter.post('/pairs/:id/members', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const { userId } = z.object({ userId: z.string().regex(/^[a-f\d]{24}$/i) }).parse(req.body);
    const [pair, user] = await Promise.all([Pair.findById(id), User.exists({ _id: userId, role: 'user' })]);
    if (!pair) return res.status(404).json({ error: 'Pair not found' });
    if (!user) return res.status(404).json({ error: 'User not found' });
    const updated = await Pair.findOneAndUpdate({ _id: id, $or: [{ members: userId }, { $expr: { $lt: [{ $size: '$members' }, 2] } }] }, { $addToSet: { members: userId } }, { new: true });
    if (!updated) return res.status(409).json({ error: 'A pair can have at most two assigned users' });
    return res.json({ ok: true });
  } catch (err) { next(err); }
});
adminRouter.delete('/pairs/:id/members/:userId', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const userId = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.userId);
    const pair = await Pair.findByIdAndUpdate(id, { $pull: { members: userId } });
    if (!pair) return res.status(404).json({ error: 'Pair not found' });
    return res.json({ ok: true });
  } catch (err) { next(err); }
});
adminRouter.delete('/pairs/:id', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const pair = await Pair.findById(id);
    if (!pair) return res.status(404).json({ error: 'Pair not found' });
    if (await Room.exists({ pair: id })) return res.status(409).json({ error: 'Pairs with rooms cannot be deleted; remove users instead' });
    await pair.deleteOne();
    return res.json({ ok: true });
  } catch (err) { next(err); }
});
adminRouter.get('/specialties', async (_req, res, next) => {
  try { res.json({ specialties: await Specialty.find().sort({ name: 1 }).lean() }); }
  catch (err) { next(err); }
});
adminRouter.post('/specialties', async (req, res, next) => {
  try {
    const input = z.object({ name: z.string().trim().min(1).max(120), examples: z.array(z.string().trim().min(1).max(120)).max(20).default([]) }).parse(req.body);
    const specialty = await Specialty.create({ name: input.name, examples: [...new Set(input.examples)] });
    return res.status(201).json({ id: specialty.id, name: specialty.name, examples: specialty.examples });
  } catch (err) { next(err); }
});
adminRouter.delete('/specialties/:id', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const specialty = await Specialty.findByIdAndDelete(id);
    if (!specialty) return res.status(404).json({ error: 'Medical specialty not found' });
    return res.json({ ok: true });
  } catch (err) { next(err); }
});

adminRouter.get('/users', async (req, res, next) => {
  try {
    const query = z.object({ page: z.coerce.number().int().positive().default(1), limit: z.coerce.number().int().positive().max(100).default(20), search: z.string().trim().max(200).default('') }).parse(req.query);
    const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const filter = query.search ? { $or: [{ name: { $regex: escaped, $options: 'i' } }, { email: { $regex: escaped, $options: 'i' } }] } : {};
    const [users, total] = await Promise.all([
      User.find(filter).select('name email role submittedCount balance createdAt').sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      User.countDocuments(filter),
    ]);
    res.json({
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
      users: users.map(user => {
        const pendingCents = user.balance?.pendingCents ?? 0;
        const availableCents = user.balance?.availableCents ?? 0;
        const withdrawalCents = user.balance?.withdrawalCents ?? 0;
        return {
          id: user._id.toString(), name: user.name, email: user.email, role: user.role,
          submittedCount: user.submittedCount ?? 0,
          balance: { pendingCents, availableCents, withdrawalCents, pendingUsd: pendingCents / 100, availableUsd: availableCents / 100, withdrawalUsd: withdrawalCents / 100 },
          createdAt: user.createdAt,
        };
      }),
    });
  } catch (err) { next(err); }
});

adminRouter.post('/users', async (req, res, next) => {
  try {
    const input = z.object({
      name: z.string().trim().min(1).max(100),
      email: z.string().trim().email().transform(value => value.toLowerCase()),
      password: z.string().min(8).max(200),
    }).parse(req.body);
    if (await User.exists({ email: input.email })) return res.status(409).json({ error: 'Email is already registered' });
    const user = await User.create({ name: input.name, email: input.email, passwordHash: await bcrypt.hash(input.password, 10), role: 'user' });
    return res.status(201).json({ user: { id: user.id, name: user.name, email: user.email, role: user.role, submittedCount: user.submittedCount, balance: user.balance, createdAt: user.createdAt } });
  } catch (err) { next(err); }
});

adminRouter.patch('/users/:id', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const input = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      email: z.string().trim().email().transform(value => value.toLowerCase()).optional(),
    }).refine(value => value.name !== undefined || value.email !== undefined, 'Provide a name or email to update').parse(req.body);
    const user = await User.findByIdAndUpdate(id, { $set: input }, { new: true, runValidators: true }).select('name email role submittedCount balance createdAt').lean();
    if (!user) return res.status(404).json({ error: 'User not found' });
    return res.json({ user: { id: user._id.toString(), name: user.name, email: user.email, role: user.role, submittedCount: user.submittedCount ?? 0, balance: user.balance, createdAt: user.createdAt } });
  } catch (err) { next(err); }
});

adminRouter.post('/users/:id/password-reset', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const { password } = z.object({ password: z.string().min(8).max(200) }).parse(req.body);
    const result = await User.updateOne({ _id: id }, { $set: { passwordHash: await bcrypt.hash(password, 10) } });
    if (result.matchedCount === 0) return res.status(404).json({ error: 'User not found' });
    return res.json({ ok: true });
  } catch (err) { next(err); }
});
adminRouter.get('/recordings', async (req, res, next) => {
  try {
    const query = z.object({ page: z.coerce.number().int().positive().default(1), limit: z.coerce.number().int().positive().max(100).default(20), status: z.enum(['pending_review', 'approved', 'rejected']).optional(), search: z.string().trim().max(200).default('') }).parse(req.query);
    const filter: mongoose.QueryFilter<IRecording> = query.status ? { reviewStatus: query.status } : {};
    if (query.search) {
      const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      const people = await User.find({ $or: [{ name: regex }, { email: regex }] }).select('_id').lean();
      filter.participants = { $in: people.map(person => person._id) };
    }
    const [recordings, total] = await Promise.all([
      Recording.find(filter).populate('participants', 'name email').populate('defaultCreditedTo', 'name email').sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      Recording.countDocuments(filter),
    ]);
    res.json({ page: query.page, limit: query.limit, total, recordings: recordings.map(r => ({ id: r._id.toString(), pairId: r.pairId, recordingId: r.recordingId, specialty: r.specialty, topic: r.topic, participants: r.participants, defaultCreditedTo: r.defaultCreditedTo ?? [], durationSec: r.durationSec, sizeBytes: r.sizeBytes, fileMetadata: r.fileMetadata, mimeType: r.mimeType, startedAt: r.startedAt, endedAt: r.endedAt, earningCents: r.earningCents, earningUsd: r.earningCents / 100, reviewStatus: r.reviewStatus, formUploadStatus: r.formUploadStatus ?? 'pending', formUploadedAt: r.formUploadedAt, url: r.url, createdAt: r.createdAt })) });
  } catch (err) { next(err); }
});

adminRouter.get('/withdrawals', async (req, res, next) => {
  try {
    const query = z.object({ page: z.coerce.number().int().positive().default(1), limit: z.coerce.number().int().positive().max(100).default(20), status: z.enum(['pending_review', 'approved', 'rejected', 'paid']).optional(), search: z.string().trim().max(200).default('') }).parse(req.query);
    const filter: mongoose.QueryFilter<IWithdrawal> = {};
    if (query.status) filter.status = query.status;
    if (query.search) {
      const regex = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const matchingUsers = await User.find({ $or: [{ name: regex }, { email: regex }] }).select('_id').lean();
      filter.$or = [
        { userId: { $in: matchingUsers.map(user => user._id) } },
        { payoutMethod: regex },
        { payoutDetails: regex },
        { paymentReference: regex },
      ];
    }
    const [withdrawals, total] = await Promise.all([
      Withdrawal.find(filter).populate('userId', 'name email').populate('reviewedBy', 'name email').populate('paidBy', 'name email').sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      Withdrawal.countDocuments(filter),
    ]);
    res.json({ page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit), withdrawals: withdrawals.map(w => ({ id: w._id.toString(), user: w.userId, amountCents: w.amountCents, amountUsd: w.amountCents / 100, payoutMethod: w.payoutMethod, payoutDetails: w.payoutDetails, status: w.status, createdAt: w.createdAt, reviewedBy: w.reviewedBy, reviewedAt: w.reviewedAt, rejectReason: w.rejectReason, paidBy: w.paidBy, paidAt: w.paidAt, paymentReference: w.paymentReference })) });
  } catch (err) { next(err); }
});

adminRouter.post('/withdrawals/:id/approve', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const withdrawal = await approveWithdrawal(id, req.user!.id);
    if (withdrawal) return res.json({ id: withdrawal.id, status: withdrawal.status, reviewedAt: withdrawal.reviewedAt });
    if (!(await Withdrawal.exists({ _id: id }))) return res.status(404).json({ error: 'Withdrawal request not found' });
    return res.status(409).json({ error: 'Withdrawal is no longer awaiting review' });
  } catch (err) { next(err); }
});

adminRouter.post('/withdrawals/:id/reject', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(1).max(1000) }).parse(req.body);
    const withdrawal = await rejectWithdrawal(id, req.user!.id, reason);
    return res.json({ id: withdrawal!.id, status: withdrawal!.status, reviewedAt: withdrawal!.reviewedAt });
  } catch (err) {
    if (err instanceof Error && err.message === 'WITHDRAWAL_CONFLICT') return res.status(409).json({ error: 'Withdrawal is no longer awaiting review' });
    if (err instanceof Error && err.message === 'BALANCE_CONFLICT') return res.status(409).json({ error: 'Reserved withdrawal balance changed; request was not rejected' });
    next(err);
  }
});

adminRouter.post('/withdrawals/:id/paid', async (req, res, next) => {
  try {
    const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
    const input = z.object({ paymentReference: z.string().trim().max(200).optional() }).parse(req.body ?? {});
    const withdrawal = await markWithdrawalPaid(id, req.user!.id, input.paymentReference);
    return res.json({ id: withdrawal!.id, status: withdrawal!.status, paidAt: withdrawal!.paidAt });
  } catch (err) {
    if (err instanceof Error && err.message === 'WITHDRAWAL_CONFLICT') return res.status(409).json({ error: 'Only an approved withdrawal can be marked paid' });
    if (err instanceof Error && err.message === 'BALANCE_CONFLICT') return res.status(409).json({ error: 'Reserved withdrawal balance changed; request was not marked paid' });
    next(err);
  }
});
async function review(req: import('express').Request, res: import('express').Response, outcome: 'approved' | 'rejected', rejectReason?: string) {
  const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const recording = await Recording.findOneAndUpdate({ _id: id, reviewStatus: 'pending_review' }, { $set: { reviewStatus: outcome, reviewedBy: req.user!.id, reviewedAt: new Date(), ...(outcome === 'rejected' ? { rejectReason } : {}) } }, { new: true, session });
      if (!recording) throw new Error('REVIEW_CONFLICT');
      for (const participantId of recording.participants) {
        if (outcome === 'approved') {
          const result = await User.updateOne({ _id: participantId, 'balance.pendingCents': { $gte: recording.earningCents } }, { $inc: { 'balance.pendingCents': -recording.earningCents, 'balance.availableCents': recording.earningCents } }, { session });
          if (result.modifiedCount !== 1) throw new Error('BALANCE_CONFLICT');
          await Transaction.create([{ userId: participantId, recordingId: recording._id, type: 'earning_released', amountCents: recording.earningCents }], { session });
        } else {
          const result = await User.updateOne({ _id: participantId, 'balance.pendingCents': { $gte: recording.earningCents } }, { $inc: { 'balance.pendingCents': -recording.earningCents } }, { session });
          if (result.modifiedCount !== 1) throw new Error('BALANCE_CONFLICT');
          await Transaction.create([{ userId: participantId, recordingId: recording._id, type: 'earning_reversed', amountCents: recording.earningCents }], { session });
        }
      }
    });
    return res.json({ ok: true, reviewStatus: outcome });
  } catch (err) {
    if (err instanceof Error && err.message === 'REVIEW_CONFLICT') return res.status(409).json({ error: 'Recording has already been reviewed' });
    if (err instanceof Error && err.message === 'BALANCE_CONFLICT') return res.status(409).json({ error: 'Insufficient pending balance to apply review' });
    throw err;
  } finally { await session.endSession(); }
}

adminRouter.post('/recordings/:id/approve', async (req, res, next) => { try { await review(req, res, 'approved'); } catch (err) { next(err); } });
adminRouter.post('/recordings/:id/reject', async (req, res, next) => {
  try { const input = z.object({ reason: z.string().trim().min(1).max(1000) }).parse(req.body); await review(req, res, 'rejected', input.reason); }
  catch (err) { next(err); }
});
