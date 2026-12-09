const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const MAX_MESSAGE_LENGTH = 500;
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 5000;
const SAME_COUNTRY_FALLBACK_MS = 1500;
const REPORTS_FILE = process.env.REPORTS_FILE || path.join(__dirname, 'reports.json');

const PROFANITY_WORDS = [
  'asshole', 'bastard', 'bitch', 'bullshit', 'crap', 'cunt', 'damn',
  'dick', 'douche', 'fuck', 'fucking', 'motherfucker', 'piss', 'prick',
  'pussy', 'shit', 'slut', 'whore',
];
const PROFANITY_REGEX = new RegExp(`\\b(${PROFANITY_WORDS.join('|')})\\b`, 'gi');

app.use(express.static(path.join(__dirname, 'public')));

// In-memory state (no database required)
const waitingQueue = []; // Array<{ socketId: string, country: string }>
const activePairs = new Map(); // socketId -> { roomId: string, partnerId: string }
const lastPartnerIds = new Map(); // socketId -> string
const userCountries = new Map(); // socketId -> string
const fallbackTimers = new Map(); // socketId -> NodeJS.Timeout
const blockedUsers = new Map(); // socketId -> Set<string>
const messageTimestamps = new Map(); // socketId -> number[]

let reportWriteChain = Promise.resolve();

function filterProfanity(text) {
  return text.replace(PROFANITY_REGEX, '***');
}

function isRateLimited(socketId) {
  const now = Date.now();
  const recent = (messageTimestamps.get(socketId) || []).filter(
    (ts) => now - ts < RATE_LIMIT_WINDOW_MS
  );

  if (recent.length >= RATE_LIMIT_MAX) {
    messageTimestamps.set(socketId, recent);
    return true;
  }

  recent.push(now);
  messageTimestamps.set(socketId, recent);
  return false;
}

function addBlock(blockerId, targetId) {
  if (!blockerId || !targetId || blockerId === targetId) return;
  let set = blockedUsers.get(blockerId);
  if (!set) {
    set = new Set();
    blockedUsers.set(blockerId, set);
  }
  set.add(targetId);
}

function isBlockedBetween(aId, bId) {
  return Boolean(
    blockedUsers.get(aId)?.has(bId) || blockedUsers.get(bId)?.has(aId)
  );
}

