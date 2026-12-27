// FRIENDS? online.   Page: /friends/    Sockets: /friends/ws    Saved runs: /friends/api/run/<id>    Reviews: /friends/api/review(s)
// HOW TO USE IT: put friends.js and friends.pack next to server.js, and make this the very first line of server.js:
//     require('./friends.js');
// That is all. It only answers addresses that start with /friends. Everything else goes to your server.js as before.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), os = require('os'), crypto = require('crypto');
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', woff2: 'font/woff2', json: 'application/json' };
const files = new Map();
try {
  const b = fs.readFileSync(path.join(__dirname, 'friends.pack')), n = b.readUInt32LE(0), head = JSON.parse(b.subarray(4, 4 + n).toString());
  for (const [name, off, len, gz, tag] of head) files.set(name, { body: b.subarray(4 + n + off, 4 + n + off + len), gz, tag: '"' + tag + '"', type: TYPES[name.split('.').pop()] || 'application/octet-stream' });
  console.log(`FRIENDS?: ${files.size} files ready at /friends/`);
} catch (e) { console.log('friends.pack not found: FRIENDS? is not served'); }

/* ---------- saved runs and reviews (both are already encrypted in the player's browser before they get here) ---------- */
const DIR = process.env.FRIENDS_DATA || path.join(os.tmpdir(), 'friends-runs'), RDIR = path.join(DIR, 'reviews'); try { fs.mkdirSync(RDIR, { recursive: true }); } catch (e) { }
const okId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id), MAXR = 5000, revs = new Map();
try { for (const f of fs.readdirSync(RDIR)) if (okId(f.slice(0, -5)) && revs.size < MAXR) try { revs.set(f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(RDIR, f)))); } catch (e) { } } catch (e) { }
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '86400' }; // so the downloaded friends.html can reach its saves
const JS = { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const write = (f, o, cb) => fs.writeFile(f + '.tmp', JSON.stringify(o), e => { if (e) return cb(e); fs.rename(f + '.tmp', f, cb); });
function api(req, res, p) {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  const end = (c, o) => { res.writeHead(c, JS); res.end(JSON.stringify(o || {})); };
  const body = (max, fn) => { let s = '', dead = false; req.on('data', c => { if (dead) return; s += c; if (s.length > max) { dead = true; end(413); req.destroy(); } }); req.on('end', () => { if (dead) return; let o; try { o = JSON.parse(s); } catch (e) { return end(400); } if (!o || typeof o.d !== 'string' || typeof o.t !== 'number') return end(400); fn(o); }); };
  if (p.startsWith('run/')) {
    const id = p.slice(4); if (!okId(id)) return end(400); const f = path.join(DIR, id + '.json');
    if (req.method === 'GET') return fs.readFile(f, (e, d) => { if (e) return end(404); res.writeHead(200, JS); res.end(d); });
    if (req.method !== 'PUT') return end(405); return body(400000, o => write(f, { d: o.d, t: o.t }, e => end(e ? 500 : 200, { ok: 1 })));
  }
  if (p === 'reviews' && req.method === 'GET') return end(200, { l: [...revs].map(([id, r]) => ({ id, d: r.d, t: r.t })) });
  // a player's review is filed under a secret only that player's browser has (k). The owner's computer may put back a lost one by its id, but cannot change one that is here
  if (p === 'review' && req.method === 'PUT') return body(8000, o => {
    const mine = typeof o.k === 'string' && /^[a-f0-9]{48}$/.test(o.k), id = mine ? crypto.createHash('sha256').update(o.k).digest('hex').slice(0, 32) : o.id; if (!okId(id) || !/^[A-Za-z0-9+/=.]{60,6000}$/.test(o.d)) return end(400);
    if (!mine && revs.has(id)) return end(200, { ok: 1 }); if (!revs.has(id) && revs.size >= MAXR) return end(507); const r = { d: o.d, t: o.t }; revs.set(id, r); write(path.join(RDIR, id + '.json'), r, () => end(200, { ok: 1 }));
  });
  end(p === 'reviews' || p === 'review' ? 405 : 404);
}

exports.http = function (req, res) {
  let p; try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { return false; }
  if (p === '/friends') { res.writeHead(302, { Location: '/friends/' }); res.end(); return true; }
  if (!p.startsWith('/friends/')) return false;
  if (p.startsWith('/friends/api/')) { api(req, res, p.slice(13)); return true; }
  const f = files.get(p === '/friends/' ? 'index.html' : p.slice(9));
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end(files.size ? 'Not found' : 'friends.pack is missing from the server folder.'); return true; }
  // the browser keeps a copy and asks each time whether it is still the newest one
  const h = { 'Content-Type': f.type, 'Cache-Control': 'no-cache', ETag: f.tag, Vary: 'Accept-Encoding' };
  if (String(req.headers['if-none-match'] || '').includes(f.tag)) { res.writeHead(304, h); res.end(); return true; }
  let body = f.body; if (f.gz) { if (/gzip/.test(req.headers['accept-encoding'] || '')) h['Content-Encoding'] = 'gzip'; else body = zlib.gunzipSync(body); }
  h['Content-Length'] = body.length; res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body); return true;
};

/* ---------- rooms: each player publishes a small object, everyone else in the room gets the changes ----------
   Players bring their own id and a secret for it. When a line drops, the place in the room is kept for a minute, and the same player gets it back with a new line */
