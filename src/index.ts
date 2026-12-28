import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { createServer } from 'node:http';
import { ZodError } from 'zod';
import { config } from './config';
import { authRouter } from './routes/auth';
import { roomsRouter } from './routes/rooms';
import { adminRouter } from './routes/admin';
import { uploadRouter } from './routes/recordings';
import { recoverRoomsOnStartup } from './services/rooms';
import { attachRealtime } from './services/realtime';
import { walletRouter } from './routes/wallet';
import { rtcRouter } from './routes/rtc';
import { withdrawalsRouter } from './routes/withdrawals';
import { pairsRouter } from './routes/pairs';

const app = express();
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
app.use(cors({ origin: config.CLIENT_ORIGIN, credentials: true }));
app.use(express.json());
app.use(cookieParser());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.use('/api/auth', authRouter);
app.use('/api/rooms', roomsRouter);
app.use('/api/pairs', pairsRouter);
app.use('/api/admin', adminRouter);
app.use('/api/wallet', walletRouter);
app.use('/api/rtc', rtcRouter);
app.use('/api/withdrawals', withdrawalsRouter);
app.use('/api', uploadRouter);
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof ZodError) return res.status(400).json({ error: err.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join(', ') });
  if (err instanceof mongoose.Error.ValidationError) return res.status(400).json({ error: err.message });
  if (err instanceof mongoose.Error.CastError) return res.status(400).json({ error: 'Invalid identifier' });
  if (err && typeof err === 'object' && 'code' in err && err.code === 11000) return res.status(409).json({ error: 'Email is already registered' });
  if (err instanceof Error && err.message.includes('File too large')) return res.status(413).json({ error: 'Audio file exceeds the 512MB limit' });
  if (err instanceof Error && err.message.startsWith('Only audio/')) return res.status(400).json({ error: err.message });
  console.error(err);
  return res.status(500).json({ error: 'Internal server error' });
});

const server = createServer(app);
attachRealtime(server);

mongoose.connect(config.MONGODB_URI).then(() => {
  return recoverRoomsOnStartup().then(() => {
    server.listen(config.PORT, () => console.log(`medvoice-api on http://localhost:${config.PORT}`));
  });
}).catch(error => { console.error('MongoDB connection failed', error); process.exit(1); });
