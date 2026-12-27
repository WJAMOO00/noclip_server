// FRIENDS?: page at /friends/, see friends.js. It has to stay the first thing that runs. If its files are missing, the other games carry on.
try { require('./friends.js'); } catch (e) { console.log('FRIENDS? is off: ' + e.message); }
// NOCLIP co-op relay server + HIDEOUT multiplayer server (one Render service, two games).
// NOCLIP: unchanged, at "/" (game page = index.html, sockets with ?room=&role=).
// HIDEOUT: game page at "/hideout" (hideout.html), sockets at "/hideout".
// THE LAST STOP: game page at "/laststop/", see laststop.js.
// THE HUNT: game page at "/hunt/", see hunt.js.
// THE SLEEPOVER: game page at "/sleepover/", see sleepover.js.
// FOR SALE: game page at "/forsale/", see forsale.js.
// --- NOCLIP ---
// The host's game runs the world; this server just passes messages between the
// host and up to 3 other players in the same room.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
// THE LAST STOP: page at /laststop/. If its files are missing or broken, NOCLIP and HIDEOUT carry on without it.
let laststop = { http: () => false, ws: ws => ws.close() };
try { laststop = require('./laststop.js'); } catch (e) { console.log('THE LAST STOP is off: ' + e.message); }
// THE HUNT: page at /hunt/. Same rule: if its files are missing, the other games carry on.
let hunt = { http: () => false, ws: ws => ws.close() };
try { hunt = require('./hunt.js'); } catch (e) { console.log('THE HUNT is off: ' + e.message); }
// THE SLEEPOVER: page at /sleepover/. Same rule again.
let sleepover = { http: () => false, ws: ws => ws.close() };
try { sleepover = require('./sleepover.js'); } catch (e) { console.log('THE SLEEPOVER is off: ' + e.message); }
// FOR SALE: page at /forsale/. Same rule again.
let forsale = { http: () => false, ws: ws => ws.close() };
try { forsale = require('./forsale.js'); } catch (e) { console.log('FOR SALE is off: ' + e.message); }

const PORT = process.env.PORT || 10000;
const MAX_GUESTS = 3;
const rooms = new Map(); // code -> { host, guests: Map(id -> socket), next }

// The game page (index.html in this same folder), served at the site's main address.
let page = null;
try { page = fs.readFileSync(path.join(__dirname, 'index.html')); } catch (e) { console.log('No index.html found: serving status text only'); }

let hidePage = null;
try { hidePage = fs.readFileSync(path.join(__dirname, 'hideout.html')); } catch (e) { console.log('No hideout.html found: HIDEOUT page not served'); }

