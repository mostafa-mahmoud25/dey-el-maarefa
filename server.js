'use strict';

const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const { RoomManager, verifyPassword } = require('./src/game');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function sendFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  // Share link: /r/<CODE>?k=<joinToken> serves the app; the client reads the path.
  if (url.pathname.startsWith('/r/')) {
    return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
  }
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const full = path.join(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  sendFile(res, full);
});

const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 20000,
});

const rooms = new RoomManager();
const socketIndex = new Map(); // socketId -> {roomCode, playerId}

function publicBase(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

function broadcast(room) {
  for (const player of room.players.values()) {
    if (!player.connected || !player.socketId) continue;
    const socket = io.sockets.sockets.get(player.socketId);
    if (socket) socket.emit('state', room.snapshotFor(player.id));
  }
}

function wireRoom(room) {
  room.onUpdate = () => broadcast(room);
}

io.on('connection', (socket) => {
  const sendError = (message) => socket.emit('app:error', { message });

  function current() {
    const ref = socketIndex.get(socket.id);
    if (!ref) return null;
    const room = rooms.get(ref.roomCode);
    if (!room) return null;
    const player = room.players.get(ref.playerId);
    if (!player) return null;
    return { room, player };
  }

  socket.on('room:create', (payload = {}, ack) => {
    const { playerName, roomName, password, maxRounds } = payload;
    const room = rooms.create({ name: roomName, password, maxRounds });
    wireRoom(room);
    const { player, error } = room.addPlayer(playerName);
    if (error) return sendError(error);
    socket.join(room.code);
    socketIndex.set(socket.id, { roomCode: room.code, playerId: player.id });
    room.attachSocket(player.id, socket.id);
    const reply = {
      roomCode: room.code,
      playerId: player.id,
      token: player.token,
      shareUrl: `${publicBase(socket.request)}/r/${room.code}?k=${room.joinToken}`,
    };
    socket.emit('room:joined', reply);
    if (typeof ack === 'function') ack(reply);
    broadcast(room);
  });

  socket.on('room:join', (payload = {}, ack) => {
    const { playerName, roomCode, password, joinToken } = payload;
    const room = rooms.get(roomCode);
    if (!room) return sendError('الغرفة مش موجودة. اتأكد من الكود.');
    const viaLink = joinToken && joinToken === room.joinToken;
    if (!viaLink && !verifyPassword(password, room.passwordHash)) {
      return sendError('كلمة السر غلط.');
    }
    if (room.players.size >= 4) return sendError('الغرفة كاملة (٤ لاعبين كحد أقصى).');
    const { player, error } = room.addPlayer(playerName);
    if (error) return sendError(error);
    socket.join(room.code);
    socketIndex.set(socket.id, { roomCode: room.code, playerId: player.id });
    room.attachSocket(player.id, socket.id);
    const reply = {
      roomCode: room.code,
      playerId: player.id,
      token: player.token,
      shareUrl: `${publicBase(socket.request)}/r/${room.code}?k=${room.joinToken}`,
    };
    socket.emit('room:joined', reply);
    if (typeof ack === 'function') ack(reply);
    broadcast(room);
  });

  socket.on('room:rejoin', (payload = {}) => {
    const { roomCode, playerId, token } = payload;
    const room = rooms.get(roomCode);
    if (!room) return sendError('الغرفة اتقفلت.');
    const player = room.players.get(playerId);
    if (!player || player.token !== token) return sendError('مش قادرين نرجّعك للغرفة.');
    socket.join(room.code);
    socketIndex.set(socket.id, { roomCode: room.code, playerId: player.id });
    room.attachSocket(player.id, socket.id);
    socket.emit('room:joined', {
      roomCode: room.code,
      playerId: player.id,
      token: player.token,
      shareUrl: `${publicBase(socket.request)}/r/${room.code}?k=${room.joinToken}`,
    });
    broadcast(room);
  });

  socket.on('lobby:ready', (payload = {}) => {
    const ctx = current();
    if (!ctx) return;
    ctx.room.setReady(ctx.player.id, payload.ready !== false);
    broadcast(ctx.room);
  });

  socket.on('room:maxRounds', (payload = {}) => {
    const ctx = current();
    if (!ctx) return;
    ctx.room.setMaxRounds(ctx.player.id, payload.rounds);
    broadcast(ctx.room);
  });

  socket.on('room:questionsPerRound', (payload = {}) => {
    const ctx = current();
    if (!ctx) return;
    ctx.room.setQuestionsPerRound(ctx.player.id, payload.count);
    broadcast(ctx.room);
  });

  socket.on('match:end', () => {
    const ctx = current();
    if (!ctx) return;
    const res = ctx.room.endMatch(ctx.player.id);
    if (res && res.error) sendError(res.error);
    broadcast(ctx.room);
  });

  socket.on('target:select', (payload = {}) => {
    const ctx = current();
    if (!ctx) return;
    const res = ctx.room.chooseTarget(ctx.player.id, payload.targetId);
    if (res && res.error) sendError(res.error);
    broadcast(ctx.room);
  });

  socket.on('lifeline:use', (payload = {}) => {
    const ctx = current();
    if (!ctx) return;
    const res = ctx.room.useHelper(ctx.player.id, payload.type);
    if (res && res.error) sendError(res.error);
    broadcast(ctx.room);
  });

  socket.on('question:answer', (payload = {}) => {
    const ctx = current();
    if (!ctx) return;
    const res = ctx.room.submitAnswer(ctx.player.id, payload.option);
    if (res && res.error) sendError(res.error);
    broadcast(ctx.room);
  });

  socket.on('tiebreaker:answer', (payload = {}) => {
    const ctx = current();
    if (!ctx) return;
    const res = ctx.room.submitTiebreak(ctx.player.id, payload.value);
    if (res && res.error) sendError(res.error);
    broadcast(ctx.room);
  });

  socket.on('rematch:vote', () => {
    const ctx = current();
    if (!ctx) return;
    ctx.room.rematch(ctx.player.id);
    broadcast(ctx.room);
  });

  socket.on('room:leave', () => {
    const ctx = current();
    if (!ctx) return;
    ctx.room.leaveMatch(ctx.player.id);
    socket.leave(ctx.room.code);
    socketIndex.delete(socket.id);
    broadcast(ctx.room);
  });

  socket.on('disconnect', () => {
    const ref = socketIndex.get(socket.id);
    socketIndex.delete(socket.id);
    if (!ref) return;
    const room = rooms.get(ref.roomCode);
    if (!room) return;
    const player = room.players.get(ref.playerId);
    if (!player || player.socketId !== socket.id) return;
    room.markDisconnected(player.id);
    broadcast(room);
  });
});

server.listen(PORT, () => {
  console.log(`ضي المعرفة شغالة على المنفذ ${PORT}`);
});
