import { Router } from 'express';
import { createHash } from 'node:crypto';
import { RtcRole, RtcTokenBuilder } from 'agora-token';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { config, iceServerSchema, rtcIceServers } from '../config';
import { Room } from '../models/Room';

export const rtcRouter = Router();
const issuedAt = new Map<string, number[]>();
const cloudflareResponse = z.object({ iceServers: z.array(iceServerSchema).min(1) });

rtcRouter.get('/agora-token/:roomId', requireAuth, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!config.AGORA_APP_ID || !config.AGORA_APP_CERTIFICATE) return res.status(503).json({ error: 'Agora Studio is not configured' });
  const roomId = z.string().regex(/^[a-f\d]{24}$/i).safeParse(req.params.roomId);
  if (!roomId.success) return res.status(400).json({ error: 'Invalid room id' });
  const room = await Room.findById(roomId.data).select('members rtcProvider status').lean();
  if (!room || !room.members.some(member => member.toString() === req.user!.id)) return res.status(404).json({ error: 'Room not found or you are not a member' });
  if (room.rtcProvider !== 'agora') return res.status(409).json({ error: 'This room uses the standard WebRTC call' });
  if (!['waiting', 'joined', 'audio_check', 'recording'].includes(room.status)) return res.status(409).json({ error: 'This room is no longer available for a call' });
  const uid = createHash('sha256').update(`${roomId.data}:${req.user!.id}`).digest().readUInt32BE(0) || 1;
  const expiresAt = Math.floor(Date.now() / 1000) + config.AGORA_TOKEN_TTL_SECONDS;
  const token = RtcTokenBuilder.buildTokenWithUid(config.AGORA_APP_ID, config.AGORA_APP_CERTIFICATE, roomId.data, uid, RtcRole.PUBLISHER, expiresAt, expiresAt);
  return res.json({ appId: config.AGORA_APP_ID, channel: roomId.data, uid, token, expiresAt });
});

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
