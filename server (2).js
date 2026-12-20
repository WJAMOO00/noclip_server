// HIDEOUT multiplayer server: rooms, quick play, private codes, map vote, match timer.
// Also serves the game itself at "/", so players just open your Render URL.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;
const HIDE_TIME = 20, MATCH_TIME = 240, VOTE_TIME = 8, END_TIME = 12, QUICK_WAIT = 15;
const EVENTS = { warehouse: ['lights', 'machines'], jungle: ['sprinklers', 'dusk', 'wind'] };

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); return res.end('ok'); }
  const file = path.join(__dirname, 'public', 'index.html');
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('HIDEOUT server is running.'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(data);
  });
});
const wss = new WebSocketServer({ server });

let nextId = 1;
const rooms = new Map();

function code() { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; let c; do { c = ''; for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)]; } while (rooms.has(c)); return c; }
function send(ws, m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
function bcast(room, m, except) { const s = JSON.stringify(m); for (const p of room.players.values()) if (p.ws !== except && p.ws.readyState === 1) p.ws.send(s); }
function roster(room) { return [...room.players.values()].map(p => ({ id: p.id, name: p.name, cos: p.cos, inMatch: p.inMatch })); }
function roomInfo(room) { bcast(room, { t: 'room', code: room.code, public: room.public, host: room.host, players: roster(room), state: room.state, countdown: room.countdownAt ? Math.max(0, Math.ceil((room.countdownAt - Date.now()) / 1000)) : null }); }
function clearTimers(room) { for (const t of room.timers) clearTimeout(t); room.timers = []; }
function later(room, sec, fn) { room.timers.push(setTimeout(fn, sec * 1000)); }

function makeRoom(isPublic) { const r = { code: code(), public: isPublic, players: new Map(), host: null, state: 'lobby', timers: [], votes: new Map(), alive: new Set(), seeker: null, map: null, countdownAt: null }; rooms.set(r.code, r); return r; }
function join(p, room) {
  leave(p);
  if (room.players.size >= MAX_PLAYERS) return send(p.ws, { t: 'err', msg: 'That lobby is full.' });
  room.players.set(p.id, p); p.room = room; p.inMatch = false;
  if (!room.host) room.host = p.id;
  send(p.ws, { t: 'joined', code: room.code });
  roomInfo(room); maybeQuickStart(room);
}
function leave(p) {
  const room = p.room; if (!room) return;
  room.players.delete(p.id); p.room = null;
  bcast(room, { t: 'left', id: p.id });
  if (room.players.size === 0) { clearTimers(room); rooms.delete(room.code); return; }
  if (room.host === p.id) room.host = room.players.keys().next().value;
  if (room.state === 'hide' || room.state === 'seek') {
    room.alive.delete(p.id);
    if (p.id === room.seeker) endMatch(room, 'hiders');
    else if (room.alive.size === 0 && room.state === 'seek') endMatch(room, 'seeker');
    else if ([...room.players.values()].filter(x => x.inMatch).length < 2) endMatch(room, room.alive.size ? 'hiders' : 'seeker');
  }
  if (room.state === 'lobby' && room.players.size < 2) room.countdownAt = null;
  roomInfo(room);
}
function maybeQuickStart(room) {
  if (!room.public || room.state !== 'lobby' || room.players.size < 2 || room.countdownAt) return;
  room.countdownAt = Date.now() + QUICK_WAIT * 1000; roomInfo(room);
  later(room, QUICK_WAIT, () => { room.countdownAt = null; if (room.state === 'lobby' && room.players.size >= 2) startVote(room); else roomInfo(room); });
}
function startVote(room) {
  clearTimers(room); room.state = 'vote'; room.votes = new Map(); room.countdownAt = null;
  bcast(room, { t: 'vote', dur: VOTE_TIME }); roomInfo(room);
  later(room, VOTE_TIME, () => startMatch(room));
}
function startMatch(room) {
  const players = [...room.players.values()];
  if (players.length < 2) { room.state = 'lobby'; return roomInfo(room); }
  let w = 0, j = 0; for (const v of room.votes.values()) v === 'jungle' ? j++ : w++;
  room.map = w > j ? 'warehouse' : j > w ? 'jungle' : (Math.random() < 0.5 ? 'warehouse' : 'jungle');
  const seeker = players[Math.floor(Math.random() * players.length)];
  room.seeker = seeker.id; room.alive = new Set(players.filter(p => p !== seeker).map(p => p.id));
  for (const p of players) p.inMatch = true;
  room.state = 'hide'; room.startedAt = Date.now();
  bcast(room, { t: 'start', map: room.map, seeker: room.seeker, len: MATCH_TIME, hide: HIDE_TIME, roster: roster(room), votes: { warehouse: w, jungle: j } });
  later(room, HIDE_TIME, () => {
    room.state = 'seek'; bcast(room, { t: 'phase', phase: 'seek', left: MATCH_TIME });
    later(room, MATCH_TIME, () => endMatch(room, 'hiders'));
    scheduleEvent(room, 55 + Math.random() * 30, MATCH_TIME);
  });
}
function scheduleEvent(room, inSec, left) {
  if (left - inSec < 25) return;
  later(room, inSec, () => {
    if (room.state !== 'seek') return;
    const ev = EVENTS[room.map][Math.floor(Math.random() * EVENTS[room.map].length)], dur = ev === 'dusk' ? 20 : 15;
    bcast(room, { t: 'event', ev, dur });
    scheduleEvent(room, dur + 55 + Math.random() * 30, left - inSec);
  });
}
function endMatch(room, winner) {
  if (room.state !== 'hide' && room.state !== 'seek') return;
  clearTimers(room); room.state = 'end';
  bcast(room, { t: 'end', winner, alive: [...room.alive] });
  later(room, END_TIME, () => { room.state = 'lobby'; for (const p of room.players.values()) p.inMatch = false; roomInfo(room); maybeQuickStart(room); });
}

wss.on('connection', ws => {
  const p = { id: nextId++, ws, name: 'Player', cos: {}, room: null, inMatch: false };
  send(ws, { t: 'welcome', id: p.id });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const room = p.room;
    switch (m.t) {
      case 'hello': p.name = String(m.name || 'Player').slice(0, 16); p.cos = m.cos || {}; break;
      case 'quick': {
        let r = [...rooms.values()].find(r => r.public && r.state === 'lobby' && r.players.size < MAX_PLAYERS);
        if (!r) r = [...rooms.values()].find(r => r.public && r.players.size < MAX_PLAYERS);
        join(p, r || makeRoom(true)); break;
      }
      case 'create': join(p, makeRoom(false)); break;
      case 'join': { const r = rooms.get(String(m.code || '').toUpperCase()); if (!r) send(ws, { t: 'err', msg: 'No lobby with that code.' }); else join(p, r); break; }
      case 'leave': leave(p); send(ws, { t: 'leftRoom' }); break;
      case 'start': if (room && room.host === p.id && room.state === 'lobby') { if (room.players.size < 2) send(ws, { t: 'err', msg: 'You need at least 2 players.' }); else startVote(room); } break;
      case 'vote': if (room && room.state === 'vote' && (m.map === 'warehouse' || m.map === 'jungle')) { room.votes.set(p.id, m.map); let w = 0, j = 0; for (const v of room.votes.values()) v === 'jungle' ? j++ : w++; bcast(room, { t: 'votes', warehouse: w, jungle: j }); } break;
      case 'st': if (room && p.inMatch) { m.id = p.id; bcast(room, m, ws); } break;
      case 'fx': if (room && p.inMatch) { m.id = p.id; bcast(room, m, ws); } break;
      case 'elim':
        if (room && room.state === 'seek' && p.id === room.seeker && room.alive.has(m.id)) {
          room.alive.delete(m.id); bcast(room, { t: 'elim', id: m.id, by: p.id });
          if (room.alive.size === 0) endMatch(room, 'seeker');
        }
        break;
    }
  });
  ws.on('close', () => leave(p));
});

server.listen(PORT, () => console.log('HIDEOUT server on port ' + PORT));
