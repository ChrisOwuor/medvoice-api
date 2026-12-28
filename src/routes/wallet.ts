import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { Transaction } from '../models/Transaction';
import { User } from '../models/User';

export const walletRouter = Router();
walletRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const query = z.object({ page: z.coerce.number().int().positive().default(1), limit: z.coerce.number().int().positive().max(100).default(20) }).parse(req.query);
    const user = await User.findById(req.user!.id).select('balance');
    if (!user) return res.status(404).json({ error: 'User not found' });
    const pendingCents = user.balance?.pendingCents ?? 0;
    const availableCents = user.balance?.availableCents ?? 0;
    const withdrawalCents = user.balance?.withdrawalCents ?? 0;
    const defaultCents = user.balance?.defaultCents ?? 0;
    const filter = { userId: req.user!.id };
    const [transactions, total] = await Promise.all([
      Transaction.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      Transaction.countDocuments(filter),
    ]);
    res.json({
      balance: { pendingCents, availableCents, withdrawalCents, defaultCents, pendingUsd: pendingCents / 100, availableUsd: availableCents / 100, withdrawalUsd: withdrawalCents / 100, defaultUsd: defaultCents / 100 },
      page: query.page,
      limit: query.limit,
      total,
      transactions: transactions.map(t => ({ id: t._id.toString(), type: t.type, amountCents: t.amountCents, amountUsd: t.amountCents / 100, recordingId: t.recordingId.toString(), createdAt: t.createdAt })),
    });
  } catch (err) { next(err); }
});
