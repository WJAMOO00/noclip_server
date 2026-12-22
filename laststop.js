// THE LAST STOP: game page at "/laststop/", sockets at "/laststop/ws", saved runs at "/laststop/api/run/<id>".
// Everything the game needs is packed in laststop.pack (same folder). Nothing here touches NOCLIP or HIDEOUT.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), os = require('os');
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', webp: 'image/webp', mp3: 'audio/mpeg', bin: 'application/octet-stream', json: 'application/json' };
const files = new Map();
try {
  const b = fs.readFileSync(path.join(__dirname, 'laststop.pack')), n = b.readUInt32LE(0), head = JSON.parse(b.subarray(4, 4 + n).toString());
  for (const [name, off, len, gz] of head) files.set(name, { body: b.subarray(4 + n + off, 4 + n + off + len), gz, type: TYPES[name.split('.').pop()] || 'application/octet-stream' });
  console.log(`THE LAST STOP: ${files.size} files ready at /laststop/`);
} catch (e) { console.log('laststop.pack not found: THE LAST STOP is not served'); }

/* ---------- saved runs (already encrypted by the player's password before they get here) ---------- */
const DIR = process.env.LASTSTOP_DATA || path.join(os.tmpdir(), 'laststop-runs'); try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) { }
const okId = id => /^[a-f0-9]{32}$/.test(id);
function api(req, res, id) {
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' }; // so the standalone laststop.html can reach its saves
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  const end = (c, o) => { res.writeHead(c, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o || {})); };
  if (!okId(id)) return end(400); const f = path.join(DIR, id + '.json');
  if (req.method === 'GET') return fs.readFile(f, (e, d) => { if (e) return end(404); res.writeHead(200, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(d); });
  if (req.method !== 'PUT') return end(405);
  let s = '', dead = false; req.on('data', c => { s += c; if (s.length > 400000) { dead = true; end(413); req.destroy(); } });
  req.on('end', () => { if (dead) return; let o; try { o = JSON.parse(s); } catch (e) { return end(400); } if (typeof o.d !== 'string' || typeof o.t !== 'number') return end(400); fs.writeFile(f + '.tmp', JSON.stringify({ d: o.d, t: o.t }), e => { if (e) return end(500); fs.rename(f + '.tmp', f, e2 => end(e2 ? 500 : 200, { ok: 1 })); }); });
}
exports.http = function (req, res) {
  let p; try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { return false; }
  if (p === '/laststop') { res.writeHead(302, { Location: '/laststop/' }); res.end(); return true; }
  if (!p.startsWith('/laststop/')) return false;
  if (p.startsWith('/laststop/api/run/')) { api(req, res, p.slice(18)); return true; }
  const f = files.get(p === '/laststop/' ? 'index.html' : p.slice(10)); if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return true; }
  const h = { 'Content-Type': f.type, 'Cache-Control': /html|javascript/.test(f.type) ? 'no-cache' : 'public, max-age=86400' }; let body = f.body;
  if (f.gz) { if (/gzip/.test(req.headers['accept-encoding'] || '')) h['Content-Encoding'] = 'gzip'; else body = zlib.gunzipSync(body); }
  res.writeHead(200, h); res.end(body); return true;
};

/* ---------- rooms: each player publishes a small object, everyone else in the room gets the changes ---------- */
let next = 1; const rooms = new Map(), lobby = new Set(), ads = new Map();
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }; const games = () => ({ t: 'games', l: [...ads.values()] }); const tell = () => { const g = games(); for (const w of lobby) send(w, g); };
function leave(ws) { const r = rooms.get(ws.lsRoom); if (r) { r.delete(ws.lsId); for (const p of r.values()) send(p.ws, { t: 'left', id: ws.lsId }); if (!r.size) rooms.delete(ws.lsRoom); } ws.lsRoom = null; }
exports.ws = function (ws) {
  ws.on('error', () => { });
  ws.lsId = 'p' + (next++) + Math.random().toString(36).slice(2, 6); send(ws, { t: 'id', id: ws.lsId });
  ws.on('message', raw => {
    if (raw.length > 40000) return; let m; try { m = JSON.parse(raw); } catch (e) { return; } if (!m || typeof m !== 'object') return;
    if (m.t === 'list') { lobby.add(ws); send(ws, games()); }
    else if (m.t === 'adv') { const g = m.g; if (g && typeof g.code === 'string') ads.set(ws, { code: g.code.slice(0, 4), host: String(g.host || '').slice(0, 16), n: g.n | 0, run: String(g.run || '').slice(0, 24), ch: String(g.ch || '').slice(0, 20) }); else ads.delete(ws); tell(); }
    else if (m.t === 'join') { const c = String(m.code || '').toUpperCase().slice(0, 8); leave(ws); let r = rooms.get(c); if (!r) rooms.set(c, r = new Map()); if (r.size >= 12) return; ws.lsRoom = c; r.set(ws.lsId, { ws, d: {} }); send(ws, { t: 'joined' }); for (const [id, p] of r) if (id !== ws.lsId) send(ws, { t: 'p', id, d: p.d }); }
    else if (m.t === 'p') { const r = rooms.get(ws.lsRoom), me = r && r.get(ws.lsId); if (!me || !m.d || typeof m.d !== 'object') return; Object.assign(me.d, m.d); const s = JSON.stringify({ t: 'p', id: ws.lsId, d: m.d }); for (const [id, p] of r) if (id !== ws.lsId && p.ws.readyState === 1 && (p.ws.bufferedAmount < 400000 || m.d.S || m.d.ev || m.d.a)) p.ws.send(s); }
    else if (m.t === 'leave') leave(ws);
  });
  ws.on('close', () => { leave(ws); lobby.delete(ws); if (ads.delete(ws)) tell(); });
};
