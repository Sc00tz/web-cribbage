import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomInt, createHash } from 'node:crypto';
import { Store } from './store.js';
import * as Game from './game.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 8080;
const store = new Store(process.env.DATA_DIR || path.join(ROOT, 'data'));
const MAX_GAMES = Number(process.env.MAX_GAMES) || 2000; // stops anyone filling the disk
// Behind a reverse proxy every request comes from the proxy's address. Set TRUST_PROXY=true
// there so rate limits use the real client address from X-Forwarded-For instead.
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY || '');
const MAX_STREAMS_PER_GAME = 8;

// ---------- static assets (held in memory) ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const assets = new Map();
(function load(dir, prefix) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) load(full, `${prefix}${ent.name}/`);
    else assets.set(`/${prefix}${ent.name}`, fs.readFileSync(full));
  }
})(PUBLIC, '');
const hash = createHash('sha1');
for (const [k, b] of [...assets].sort()) hash.update(k).update(b);
const VERSION = hash.digest('hex').slice(0, 10);
for (const k of ['/index.html', '/sw.js', '/styles.css', '/app.js']) assets.set(k, Buffer.from(assets.get(k).toString().replaceAll('__VERSION__', VERSION)));
const etags = new Map([...assets].map(([k, b]) => [k, `"${createHash('sha1').update(b).digest('hex').slice(0, 16)}"`]));

function serveStatic(req, res, p) {
  if (!assets.has(p)) p = '/index.html'; // SPA routes like /g/ABC123
  const ext = path.extname(p);
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    etag: etags.get(p),
    'cache-control': ext === '.html' || p === '/sw.js' || ext === '.webmanifest' ? 'no-cache' : 'public, max-age=86400',
  };
  if (req.headers['if-none-match'] === headers.etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : assets.get(p));
}

// ---------- helpers ----------
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newId() {
  let id;
  do id = Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
  while (store.has(id));
  return id;
}
const newToken = () => randomBytes(24).toString('base64url');
const cleanName = (n) => String(n ?? '').replace(/[\p{C}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 20);

// Defence in depth for the browser: only our own scripts run, nothing can frame the app, and
// game links (which contain the game code) aren't leaked to other sites via Referer.
const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", // inline style="" attributes drive card animations
    "img-src 'self' data:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

// ---------- rate limiting (fixed window, in memory) ----------
const buckets = new Map(); // key -> { n, reset }
function limit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) buckets.set(key, (b = { n: 0, reset: now + windowMs }));
  if (++b.n > max) throw new Game.GameError('Too many requests. Please wait a moment.', 429);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
}, 60_000).unref();
function clientIp(req) {
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function send(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 16384) { reject(new Game.GameError('Request too large', 413)); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      let body;
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; }
      catch { return reject(new Game.GameError('Invalid JSON')); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(new Game.GameError('Expected a JSON object'));
      resolve(body);
    });
    req.on('error', reject);
  });
}

// ---------- live updates (Server-Sent Events) ----------
const subs = new Map(); // gameId -> Set<{ res, seat }>

function connectedSeats(id) {
  const c = [false, false];
  for (const s of subs.get(id) || []) c[s.seat] = true;
  return c;
}
const viewFor = (g, seat) => Game.view(g, seat, connectedSeats(g.id));

function broadcast(g) {
  const set = subs.get(g.id);
  if (!set) return;
  const msgs = {};
  for (const s of set) {
    msgs[s.seat] ??= `data: ${JSON.stringify(viewFor(g, s.seat))}\n\n`;
    s.res.write(msgs[s.seat]);
  }
}

function stream(req, res, g, seat) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  if ((subs.get(g.id)?.size || 0) >= MAX_STREAMS_PER_GAME) throw new Game.GameError('Too many open connections to this game', 429);
  const sub = { res, seat };
  if (!subs.has(g.id)) subs.set(g.id, new Set());
  subs.get(g.id).add(sub);
  broadcast(g); // send this client its view and tell the opponent we're here
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    const set = subs.get(g.id);
    set?.delete(sub);
    if (set && !set.size) subs.delete(g.id);
    broadcast(g);
  });
}