let next = 1; const rooms = new Map(), lobby = new Set(), ads = new Map(), seats = new Map(), HOLD = 60000; // seats: id -> { key, ws, room, t }
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }; const games = () => ({ t: 'games', l: [...ads.values()] }); const tell = () => { const g = games(); for (const w of lobby) send(w, g); };
const others = (r, id, o) => { const s = JSON.stringify(o); for (const [k, p] of r) if (k !== id && p.ws && p.ws.readyState === 1) p.ws.send(s); };
function out(id) { const s = seats.get(id); if (!s || !s.room) return; const r = rooms.get(s.room); if (r && r.delete(id)) { others(r, id, { t: 'left', id }); if (!r.size) rooms.delete(s.room); } s.room = null; }
setInterval(() => { const now = Date.now(); for (const [id, s] of seats) if (!s.ws && now - s.t > HOLD) { out(id); seats.delete(id); } }, 10000).unref();
exports.ws = function (ws) {
  let id = null; const seat = () => { const s = id && seats.get(id); return s && s.ws === ws ? s : null; };
  const sit = (i, key) => { const o = seats.get(i); if (o && o.key !== key) return false; if (o && o.ws && o.ws !== ws) { const w = o.ws; o.ws = null; lobby.delete(w); if (ads.delete(w)) tell(); try { w.terminate(); } catch (e) { } } id = i; seats.set(i, Object.assign(o || { key, room: null }, { ws, t: 0 })); return true; };
  const old = 'p' + (next++) + 'x' + crypto.randomBytes(3).toString('hex'); ws.on('error', () => { }); send(ws, { t: 'id', id: old }); // a file from before players had ids of their own takes this one
  ws.on('message', raw => {
    if (raw.length > 60000) return; let m; try { m = JSON.parse(raw); } catch (e) { return; } if (!m || typeof m !== 'object') return;
    if (m.t === 'ping') return send(ws, { t: 'pong' });
    if (m.t === 'hi') { if (id) return; if (typeof m.id !== 'string' || !/^p[a-z0-9]{4,16}$/.test(m.id) || typeof m.key !== 'string' || m.key.length > 64 || !sit(m.id, m.key)) ws.close(); return; }
    if (!id) sit(old, crypto.randomBytes(12).toString('hex')); const s = seat(); if (!s) return;
    if (m.t === 'list') { lobby.add(ws); send(ws, games()); }
    else if (m.t === 'adv') { const g = m.g; if (g && typeof g.code === 'string') ads.set(ws, { code: g.code.slice(0, 4), host: String(g.host || '').slice(0, 16), n: g.n | 0, run: String(g.run || '').slice(0, 24), ch: String(g.ch || '').slice(0, 24) }); else if (!ads.delete(ws)) return; tell(); }
    else if (m.t === 'join') { const c = String(m.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); if (!c) return; if (s.room && s.room !== c) out(id); let r = rooms.get(c); if (!r) rooms.set(c, r = new Map()); const me = r.get(id); if (!me && r.size >= 12) return; if (me) me.ws = ws; else r.set(id, { ws, d: {} }); s.room = c; send(ws, { t: 'joined' }); for (const [k, p] of r) if (k !== id && p.d.n) { send(ws, { t: 'p', id: k, d: p.d, f: 1 }); if (!p.ws) send(ws, { t: 'lost', id: k }); } if (me) others(r, id, { t: 'p', id, d: me.d, f: 1 }); }
    else if (m.t === 'p') { const r = rooms.get(s.room), me = r && r.get(id); if (!me || !m.d || typeof m.d !== 'object') return; for (const k in m.d) if (m.d[k] === null) delete me.d[k]; else me.d[k] = m.d[k]; const q = JSON.stringify({ t: 'p', id, d: m.d }); for (const [k, p] of r) if (k !== id && p.ws && p.ws.readyState === 1 && (p.ws.bufferedAmount < 400000 || m.d.S || m.d.ev || m.d.a)) p.ws.send(q); }
    else if (m.t === 'leave') out(id);
  });
  ws.on('close', () => { lobby.delete(ws); if (ads.delete(ws)) tell(); const s = seat(); if (!s) return; s.ws = null; s.t = Date.now(); if (!s.room) { seats.delete(id); return; } const r = rooms.get(s.room), me = r && r.get(id); if (me) { me.ws = null; others(r, id, { t: 'lost', id }); } });
};

/* ---------- it hangs itself into the server that is already there: anything under /friends is answered here, before anybody else sees it ---------- */
const http = require('http'); const mine = u => /^\/friends(\/|\?|$)/.test(String(u || ''));
let wss = null; const sockets = () => { if (wss) return wss; const W = require('ws'), S = W.WebSocketServer || W.Server; return wss = new S({ noServer: true, maxPayload: 65536 }); };
const emit0 = http.Server.prototype.emit;
http.Server.prototype.emit = function (ev, req, a, b) {
  if (ev === 'request' && req && mine(req.url)) { try { if (exports.http(req, a)) return true; } catch (e) { console.log('friends: ' + e.message); if (!a.headersSent) { a.writeHead(500); } a.end(); return true; } }
  if (ev === 'upgrade' && req && mine(req.url)) { try { if (/^\/friends\/ws(\?|$)/.test(req.url)) sockets().handleUpgrade(req, a, b, ws => exports.ws(ws)); else a.destroy(); } catch (e) { console.log('friends: ' + e.message); a.destroy(); } return true; }
  return emit0.apply(this, arguments);
};
/* started on its own ("node friends.js"): a small server with nothing but this game */
if (require.main === module) http.createServer((req, res) => { res.writeHead(302, { Location: '/friends/' }); res.end(); }).listen(process.env.PORT || 10000, () => console.log('FRIENDS? is running'));