const server = http.createServer((req, res) => {
  try { if (laststop.http(req, res)) return; } catch (e) { console.log('laststop: ' + e.message); if (res.headersSent) return res.end(); }
  try { if (hunt.http(req, res)) return; } catch (e) { console.log('hunt: ' + e.message); if (res.headersSent) return res.end(); }
  try { if (sleepover.http(req, res)) return; } catch (e) { console.log('sleepover: ' + e.message); if (res.headersSent) return res.end(); }
  try { if (forsale.http(req, res)) return; } catch (e) { console.log('forsale: ' + e.message); if (res.headersSent) return res.end(); }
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
  if (url.pathname === '/laststop/ws') return laststop.ws(ws);
  if (url.pathname === '/hunt/ws') return hunt.ws(ws);
  if (url.pathname === '/sleepover/ws') return sleepover.ws(ws);
  if (url.pathname === '/forsale/ws') return forsale.ws(ws);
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
// Rooms, quick play, private codes, game modes, map vote, match timer, play again, map events.
const H_MAX_PLAYERS = 10;
const HIDE_TIME = 20, MATCH_TIME = 240, VOTE_TIME = 12, AGAIN_TIME = 30, QUICK_WAIT = 15;
const MAPS = ['warehouse', 'jungle', 'arcade'];
const MODES = ['classic', 'shift', 'duo'];
const EVENTS = { warehouse: ['lights', 'machines'], jungle: ['sprinklers', 'dusk', 'wind'], arcade: ['lights', 'machines'] };

let hNextId = 1;
const hRooms = new Map();

function code() { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; let c; do { c = ''; for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)]; } while (hRooms.has(c)); return c; }
function hsend(ws, m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
function bcast(room, m, except) { const s = JSON.stringify(m); for (const p of room.players.values()) if (p.ws !== except && p.ws.readyState === 1) p.ws.send(s); }
function roster(room) { return [...room.players.values()].map(p => ({ id: p.id, name: p.name, cos: p.cos, inMatch: p.inMatch })); }
function roomInfo(room) { bcast(room, { t: 'room', code: room.code, public: room.public, host: room.host, mode: room.mode, len: room.len, players: roster(room), state: room.state, countdown: room.countdownAt ? Math.max(0, Math.ceil((room.countdownAt - Date.now()) / 1000)) : null }); }
function clearTimers(room) { for (const t of room.timers) clearTimeout(t); room.timers = []; }
function later(room, sec, fn) { room.timers.push(setTimeout(fn, sec * 1000)); }
function tally(room) { const t = { warehouse: 0, jungle: 0, arcade: 0 }; for (const v of room.votes.values()) t[v]++; return t; }
function mtally(room) { const t = { classic: 0, shift: 0, duo: 0 }; for (const v of room.mvotes.values()) t[v]++; return t; }
function voteMsg(room) { return Object.assign({ t: 'votes', modes: mtally(room) }, tally(room)); }

function makeRoom(isPublic) { const r = { code: code(), public: isPublic, mode: 'classic', len: MATCH_TIME, players: new Map(), host: null, state: 'lobby', timers: [], votes: new Map(), mvotes: new Map(), alive: new Set(), seekers: [], map: null, countdownAt: null, again: new Set(), away: new Set() }; hRooms.set(r.code, r); return r; }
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
  room.players.delete(p.id); p.room = null; room.again.delete(p.id); room.away.delete(p.id);
  bcast(room, { t: 'left', id: p.id });
  if (room.players.size === 0) { clearTimers(room); hRooms.delete(room.code); return; }
  if (room.host === p.id) room.host = room.players.keys().next().value;
  if (room.state === 'hide' || room.state === 'seek') {
    room.alive.delete(p.id);
    room.seekers = room.seekers.filter(id => id !== p.id);
    if (room.seekers.length === 0) endMatch(room, 'hiders');
    else if (room.alive.size === 0) endMatch(room, 'seeker');
  }
  if (room.state === 'end') checkAgain(room);
  if (room.state === 'lobby' && room.players.size < 2) room.countdownAt = null;
  roomInfo(room);
}
function maybeQuickStart(room) {
  if (!room.public || room.state !== 'lobby' || room.players.size < 2 || room.countdownAt) return;
  room.countdownAt = Date.now() + QUICK_WAIT * 1000; roomInfo(room);
  later(room, QUICK_WAIT, () => { room.countdownAt = null; if (room.state === 'lobby' && room.players.size >= 2) startVote(room); else roomInfo(room); });
}
function startVote(room) {
  clearTimers(room); room.state = 'vote'; room.votes = new Map(); room.mvotes = new Map(); room.countdownAt = null; room.again.clear(); room.away.clear();
  bcast(room, { t: 'vote', dur: VOTE_TIME, mode: room.mode }); roomInfo(room);
  later(room, VOTE_TIME, () => startMatch(room));
}
function startMatch(room) {
  const players = [...room.players.values()];
  if (players.length < 2) { room.state = 'lobby'; return roomInfo(room); }
  const t = tally(room), best = Math.max(t.warehouse, t.jungle, t.arcade);
  const top = MAPS.filter(m => t[m] === best); room.map = top[Math.floor(Math.random() * top.length)];
  const mt = mtally(room), mbest = Math.max(mt.classic, mt.shift, mt.duo);
  const mtop = MODES.filter(m => mt[m] === mbest), mode0 = mbest === 0 ? room.mode : (mtop.includes(room.mode) ? room.mode : mtop[Math.floor(Math.random() * mtop.length)]);
  let mode = mode0; if (mode === 'duo' && players.length < 3) mode = 'classic';
  const shuffled = players.slice().sort(() => Math.random() - 0.5);
  const seekers = shuffled.slice(0, mode === 'duo' ? 2 : 1);
  room.seekers = seekers.map(p => p.id); room.alive = new Set(players.filter(p => !seekers.includes(p)).map(p => p.id));
  for (const p of players) p.inMatch = true;
  room.state = 'hide'; room.playMode = mode;
  const len = room.len || MATCH_TIME;
  bcast(room, { t: 'start', map: room.map, mode, seekers: room.seekers, seeker: room.seekers[0], len, hide: HIDE_TIME, roster: roster(room), votes: t });
  later(room, HIDE_TIME, () => {
    room.state = 'seek'; bcast(room, { t: 'phase', phase: 'seek', left: len });
    later(room, len, () => endMatch(room, 'hiders'));
    scheduleEvent(room, Math.min(55, len * 0.35) + Math.random() * 20, len);
  });
}
function scheduleEvent(room, inSec, left) {
  if (left - inSec < 25) return;
  later(room, inSec, () => {
    if (room.state !== 'seek') return;
    const list = EVENTS[room.map], ev = list[Math.floor(Math.random() * list.length)], dur = ev === 'dusk' ? 20 : 15;
    bcast(room, { t: 'event', ev, dur });
    scheduleEvent(room, dur + 55 + Math.random() * 30, left - inSec);
  });
}
function endMatch(room, winner) {
  if (room.state !== 'hide' && room.state !== 'seek') return;
  clearTimers(room); room.state = 'end'; room.again.clear(); room.away.clear();
  bcast(room, { t: 'end', winner, alive: [...room.alive] });
  later(room, AGAIN_TIME, () => toLobby(room));
}
function toLobby(room) { clearTimers(room); room.state = 'lobby'; for (const p of room.players.values()) p.inMatch = false; roomInfo(room); maybeQuickStart(room); }
// play again: once everyone still on the results screen says yes, go straight to the map vote
function checkAgain(room) {
  if (room.state !== 'end') return;
  const need = [...room.players.keys()].filter(id => !room.away.has(id));
  bcast(room, { t: 'again', ready: room.again.size, need: need.length });
  if (need.length && need.every(id => room.again.has(id)) && room.players.size >= 2) startVote(room);
  else if (!need.length) toLobby(room);
}