function saveReport(entry) {
  reportWriteChain = reportWriteChain.then(async () => {
    let reports = [];
    try {
      const raw = await fs.promises.readFile(REPORTS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        reports = parsed;
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
    }
    reports.push(entry);
    await fs.promises.writeFile(REPORTS_FILE, JSON.stringify(reports, null, 2), 'utf8');
  });
  return reportWriteChain;
}

function clearFallbackTimer(socketId) {
  const timer = fallbackTimers.get(socketId);
  if (timer) {
    clearTimeout(timer);
    fallbackTimers.delete(socketId);
  }
}

function removeFromQueue(socketId) {
  clearFallbackTimer(socketId);
  for (let i = waitingQueue.length - 1; i >= 0; i--) {
    if (waitingQueue[i].socketId === socketId) {
      waitingQueue.splice(i, 1);
    }
  }
}

function leaveCurrentChat(socket, { notifyPartner = true } = {}) {
  const pair = activePairs.get(socket.id);
  if (!pair) return;

  activePairs.delete(socket.id);
  activePairs.delete(pair.partnerId);
  socket.leave(pair.roomId);

  const partnerSocket = io.sockets.sockets.get(pair.partnerId);
  if (partnerSocket) {
    partnerSocket.leave(pair.roomId);
    if (notifyPartner) {
      partnerSocket.emit('stranger-left');
    }
  }
}

function findWaitingPartner(mySocketId, myCountry) {
  let differentIndex = -1;
  let sameIndex = -1;

  for (let i = 0; i < waitingQueue.length; i++) {
    const candidate = waitingQueue[i];
    const candidateSocket = io.sockets.sockets.get(candidate.socketId);

    // Prune stale entries from disconnected sockets
    if (!candidateSocket || !candidateSocket.connected) {
      clearFallbackTimer(candidate.socketId);
      waitingQueue.splice(i, 1);
      i--;
      continue;
    }

    if (
      candidate.socketId === mySocketId ||
      isBlockedBetween(mySocketId, candidate.socketId)
    ) {
      continue;
    }

    if (candidate.country !== myCountry && differentIndex === -1) {
      differentIndex = i;
      break;
    }

    if (sameIndex === -1) {
      sameIndex = i;
    }
  }

  return { differentIndex, sameIndex };
}

function matchOrEnqueue(socket, { allowSameCountry = false } = {}) {
  if (!socket.connected || activePairs.has(socket.id)) return;

  const myCountry = userCountries.get(socket.id);
  if (!myCountry) return;

  removeFromQueue(socket.id);

  const { differentIndex, sameIndex } = findWaitingPartner(socket.id, myCountry);
  const partnerIndex =
    differentIndex !== -1 ? differentIndex : allowSameCountry ? sameIndex : -1;

  if (partnerIndex === -1) {
    waitingQueue.push({ socketId: socket.id, country: myCountry });
    socket.emit('waiting');

    if (sameIndex !== -1) {
      const timer = setTimeout(() => {
        fallbackTimers.delete(socket.id);
        matchOrEnqueue(socket, { allowSameCountry: true });
      }, SAME_COUNTRY_FALLBACK_MS);
      fallbackTimers.set(socket.id, timer);
    }
    return;
  }

  const [partner] = waitingQueue.splice(partnerIndex, 1);
  clearFallbackTimer(partner.socketId);

  const partnerSocket = io.sockets.sockets.get(partner.socketId);
  if (!partnerSocket || !partnerSocket.connected) {
    matchOrEnqueue(socket, { allowSameCountry });
    return;
  }

  const roomId = crypto.randomUUID();
  socket.join(roomId);
  partnerSocket.join(roomId);

  activePairs.set(socket.id, { roomId, partnerId: partnerSocket.id });
  activePairs.set(partnerSocket.id, { roomId, partnerId: socket.id });
  lastPartnerIds.set(socket.id, partnerSocket.id);
  lastPartnerIds.set(partnerSocket.id, socket.id);

  socket.emit('matched', { partnerCountry: partner.country });
  partnerSocket.emit('matched', { partnerCountry: myCountry });
}

io.on('connection', (socket) => {
  socket.on('start-chat', ({ country } = {}) => {
    if (typeof country !== 'string') return;
    const cleanCountry = country.trim().slice(0, 100);
    if (!cleanCountry) return;

    userCountries.set(socket.id, cleanCountry);
    leaveCurrentChat(socket, { notifyPartner: true });
    matchOrEnqueue(socket);
  });

  socket.on('send-message', ({ text } = {}, ack) => {
    const pair = activePairs.get(socket.id);
    if (!pair || typeof text !== 'string') {
      if (typeof ack === 'function') ack({ ok: false, error: 'not-in-chat' });
      return;
    }

    const trimmed = text.trim().slice(0, MAX_MESSAGE_LENGTH);
    if (!trimmed) {
      if (typeof ack === 'function') ack({ ok: false, error: 'empty' });
      return;
    }

    if (isRateLimited(socket.id)) {
      if (typeof ack === 'function') {
        ack({ ok: false, error: 'rate-limit', message: 'Slow down' });
      }
      return;
    }

    const cleanText = filterProfanity(trimmed);
    const payload = {
      text: cleanText,
      timestamp: Date.now(),
    };

    io.to(pair.partnerId).emit('message', payload);
    if (typeof ack === 'function') {
      ack({ ok: true, text: cleanText, timestamp: payload.timestamp });
    }
  });

  socket.on('report-user', async (_, ack) => {
    const targetId = activePairs.get(socket.id)?.partnerId || lastPartnerIds.get(socket.id);
    if (!targetId) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }

    try {
      await saveReport({
        reporterId: socket.id,
        reportedId: targetId,
        timestamp: new Date().toISOString(),
      });
      if (typeof ack === 'function') {
        ack({ ok: true, message: "Thanks, we'll review this" });
      }
    } catch (err) {
      console.error('Failed to save report:', err);
      if (typeof ack === 'function') ack({ ok: false });
    }
  });

  socket.on('block-user', (_, ack) => {
    const pair = activePairs.get(socket.id);
    const targetId = pair?.partnerId || lastPartnerIds.get(socket.id);
    if (!targetId) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }

    addBlock(socket.id, targetId);
    if (typeof ack === 'function') ack({ ok: true });

    if (pair) {
      leaveCurrentChat(socket, { notifyPartner: true });
      matchOrEnqueue(socket);
    }
  });

  socket.on('next', () => {
    removeFromQueue(socket.id);
    leaveCurrentChat(socket, { notifyPartner: true });
    matchOrEnqueue(socket);
  });

  socket.on('cancel-wait', () => {
    removeFromQueue(socket.id);
    leaveCurrentChat(socket, { notifyPartner: true });
  });

  socket.on('disconnect', () => {
    removeFromQueue(socket.id);
    leaveCurrentChat(socket, { notifyPartner: true });
    userCountries.delete(socket.id);
    lastPartnerIds.delete(socket.id);
    blockedUsers.delete(socket.id);
    messageTimestamps.delete(socket.id);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Stranger Chat running at http://localhost:${PORT}`);
  });
}

module.exports = { app, server, io, filterProfanity };
