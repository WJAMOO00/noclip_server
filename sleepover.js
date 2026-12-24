// THE SLEEPOVER: game page at "/sleepover/", sockets at "/sleepover/ws", saved runs at "/sleepover/api/run/<id>".
// Everything the game needs is packed in sleepover.pack (same folder). Nothing here touches the other games.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), os = require('os');
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', woff2: 'font/woff2', json: 'application/json' };
const files = new Map();
try {
  const b = fs.readFileSync(path.join(__dirname, 'sleepover.pack')), n = b.readUInt32LE(0), head = JSON.parse(b.subarray(4, 4 + n).toString());
  for (const [name, off, len, gz, tag] of head) files.set(name, { body: b.subarray(4 + n + off, 4 + n + off + len), gz, tag: '"' + tag + '"', type: TYPES[name.split('.').pop()] || 'application/octet-stream' });
  console.log(`THE SLEEPOVER: ${files.size} files ready at /sleepover/`);
} catch (e) { console.log('sleepover.pack not found: THE SLEEPOVER is not served'); }

/* ---------- saved runs (already encrypted by the player's password before they get here) ---------- */
const DIR = process.env.SLEEPOVER_DATA || path.join(os.tmpdir(), 'sleepover-runs'); try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) { }
const okId = id => /^[a-f0-9]{32}$/.test(id);
function api(req, res, id) {
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' }; // so the downloaded sleepover.html can reach its saves
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  const end = (c, o) => { res.writeHead(c, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o || {})); };
  if (!okId(id)) return end(400); const f = path.join(DIR, id + '.json');
  if (req.method === 'GET') return fs.readFile(f, (e, d) => { if (e) return end(404); res.writeHead(200, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(d); });
  if (req.method !== 'PUT') return end(405);
  let s = '', dead = false; req.on('data', c => { if (dead) return; s += c; if (s.length > 400000) { dead = true; end(413); req.destroy(); } });
  req.on('end', () => { if (dead) return; let o; try { o = JSON.parse(s); } catch (e) { return end(400); } if (!o || typeof o.d !== 'string' || typeof o.t !== 'number') return end(400); fs.writeFile(f + '.tmp', JSON.stringify({ d: o.d, t: o.t }), e => { if (e) return end(500); fs.rename(f + '.tmp', f, e2 => end(e2 ? 500 : 200, { ok: 1 })); }); });
}

exports.http = function (req, res) {
  let p; try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { return false; }
  if (p === '/sleepover') { res.writeHead(302, { Location: '/sleepover/' }); res.end(); return true; }
  if (!p.startsWith('/sleepover/')) return false;
  if (p.startsWith('/sleepover/api/run/')) { api(req, res, p.slice(19)); return true; }
  const f = files.get(p === '/sleepover/' ? 'index.html' : p.slice(11));
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end(files.size ? 'Not found' : 'sleepover.pack is missing from the server folder.'); return true; }
  // the browser keeps a copy and asks each time whether it is still the newest one
  const h = { 'Content-Type': f.type, 'Cache-Control': 'no-cache', ETag: f.tag, Vary: 'Accept-Encoding' };
  if (String(req.headers['if-none-match'] || '').includes(f.tag)) { res.writeHead(304, h); res.end(); return true; }
  let body = f.body; if (f.gz) { if (/gzip/.test(req.headers['accept-encoding'] || '')) h['Content-Encoding'] = 'gzip'; else body = zlib.gunzipSync(body); }
  h['Content-Length'] = body.length; res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body); return true;
};

/* ---------- rooms: each player publishes a small object, everyone else in the room gets the changes ---------- */
let next = 1; const rooms = new Map(), lobby = new Set(), ads = new Map();
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }; const games = () => ({ t: 'games', l: [...ads.values()] }); const tell = () => { const g = games(); for (const w of lobby) send(w, g); };
function leave(ws) { const r = rooms.get(ws.sRoom); if (r) { r.delete(ws.sId); for (const p of r.values()) send(p.ws, { t: 'left', id: ws.sId }); if (!r.size) rooms.delete(ws.sRoom); } ws.sRoom = null; }
exports.ws = function (ws) {
  ws.on('error', () => { });
  ws.sId = 'p' + (next++) + Math.random().toString(36).slice(2, 6); send(ws, { t: 'id', id: ws.sId });
  ws.on('message', raw => {
    if (raw.length > 60000) return; let m; try { m = JSON.parse(raw); } catch (e) { return; } if (!m || typeof m !== 'object') return;
    if (m.t === 'list') { lobby.add(ws); send(ws, games()); }
    else if (m.t === 'adv') { const g = m.g; if (g && typeof g.code === 'string') ads.set(ws, { code: g.code.slice(0, 4), host: String(g.host || '').slice(0, 16), n: g.n | 0, run: String(g.run || '').slice(0, 24), ch: String(g.ch || '').slice(0, 24) }); else if (!ads.delete(ws)) return; tell(); }
    else if (m.t === 'join') { const c = String(m.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); leave(ws); if (!c) return; let r = rooms.get(c); if (!r) rooms.set(c, r = new Map()); if (r.size >= 12) return; ws.sRoom = c; r.set(ws.sId, { ws, d: {} }); send(ws, { t: 'joined' }); for (const [id, p] of r) if (id !== ws.sId) send(ws, { t: 'p', id, d: p.d }); }
    else if (m.t === 'p') { const r = rooms.get(ws.sRoom), me = r && r.get(ws.sId); if (!me || !m.d || typeof m.d !== 'object') return; Object.assign(me.d, m.d); const s = JSON.stringify({ t: 'p', id: ws.sId, d: m.d }); for (const [id, p] of r) if (id !== ws.sId && p.ws.readyState === 1 && (p.ws.bufferedAmount < 400000 || m.d.S || m.d.ev || m.d.a)) p.ws.send(s); }
    else if (m.t === 'leave') leave(ws);
  });
  ws.on('close', () => { leave(ws); lobby.delete(ws); if (ads.delete(ws)) tell(); });
};