function hideoutConnection(ws) {
  const p = { id: hNextId++, ws, name: 'Player', cos: {}, room: null, inMatch: false };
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
      case 'len': if (room && room.host === p.id && !room.public && room.state === 'lobby') { const v = Math.round(Number(m.len) / 30) * 30; if (v >= 60 && v <= 600) { room.len = v; roomInfo(room); } } break;
      case 'mode': if (room && room.host === p.id && !room.public && MODES.includes(m.mode) && room.state === 'lobby') { room.mode = m.mode; roomInfo(room); } break;
      case 'start': if (room && room.host === p.id && room.state === 'lobby') { if (room.players.size < 2) hsend(ws, { t: 'err', msg: 'You need at least 2 players.' }); else startVote(room); } break;
      case 'vote': if (room && room.state === 'vote') { if (MAPS.includes(m.map)) room.votes.set(p.id, m.map); if (MODES.includes(m.mode)) room.mvotes.set(p.id, m.mode); bcast(room, voteMsg(room)); } break;
      case 'again': if (room && room.state === 'end') { room.again.add(p.id); room.away.delete(p.id); checkAgain(room); } break;
      case 'tolobby': if (room && room.state === 'end') { room.away.add(p.id); room.again.delete(p.id); checkAgain(room); } break;
      case 'st': if (room && p.inMatch) { m.id = p.id; bcast(room, m, ws); } break;
      case 'fx': if (room && p.inMatch) { m.id = p.id; bcast(room, m, ws); } break;
      case 'elim':
        if (room && room.state === 'seek' && room.seekers.includes(p.id) && room.alive.has(m.id)) {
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
