// NOCLIP co-op relay server + HIDEOUT multiplayer server (one Render service, two games).
// NOCLIP: unchanged, at "/" (game page = index.html, sockets with ?room=&role=).
// HIDEOUT: game page at "/hideout" (hideout.html), sockets at "/hideout".
// --- NOCLIP ---
// The host's game runs the world; this server just passes messages between the
// host and up to 3 other players in the same room.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const MAX_GUESTS = 3;
const rooms = new Map(); // code -> { host, guests: Map(id -> socket), next }

// The game page (index.html in this same folder), served at the site's main address.
let page = null;
try { page = fs.readFileSync(path.join(__dirname, 'index.html')); } catch (e) { console.log('No index.html found: serving status text only'); }

let hidePage = null;
try { hidePage = fs.readFileSync(path.join(__dirname, 'hideout.html')); } catch (e) { console.log('No hideout.html found: HIDEOUT page not served'); }

const server = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (p === '/hideout' || p === '/hideout/') {
    if (!hidePage) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('hideout.html is missing from the server folder.'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(hidePage);
  }
  if (page && (p === '/' || p === '/index.html' || p === '/play')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(page);
  }
  res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
  res.end(`NOCLIP relay is running. Rooms open: ${rooms.size}\n`);
});

const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });
const send = (ws, obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://x');
  const room = (url.searchParams.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  const role = url.searchParams.get('role');
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  if (url.pathname === '/hideout' || url.pathname === '/hideout/') return hideoutConnection(ws);
  if (!room) { send(ws, { sys: 'error', msg: 'No room code' }); return ws.close(); }

  if (role === 'host') {
    if (rooms.has(room)) { send(ws, { sys: 'taken' }); return ws.close(); }
    const r = { host: ws, guests: new Map(), next: 1 };
    rooms.set(room, r);
    send(ws, { sys: 'ok', id: 'H' });
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.to === '*') r.guests.forEach(g => send(g, { d: m.d }));
      else if (m.to && r.guests.has(m.to)) send(r.guests.get(m.to), { d: m.d });
      else if (m.kick && r.guests.has(m.kick)) r.guests.get(m.kick).close();
    });
    ws.on('close', () => {
      r.guests.forEach(g => { send(g, { sys: 'hostgone' }); g.close(); });
      if (rooms.get(room) === r) rooms.delete(room);
    });
    return;
  }

  // joining player
  const r = rooms.get(room);
  if (!r) { send(ws, { sys: 'noroom' }); return ws.close(); }
  if (r.guests.size >= MAX_GUESTS) { send(ws, { sys: 'full' }); return ws.close(); }
  const id = 'C' + (r.next++);
  r.guests.set(id, ws);
  send(ws, { sys: 'ok', id });
  send(r.host, { sys: 'join', id });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    send(r.host, { from: id, d: m.d });
  });
  ws.on('close', () => { r.guests.delete(id); send(r.host, { sys: 'leave', id }); });
});


// ================= HIDEOUT =================
// Rooms, quick play, private codes, map vote, random Seeker, match timer, map events.
const H_MAX_PLAYERS = 10;
const HIDE_TIME = 20, MATCH_TIME = 240, VOTE_TIME = 8, END_TIME = 12, QUICK_WAIT = 15;
const EVENTS = { warehouse: ['lights', 'machines'], jungle: ['sprinklers', 'dusk', 'wind'] };
let nextId = 1;
const hRooms = new Map();

function code() { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; let c; do { c = ''; for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)]; } while (hRooms.has(c)); return c; }
function hsend(ws, m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
function bcast(room, m, except) { const s = JSON.stringify(m); for (const p of room.players.values()) if (p.ws !== except && p.ws.readyState === 1) p.ws.send(s); }
function roster(room) { return [...room.players.values()].map(p => ({ id: p.id, name: p.name, cos: p.cos, inMatch: p.inMatch })); }
function roomInfo(room) { bcast(room, { t: 'room', code: room.code, public: room.public, host: room.host, players: roster(room), state: room.state, countdown: room.countdownAt ? Math.max(0, Math.ceil((room.countdownAt - Date.now()) / 1000)) : null }); }
function clearTimers(room) { for (const t of room.timers) clearTimeout(t); room.timers = []; }
function later(room, sec, fn) { room.timers.push(setTimeout(fn, sec * 1000)); }

function makeRoom(isPublic) { const r = { code: code(), public: isPublic, players: new Map(), host: null, state: 'lobby', timers: [], votes: new Map(), alive: new Set(), seeker: null, map: null, countdownAt: null }; hRooms.set(r.code, r); return r; }
function join(p, room) {
  leave(p);
  if (room.players.size >= H_MAX_PLAYERS) return hsend(p.ws, { t: 'err', msg: 'That lobby is full.' });
  room.players.set(p.id, p); p.room = room; p.inMatch = false;
  if (!room.host) room.host = p.id;
  hsend(p.ws, { t: 'joined', code: room.code });
  roomInfo(room); maybeQuickStart(room);
}
function leave(p) {
  const room = p.room; if (!room) return;
  room.players.delete(p.id); p.room = null;
  bcast(room, { t: 'left', id: p.id });
  if (room.players.size === 0) { clearTimers(room); hRooms.delete(room.code); return; }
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

function hideoutConnection(ws) {
  const p = { id: nextId++, ws, name: 'Player', cos: {}, room: null, inMatch: false };
  hsend(ws, { t: 'welcome', id: p.id });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const room = p.room;
    switch (m.t) {
      case 'hello': p.name = String(m.name || 'Player').slice(0, 16); p.cos = m.cos || {}; break;
      case 'quick': {
        let r = [...hRooms.values()].find(r => r.public && r.state === 'lobby' && r.players.size < H_MAX_PLAYERS);
        if (!r) r = [...hRooms.values()].find(r => r.public && r.players.size < H_MAX_PLAYERS);
        join(p, r || makeRoom(true)); break;
      }
      case 'create': join(p, makeRoom(false)); break;
      case 'join': { const r = hRooms.get(String(m.code || '').toUpperCase()); if (!r) hsend(ws, { t: 'err', msg: 'No lobby with that code.' }); else join(p, r); break; }
      case 'leave': leave(p); hsend(ws, { t: 'leftRoom' }); break;
      case 'start': if (room && room.host === p.id && room.state === 'lobby') { if (room.players.size < 2) hsend(ws, { t: 'err', msg: 'You need at least 2 players.' }); else startVote(room); } break;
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
}

// Drop dead connections so rooms don't linger.
setInterval(() => {
  wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); });
}, 25000);

server.listen(PORT, '0.0.0.0', () => console.log(`NOCLIP relay listening on port ${PORT}`));
