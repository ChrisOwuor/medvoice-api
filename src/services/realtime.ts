import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config';
import { Room } from '../models/Room';

let io: Server | undefined;
const socketRooms = new Map<string, Set<string>>();
const roomPayload = z.object({ roomId: z.string().regex(/^[a-f\d]{24}$/i) });
const signalPayload = roomPayload.extend({ data: z.unknown() });

function readToken(cookieHeader: string | undefined): string | undefined {
  const pair = cookieHeader?.split(';').map(value => value.trim()).find(value => value.startsWith('token='));
  if (!pair) return undefined;
  const token = pair.slice('token='.length);
  try { return decodeURIComponent(token); }
  catch { return token; }
}

export function attachRealtime(server: HttpServer) {
  io = new Server(server, { cors: { origin: config.CLIENT_ORIGIN, credentials: true } });
  io.use((socket, next) => {
    const token = readToken(socket.handshake.headers.cookie);
    if (!token) return next(new Error('Authentication required'));
    try {
      const payload = jwt.verify(token, config.JWT_SECRET) as jwt.JwtPayload;
      if (typeof payload.sub !== 'string') return next(new Error('Invalid token subject'));
      socket.data.userId = payload.sub;
      next();
    } catch {
      next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', socket => {
    const userId = socket.data.userId as string;
    socket.on('room:join', async (payload: unknown) => {
      try {
        const { roomId } = roomPayload.parse(payload);
        const member = await Room.exists({ _id: roomId, members: userId });
        if (!member) return socket.emit('room:error', { error: 'Room membership required' });
        const existingSockets = await io!.in(roomId).fetchSockets();
        await socket.join(roomId);
        await socket.join(`room:${roomId}:user:${userId}`);
        const rooms = socketRooms.get(socket.id) ?? new Set<string>();
        rooms.add(roomId);
        socketRooms.set(socket.id, rooms);
        const onlineIds = new Set(existingSockets.map(existing => existing.data.userId as string));
        for (const onlineId of onlineIds) socket.emit('room:presence', { roomId, userId: onlineId, online: true });
        io!.to(roomId).emit('room:presence', { roomId, userId, online: true });
      } catch { socket.emit('room:error', { error: 'Invalid room join request' }); }
    });

    socket.on('signal', async (payload: unknown) => {
      try {
        const { roomId, data } = signalPayload.parse(payload);
        const room = await Room.findOne({ _id: roomId, members: userId }).select('members');
        if (!room) return socket.emit('room:error', { error: 'Room membership required' });
        const otherMember = room.members.find(memberId => memberId.toString() !== userId);
        if (!otherMember) return socket.emit('room:error', { error: 'Room has no other member yet' });
        io!.to(`room:${roomId}:user:${otherMember.toString()}`).emit('signal', { roomId, data, from: userId });
      } catch { socket.emit('room:error', { error: 'Invalid signal request' }); }
    });

    socket.on('disconnect', async () => {
      const rooms = socketRooms.get(socket.id) ?? new Set<string>();
      socketRooms.delete(socket.id);
      for (const roomId of rooms) {
        const remaining = await io!.in(`room:${roomId}:user:${userId}`).fetchSockets();
        if (remaining.length === 0) {
          io!.to(roomId).emit('room:presence', { roomId, userId, online: false });
          const now = new Date();
          const active = await Room.findOne({ _id: roomId, status: 'recording', members: userId, pausedAt: { $exists: false } });
          if (active) {
            await Room.updateOne({ _id: roomId, status: 'recording', pausedAt: { $exists: false } }, { $set: { pausedAt: now } });
            io!.to(roomId).emit('room:changed', { roomId });
          }
        }
      }
    });
  });
  return io;
}

export function emitRoomChanged(roomId: string) {
  io?.to(roomId).emit('room:changed', { roomId });
}

export function emitRoomCancelled(roomId: string) {
  io?.to(roomId).emit('room:cancelled', { roomId });
}
