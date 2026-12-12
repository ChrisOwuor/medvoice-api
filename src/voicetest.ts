import { Server } from 'socket.io';

const io = new Server(4001, { cors: { origin: '*' } });

io.on('connection', (s) => {
  s.on('join', (room: string) => {
    const size = io.sockets.adapter.rooms.get(room)?.size ?? 0;
    if (size >= 2) return s.emit('full');
    s.join(room);
    if (size === 1) s.to(room).emit('ready'); // first person makes the offer
  });
  s.on('signal', (room: string, data: unknown) => s.to(room).emit('signal', data));
});

console.log('voice test relay on http://localhost:4001');