import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { Pair } from '../models/Pair';
import { Specialty } from '../models/Specialty';

export const pairsRouter = Router();
pairsRouter.use(requireAuth);
pairsRouter.get('/mine', async (req, res, next) => {
  try {
    const pairs = await Pair.find({ members: req.user!.id }).select('pairId').sort({ pairId: 1 }).lean();
    res.json({ pairs: pairs.map(pair => ({ pairId: pair.pairId })) });
  } catch (err) { next(err); }
});
pairsRouter.get('/specialties', async (_req, res, next) => {
  try {
    const specialties = await Specialty.find().sort({ name: 1 }).select('name examples').lean();
    res.json({ specialties: specialties.map(specialty => ({ id: specialty._id.toString(), name: specialty.name, examples: specialty.examples })) });
  }
  catch (err) { next(err); }
});
