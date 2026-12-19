// NOCLIP co-op relay server.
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

const server = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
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

// Drop dead connections so rooms don't linger.
setInterval(() => {
  wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); });
}, 25000);

server.listen(PORT, '0.0.0.0', () => console.log(`NOCLIP relay listening on port ${PORT}`));
