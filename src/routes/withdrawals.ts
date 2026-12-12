import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { Withdrawal } from '../models/Withdrawal';
import { requestWithdrawal } from '../services/withdrawals';

export const withdrawalsRouter = Router();
withdrawalsRouter.use(requireAuth);

const pageSchema = z.object({ page: z.coerce.number().int().positive().default(1), limit: z.coerce.number().int().positive().max(100).default(20) });
function usdToCents(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

withdrawalsRouter.post('/', async (req, res, next) => {
  try {
    if (req.user!.role === 'admin') return res.status(403).json({ error: 'Admin accounts cannot request withdrawals' });
    const input = z.object({
      amountUsd: z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/, 'Enter an amount with up to two decimal places'),
      payoutMethod: z.string().trim().min(2).max(50),
      payoutDetails: z.string().trim().min(3).max(500),
    }).parse(req.body);
    const amountCents = usdToCents(input.amountUsd);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return res.status(400).json({ error: 'Withdrawal amount must be greater than zero' });
    const withdrawal = await requestWithdrawal({ userId: req.user!.id, amountCents, payoutMethod: input.payoutMethod, payoutDetails: input.payoutDetails });
    if (!withdrawal) return res.status(500).json({ error: 'Could not create withdrawal request' });
    res.status(201).json({ withdrawal: { id: withdrawal.id, amountCents: withdrawal.amountCents, amountUsd: withdrawal.amountCents / 100, status: withdrawal.status, createdAt: withdrawal.createdAt } });
  } catch (err) {
    if (err instanceof Error && err.message === 'INSUFFICIENT_BALANCE') return res.status(409).json({ error: 'Available balance is too low for this withdrawal' });
    next(err);
  }
});

withdrawalsRouter.get('/mine', async (req, res, next) => {
  try {
    const query = pageSchema.parse(req.query);
    const filter = { userId: req.user!.id };
    const [withdrawals, total] = await Promise.all([
      Withdrawal.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      Withdrawal.countDocuments(filter),
    ]);
    res.json({ page: query.page, limit: query.limit, total, withdrawals: withdrawals.map(w => ({ id: w._id.toString(), amountCents: w.amountCents, amountUsd: w.amountCents / 100, payoutMethod: w.payoutMethod, status: w.status, createdAt: w.createdAt, reviewedAt: w.reviewedAt, rejectReason: w.rejectReason, paidAt: w.paidAt })) });
  } catch (err) { next(err); }
});
