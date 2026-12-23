// THE HUNT: game page at "/hunt/", sockets at "/hunt/ws".
// Everything the game needs is packed in hunt.pack (same folder). Nothing here touches NOCLIP, HIDEOUT or THE LAST STOP.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', webp: 'image/webp', woff2: 'font/woff2', json: 'application/json' };
const files = new Map();
try {
  const b = fs.readFileSync(path.join(__dirname, 'hunt.pack')), n = b.readUInt32LE(0), head = JSON.parse(b.subarray(4, 4 + n).toString());
  for (const [name, off, len, gz, tag] of head) files.set(name, { body: b.subarray(4 + n + off, 4 + n + off + len), gz, tag: '"' + tag + '"', type: TYPES[name.split('.').pop()] || 'application/octet-stream' });
  console.log(`THE HUNT: ${files.size} files ready at /hunt/`);
} catch (e) { console.log('hunt.pack not found: THE HUNT is not served'); }

exports.http = function (req, res) {
  let p; try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { return false; }
  if (p === '/hunt') { res.writeHead(302, { Location: '/hunt/' }); res.end(); return true; }
  if (!p.startsWith('/hunt/')) return false;
  const f = files.get(p === '/hunt/' ? 'index.html' : p.slice(6));
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end(files.size ? 'Not found' : 'hunt.pack is missing from the server folder.'); return true; }
  // the browser keeps a copy and asks each time whether it is still the newest one
  const h = { 'Content-Type': f.type, 'Cache-Control': 'no-cache', ETag: f.tag, Vary: 'Accept-Encoding' };
  if (String(req.headers['if-none-match'] || '').includes(f.tag)) { res.writeHead(304, h); res.end(); return true; }
  let body = f.body; if (f.gz) { if (/gzip/.test(req.headers['accept-encoding'] || '')) h['Content-Encoding'] = 'gzip'; else body = zlib.gunzipSync(body); }
  h['Content-Length'] = body.length; res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body); return true;
};

/* ---------- rooms: each player publishes a small object, everyone else in the room gets the changes ---------- */
let next = 1; const rooms = new Map(), lobby = new Set(), ads = new Map();
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }; const games = () => ({ t: 'games', l: [...ads.values()] }); const tell = () => { const g = games(); for (const w of lobby) send(w, g); };
function leave(ws) { const r = rooms.get(ws.hRoom); if (r) { r.delete(ws.hId); for (const p of r.values()) send(p.ws, { t: 'left', id: ws.hId }); if (!r.size) rooms.delete(ws.hRoom); } ws.hRoom = null; }
exports.ws = function (ws) {
  ws.on('error', () => { });
  ws.hId = 'p' + (next++) + Math.random().toString(36).slice(2, 6); send(ws, { t: 'id', id: ws.hId });
  ws.on('message', raw => {
    if (raw.length > 40000) return; let m; try { m = JSON.parse(raw); } catch (e) { return; } if (!m || typeof m !== 'object') return;
    if (m.t === 'list') { lobby.add(ws); send(ws, games()); }
    else if (m.t === 'adv') { const g = m.g; if (g && typeof g.code === 'string') ads.set(ws, { code: g.code.slice(0, 4), host: String(g.host || '').slice(0, 16), n: g.n | 0, run: String(g.run || '').slice(0, 24), ch: String(g.ch || '').slice(0, 20) }); else if (!ads.delete(ws)) return; tell(); }
    else if (m.t === 'join') { const c = String(m.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); leave(ws); if (!c) return; let r = rooms.get(c); if (!r) rooms.set(c, r = new Map()); if (r.size >= 12) return; ws.hRoom = c; r.set(ws.hId, { ws, d: {} }); send(ws, { t: 'joined' }); for (const [id, p] of r) if (id !== ws.hId) send(ws, { t: 'p', id, d: p.d }); }
    else if (m.t === 'p') { const r = rooms.get(ws.hRoom), me = r && r.get(ws.hId); if (!me || !m.d || typeof m.d !== 'object') return; Object.assign(me.d, m.d); const s = JSON.stringify({ t: 'p', id: ws.hId, d: m.d }); for (const [id, p] of r) if (id !== ws.hId && p.ws.readyState === 1 && (p.ws.bufferedAmount < 400000 || m.d.S || m.d.ev || m.d.a)) p.ws.send(s); }
    else if (m.t === 'leave') leave(ws);
  });
  ws.on('close', () => { leave(ws); lobby.delete(ws); if (ads.delete(ws)) tell(); });
};