// ---------- API ----------
const lastReact = new Map(); // `${gameId}:${seat}` -> ms, light rate limit on reactions

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'games', id, action]
  const token = req.headers['x-token'] || url.searchParams.get('token');
  const ip = clientIp(req);
  limit(`api:${ip}`, 600, 60_000); // generous: two phones plus live-update reconnects

  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'games') {
    limit(`create:${ip}`, 30, 3_600_000);
    if (store.games.size >= MAX_GAMES) throw new Game.GameError('This server has reached its game limit', 503);
    const { name } = await readJson(req);
    if (!cleanName(name)) throw new Game.GameError('Please enter your name');
    const id = newId();
    const t = newToken();
    store.save(Game.createGame(id, cleanName(name), t));
    return send(res, 201, { id, token: t, seat: 0 });
  }

  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'summary') {
    const { games } = await readJson(req);
    const out = (Array.isArray(games) ? games.slice(0, 100) : []).map(({ id, token: t }) => {
      const g = store.get(String(id).toUpperCase());
      const seat = g ? Game.seatFor(g, t) : -1;
      return seat < 0 ? { id, missing: true } : Game.summary(g, seat);
    });
    return send(res, 200, { games: out });
  }

  if (parts[1] !== 'games' || !parts[2]) throw new Game.GameError('Not found', 404);
  // Looking up codes without a token is how someone would guess game codes: keep it slow.
  if (Game.seatFor(store.get(parts[2].toUpperCase()), token) < 0) limit(`lookup:${ip}`, 60, 600_000);
  const g = store.get(parts[2].toUpperCase());
  if (!g) throw new Game.GameError('Game not found', 404);
  const action = parts[3];
  const seat = Game.seatFor(g, token);

  if (req.method === 'GET' && !action) {
    return send(res, 200, { id: g.id, host: g.players[0].name, open: !g.players[1], phase: g.phase });
  }
  if (req.method === 'POST' && action === 'join') {
    const { name } = await readJson(req);
    if (!cleanName(name)) throw new Game.GameError('Please enter your name');
    const t = newToken();
    Game.joinGame(g, cleanName(name), t);
    store.save(g);
    broadcast(g);
    return send(res, 200, { id: g.id, token: t, seat: 1 });
  }
  if (seat < 0) throw new Game.GameError('Not a player in this game', 403);
  if (req.method === 'GET' && action === 'state') return send(res, 200, viewFor(g, seat));
  if (req.method === 'GET' && action === 'stream') return stream(req, res, g, seat);
  if (req.method === 'GET' && action === 'history') return send(res, 200, { hands: Game.history(g) });
  if (req.method === 'POST' && action === 'react') {
    const { emoji } = await readJson(req);
    const key = `${g.id}:${seat}`;
    if (Date.now() - (lastReact.get(key) || 0) < 600) throw new Game.GameError('Slow down!', 429);
    lastReact.set(key, Date.now());
    Game.react(g, seat, emoji);
    store.save(g);
    broadcast(g);
    return send(res, 200, { ok: true });
  }
  if (req.method === 'POST' && action === 'action') {
    const body = await readJson(req);
    Game.applyAction(g, seat, body);
    store.save(g);
    broadcast(g);
    return send(res, 200, viewFor(g, seat));
  }
  throw new Game.GameError('Not found', 404);
}

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, version: VERSION });
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname === '/' ? '/index.html' : url.pathname);
    send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    if (!(e instanceof Game.GameError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof Game.GameError ? e.message : 'Server error' });
  }
});

server.listen(PORT, () => console.log(`Cribbage listening on :${PORT} (assets ${VERSION})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0)); // saves are synchronous; nothing to flush
