import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config';
import { requireAuth } from '../middleware/auth';
import { User } from '../models/User';

export const authRouter = Router();
const registerSchema = z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().email().transform(v => v.toLowerCase()), password: z.string().min(8) });
const loginSchema = z.object({ email: z.string().trim().email().transform(v => v.toLowerCase()), password: z.string().min(1) });
const profile = (u: { id: string; name: string; email: string; role: string; submittedCount: number; balance: { pendingCents: number; availableCents: number; withdrawalCents: number }; createdAt: Date }) => ({ id: u.id, name: u.name, email: u.email, role: u.role, submittedCount: u.submittedCount, balance: { ...u.balance, pendingUsd: u.balance.pendingCents / 100, availableUsd: u.balance.availableCents / 100, withdrawalUsd: u.balance.withdrawalCents / 100 }, createdAt: u.createdAt });
function setToken(res: import('express').Response, id: string) {
  const token = jwt.sign({}, config.JWT_SECRET, { subject: id, expiresIn: '7d' });
  res.cookie('token', token, { httpOnly: true, path: '/', sameSite: config.COOKIE_SAME_SITE, maxAge: 7 * 24 * 60 * 60 * 1000, secure: config.COOKIE_SAME_SITE === 'none' || process.env.NODE_ENV === 'production' });
}

authRouter.post('/register', async (req, res, next) => {
  try {
    const input = registerSchema.parse(req.body);
    const exists = await User.exists({ email: input.email });
    if (exists) return res.status(409).json({ error: 'Email is already registered' });
    const user = await User.create({ ...input, passwordHash: await bcrypt.hash(input.password, 10), role: 'user' });
    setToken(res, user.id);
    res.status(201).json({ user: profile(user) });
  } catch (err) { next(err); }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const input = loginSchema.parse(req.body);
    const user = await User.findOne({ email: input.email }).select('+passwordHash');
    if (!user || !(await bcrypt.compare(input.password, user.passwordHash))) return res.status(401).json({ error: 'Invalid email or password' });
    setToken(res, user.id);
    res.json({ user: profile(user) });
  } catch (err) { next(err); }
});

authRouter.post('/logout', (_req, res) => { res.clearCookie('token', { httpOnly: true, path: '/', sameSite: config.COOKIE_SAME_SITE, secure: config.COOKIE_SAME_SITE === 'none' || process.env.NODE_ENV === 'production' }); res.json({ ok: true }); });
authRouter.get('/me', requireAuth, async (req, res, next) => {
  try { const user = await User.findById(req.user!.id); if (!user) return res.status(404).json({ error: 'User not found' }); res.json({ user: profile(user) }); }
  catch (err) { next(err); }
});
