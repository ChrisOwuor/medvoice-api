import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().min(1),
  JWT_SECRET: z.string().min(16),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  COOKIE_SAME_SITE: z.enum(['lax', 'none']).default('lax'),
  ADMIN_EMAIL: z.string().email(),
  ADMIN_PASSWORD: z.string().min(8),
  RATE_CENTS_PER_HOUR: z.coerce.number().int().positive().default(500),
  MAX_RECORDING_SEC: z.coerce.number().int().positive().default(900),
  UPLOAD_GRACE_MIN: z.coerce.number().int().positive().default(10),
  ROOM_IDLE_MINUTES: z.coerce.number().int().positive().default(10),
  ROOM_CLEANUP_INTERVAL_MINUTES: z.coerce.number().int().positive().default(1),
  RTC_ICE_SERVERS: z.string().default('[{"urls":"stun:stun.l.google.com:19302"}]'),
  CLOUDFLARE_TURN_KEY_ID: z.string().optional(),
  CLOUDFLARE_TURN_KEY_SECRET: z.string().optional(),
  TURN_CREDENTIAL_TTL_SECONDS: z.coerce.number().int().min(300).max(172800).default(3600),
});

export const config = envSchema.superRefine((env, ctx) => {
  if (Boolean(env.CLOUDFLARE_TURN_KEY_ID) !== Boolean(env.CLOUDFLARE_TURN_KEY_SECRET)) {
    ctx.addIssue({ code: 'custom', message: 'CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_SECRET must be set together', path: ['CLOUDFLARE_TURN_KEY_ID'] });
  }
}).parse(process.env);

export const iceServerSchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  username: z.string().optional(),
  credential: z.string().optional(),
});
export const rtcIceServers = z.array(iceServerSchema).min(1).parse(JSON.parse(config.RTC_ICE_SERVERS));
