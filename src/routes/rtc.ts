import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { config, iceServerSchema, rtcIceServers } from '../config';

export const rtcRouter = Router();
const issuedAt = new Map<string, number[]>();
const cloudflareResponse = z.object({ iceServers: z.array(iceServerSchema).min(1) });

rtcRouter.get('/ice-servers', requireAuth, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!config.CLOUDFLARE_TURN_KEY_ID || !config.CLOUDFLARE_TURN_KEY_SECRET) {
    return res.json({ iceServers: rtcIceServers, expiresInSeconds: null, provider: 'static' });
  }

  const now = Date.now();
  const recent = (issuedAt.get(req.user!.id) ?? []).filter(time => now - time < 60_000);
  if (recent.length >= 30) return res.status(429).json({ error: 'Too many ICE credential requests; try again shortly' });
  recent.push(now);
  issuedAt.set(req.user!.id, recent);

  try {
    const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(config.CLOUDFLARE_TURN_KEY_ID)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.CLOUDFLARE_TURN_KEY_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: config.TURN_CREDENTIAL_TTL_SECONDS }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      console.error(`Cloudflare TURN credential request failed with status ${response.status}`);
      return res.status(502).json({ error: 'Could not obtain TURN credentials' });
    }
    const credentials = cloudflareResponse.parse(await response.json());
    return res.json({ ...credentials, expiresInSeconds: config.TURN_CREDENTIAL_TTL_SECONDS, provider: 'cloudflare' });
  } catch (error) {
    console.error('Cloudflare TURN credential request failed', error);
    return res.status(502).json({ error: 'Could not obtain TURN credentials' });
  }
});
