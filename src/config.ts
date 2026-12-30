import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: process.env.NODE_ENV === 'production' ? '.env.production' : '.env' });

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().min(1),
  JWT_SECRET: z.string().min(16),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  COOKIE_SAME_SITE: z.enum(['lax', 'none']).default('lax'),
  ADMIN_EMAIL: z.string().email(),
  ADMIN_PASSWORD: z.string().min(8),
  RATE_CENTS_PER_HOUR: z.coerce.number().int().positive().default(500),
  UPLOAD_GRACE_MIN: z.coerce.number().int().positive().default(10),
  ROOM_IDLE_MINUTES: z.coerce.number().int().positive().default(10),
  ROOM_CLEANUP_INTERVAL_MINUTES: z.coerce.number().int().positive().default(1),
  RTC_ICE_SERVERS: z.string().default('[{"urls":"stun:stun.l.google.com:19302"}]'),
  CLOUDFLARE_TURN_KEY_ID: z.string().optional(),
  CLOUDFLARE_TURN_KEY_SECRET: z.string().optional(),
  TURN_CREDENTIAL_TTL_SECONDS: z.coerce.number().int().min(300).max(172800).default(3600),
  AGORA_APP_ID: z.string().optional(),
  AGORA_APP_CERTIFICATE: z.string().optional(),
  AGORA_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).max(86400).default(7200),
  STORAGE_PROVIDER: z.enum(['local', 's3']).default('local'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_SESSION_TOKEN: z.string().optional(),
  S3_PRESIGN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
});

export const config = envSchema.superRefine((env, ctx) => {
  if (Boolean(env.CLOUDFLARE_TURN_KEY_ID) !== Boolean(env.CLOUDFLARE_TURN_KEY_SECRET)) {
    ctx.addIssue({ code: 'custom', message: 'CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_SECRET must be set together', path: ['CLOUDFLARE_TURN_KEY_ID'] });
  }
  if (env.STORAGE_PROVIDER === 's3' && (!env.S3_BUCKET || !env.S3_REGION || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)) {
    ctx.addIssue({ code: 'custom', message: 'S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required when STORAGE_PROVIDER=s3', path: ['STORAGE_PROVIDER'] });
  }
  if (Boolean(env.AGORA_APP_ID) !== Boolean(env.AGORA_APP_CERTIFICATE)) {
    ctx.addIssue({ code: 'custom', message: 'AGORA_APP_ID and AGORA_APP_CERTIFICATE must be set together', path: ['AGORA_APP_ID'] });
  }
}).parse(process.env);

export const iceServerSchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  username: z.string().optional(),
  credential: z.string().optional(),
});
export const rtcIceServers = z.array(iceServerSchema).min(1).parse(JSON.parse(config.RTC_ICE_SERVERS));
