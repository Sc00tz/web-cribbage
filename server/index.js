import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { Store } from './store.js';
import { Users, AuthError, publicInfo, PREF_DEFAULTS, STATUSES } from './users.js';
import { Push, validSubscription } from './push.js';
import * as Game from './game.js';
import * as Bot from './bot.js';
import * as Stats from './stats.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 8080;
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const store = new Store(DATA); // checks the data folder is writable first
const users = new Users(DATA);
const push = new Push(DATA);
const MAX_GAMES = Number(process.env.MAX_GAMES) || 2000; // stops anyone filling the disk
// Behind a reverse proxy every request comes from the proxy's address. Set TRUST_PROXY=true
// there so rate limits use the real client address from X-Forwarded-For instead, and so
// cookies are marked Secure when the proxy says the visitor used https.
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY || '');
// Normally the first account is free and everyone after needs an invite. This opens sign-up.
const SIGNUP_OPEN = /^(1|true|yes)$/i.test(process.env.SIGNUP_OPEN || '');
const MAX_STREAMS_PER_GAME = 8;
const COOKIE = 'crib_sid';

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
  if (++b.n > max) throw new Game.GameError('Too many tries. Please wait a few minutes.', 429);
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
function isHttps(req) {
  if (req.socket.encrypted) return true;
  return TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}
function siteOrigin(req) {
  const host = (TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || 'localhost';
  return `${isHttps(req) ? 'https' : 'http'}://${String(host).split(',')[0].trim()}`;
}

function send(res, status, obj, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  // Only JSON bodies are accepted. Browsers can't send that cross-site without asking this
  // server first (a CORS preflight, which it never approves), so other sites can't use a
  // signed-in visitor's cookie to act for them.
  if (!String(req.headers['content-type'] || '').startsWith('application/json'))
    return Promise.reject(new Game.GameError('Expected JSON', 415));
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

// ---------- sessions (cookie) ----------
function cookieToken(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
function sessionCookie(req, token) {
  // HttpOnly: page scripts can't read it. SameSite=Lax: other sites can't send it with a POST.
  const attrs = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${token ? 400 * 86400 : 0}`];
  if (isHttps(req)) attrs.push('Secure');
  return attrs.join('; ');
}
function signIn(req, res, u, status = 200) {
  const token = users.startSession(u, req.headers['user-agent']);
  send(res, status, { user: me(u) }, { 'set-cookie': sessionCookie(req, token) });
}
const me = (u) => ({ id: u.id, username: u.username, name: u.name, prefs: { ...PREF_DEFAULTS, ...u.prefs }, status: publicInfo(u).status, push: u.push.length });

// ---------- live updates (Server-Sent Events) ----------
const subs = new Map(); // gameId -> Set<{ res, seat, uid }>
const online = new Map(); // uid -> open streams, any game

function connectedSeats(id) {
  const c = [false, false];
  for (const s of subs.get(id) || []) c[s.seat] = true;
  return c;
}
const watching = (id, seat) => connectedSeats(id)[seat];

/** What a seat can see about the person in it: their current name, status and when they were last around. */
function seatInfo(g, seat) {
  const p = g.players[seat];
  if (!p) return null;
  if (p.uid === 'cpu') return { name: p.name, cpu: g.cpu };
  const u = p.uid && users.get(p.uid);
  if (!u) return { name: p.name };
  const info = publicInfo(u);
  return { name: u.name, status: info.status, seen: online.get(u.id) ? Date.now() : u.seen, online: !!online.get(u.id) };
}
function viewFor(g, seat) {
  const v = Game.view(g, seat, connectedSeats(g.id));
  v.players = v.players.map((p, i) => p && { ...p, ...seatInfo(g, i) });
  return v;
}

function broadcast(g) {
  const set = subs.get(g.id);
  if (!set) return;
  const msgs = {};
  for (const s of set) {
    msgs[s.seat] ??= `data: ${JSON.stringify(viewFor(g, s.seat))}\n\n`;
    s.res.write(msgs[s.seat]);
  }
}
/** Someone's name, status or online state changed: refresh every game of theirs that's open. */
function broadcastUser(uid) {
  for (const g of store.games.values()) if (subs.has(g.id) && Game.seatOf(g, uid) >= 0) broadcast(g);
}

function stream(req, res, g, seat, u) {
  if ((subs.get(g.id)?.size || 0) >= MAX_STREAMS_PER_GAME) throw new Game.GameError('Too many open connections to this game', 429);
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  const sub = { res, seat, uid: u.id };
  if (!subs.has(g.id)) subs.set(g.id, new Set());
  subs.get(g.id).add(sub);
  const wasOnline = online.get(u.id);
  online.set(u.id, (wasOnline || 0) + 1);
  if (wasOnline) broadcast(g); // send this client its view and tell the opponent we're here
  else broadcastUser(u.id); // also show we're online in our other open games
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    const set = subs.get(g.id);
    set?.delete(sub);
    if (set && !set.size) subs.delete(g.id);
    const n = (online.get(u.id) || 1) - 1;
    if (n) online.set(u.id, n);
    else { online.delete(u.id); u.seen = Date.now(); users.dirty = true; }
    if (n) broadcast(g);
    else broadcastUser(u.id);
  });
}

// ---------- notifications ----------
const yourMoveCount = (uid) => [...store.games.values()].filter((g) => {
  const seat = Game.seatOf(g, uid);
  return !g.cpu && seat >= 0 && Game.isMyMove(g, seat);
}).length;

function notify(u, payload) {
  if (!u?.push?.length) return;
  payload.badge = yourMoveCount(u.id);
  for (const sub of [...u.push]) {
    push.send(sub, payload, { subject: u.pushSubject, topic: payload.tag }).then((r) => {
      if (r === 'gone') { u.push = u.push.filter((s) => s.endpoint !== sub.endpoint); users.save(); }
    });
  }
}

const snapshot = (g) => ({ move: [0, 1].map((s) => !!g.players[s] && Game.isMyMove(g, s)), phase: g.phase });

/**
 * After any change to a game: record stats, tell players who aren't looking (never the one who
 * made the change: they're holding their phone), and let the computer move.
 */
function changed(g, actor, before = { move: [false, false], phase: 'new' }) {
  if (Stats.record(users, g)) users.save();
  store.save(g);
  broadcast(g);
  if (!g.cpu) {
    for (const seat of [0, 1]) {
      const u = users.get(g.players[seat]?.uid);
      if (!u || u.id === actor || watching(g.id, seat)) continue;
      const opp = seatInfo(g, 1 - seat)?.name || 'Your opponent';
      const score = `${g.players[seat].score}–${g.players[1 - seat]?.score ?? 0}`;
      const base = { tag: `g${g.id}`, url: `/g/${g.id}` };
      if (g.phase === 'gameover' && before.phase !== 'gameover')
        notify(u, { ...base, title: g.winner === seat ? 'You won! 🏆' : `${opp} won`, body: `Final score ${score}` });
      else if (before.phase === 'waiting' || before.phase === 'new') {
        if (g.phase !== 'waiting') notify(u, { ...base, title: seat === 0 && before.phase === 'waiting' ? `${opp} joined your game` : `${opp} started a game with you`, body: 'Time to discard' });
      } else if (!before.move[seat] && Game.isMyMove(g, seat))
        notify(u, { ...base, title: `Your ${g.phase === 'discard' ? 'discard' : 'play'} vs ${opp}`, body: g.phase === 'discard' ? `New hand · ${score}` : `Count is ${g.peg.count} · ${score}` });
    }
  }
  scheduleBot(g);
}

// ---------- the computer ----------
const botTimers = new Map();
function scheduleBot(g) {
  if (!g.cpu || botTimers.has(g.id)) return;
  const seat = Game.seatOf(g, 'cpu');
  if (seat < 0 || !Game.isMyMove(g, seat)) return;
  const delay = g.phase === 'discard' ? 600 + randomInt(500) : 850 + randomInt(700);
  botTimers.set(g.id, setTimeout(() => {
    botTimers.delete(g.id);
    const cur = store.get(g.id);
    if (!cur || !Game.isMyMove(cur, seat)) return;
    const p = cur.players[seat];
    const before = snapshot(cur);
    try {
      if (cur.phase === 'discard') Game.applyAction(cur, seat, { type: 'discard', cards: Bot.chooseDiscard(p.hand, cur.dealer === seat, cur.cpu) });
      else Game.applyAction(cur, seat, { type: 'play', card: Bot.choosePlay(p.hand, cur.peg.count, cur.peg.seq.map((x) => x.card), cur.cpu) });
    } catch (e) {
      return console.error(`Computer move failed in ${cur.id}:`, e);
    }
    changed(cur, 'cpu', before);
  }, delay));
}

// ---------- API ----------
const lastReact = new Map(); // `${gameId}:${seat}` -> ms, light rate limit on reactions

function gameSummary(g, u) {
  const seat = Game.seatOf(g, u.id);
  const s = Game.summary(g, seat);
  const o = seatInfo(g, 1 - seat);
  return { ...s, opponent: o?.name ?? null, oppStatus: o?.status ?? null, oppOnline: !!o?.online, cpu: g.cpu || null, host: seat === 0 };
}
const isHidden = (u, g) => u.hidden?.some((h) => h.id === g.id && h.gameNo === g.gameNo);
const myGames = (u) => [...store.games.values()].filter((g) => Game.seatOf(g, u.id) >= 0 && !isHidden(u, g));

function signupAllowed(invite) {
  if (users.count === 0 || SIGNUP_OPEN) return { ok: true };
  const code = String(invite ?? '').trim().toUpperCase();
  if (users.invite(code)) return { ok: true, account: code };
  const g = /^[A-Z0-9]{6}$/.test(code) && store.get(code);
  if (g && !g.players[1] && !g.cpu) return { ok: true, game: code }; // an open game invite counts
  return { ok: false };
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'games', id, action]
  const ip = clientIp(req);
  limit(`api:${ip}`, 600, 60_000); // generous: two phones plus live-update reconnects
  const token = cookieToken(req);
  const u = token ? users.session(token)?.user : null;
  if (u) users.touch(u);
  const route = `${req.method} /${parts.slice(1).join('/')}`;

  // ----- signed out is fine -----
  if (route === 'GET /me') {
    if (!u) return send(res, 401, { error: 'Not signed in', setup: users.count === 0, signupOpen: SIGNUP_OPEN });
    return send(res, 200, { user: me(u), vapid: push.publicKey, statuses: STATUSES });
  }
  if (route === 'POST /auth/login') {
    const { username, password } = await readJson(req);
    limit(`login:${ip}`, 10, 900_000);
    limit(`login-user:${String(username).toLowerCase()}`, 20, 3600_000);
    return signIn(req, res, await users.verify(username, password));
  }
  if (route === 'POST /auth/signup') {
    limit(`signup:${ip}`, 10, 3600_000);
    const body = await readJson(req);
    const ok = signupAllowed(body.invite);
    if (!ok.ok) throw new AuthError('You need an invite to make an account. Ask someone who plays here to send you one.', 403);
    const nu = await users.create(body);
    if (ok.account) users.useInvite(ok.account);
    return signIn(req, res, nu, 201);
  }
  if (route === 'POST /auth/link/redeem') {
    limit(`link:${ip}`, 10, 600_000);
    const { code } = await readJson(req);
    return signIn(req, res, users.redeemLink(code));
  }
  if (req.method === 'GET' && parts[1] === 'invites' && parts[2]) {
    limit(`lookup:${ip}`, 60, 600_000);
    const i = users.invite(parts[2]);
    return send(res, 200, { valid: !!i, by: i ? users.get(i.by)?.name : null });
  }
  if (route === 'POST /auth/logout') {
    if (token) users.endSession(token);
    return send(res, 200, { ok: true }, { 'set-cookie': sessionCookie(req, '') });
  }
  // A game's public face, for invite links: who's hosting and whether there's a free seat.
  if (req.method === 'GET' && parts[1] === 'games' && parts[2] && !parts[3]) {
    const g = store.get(parts[2].toUpperCase());
    if (!u || !g || Game.seatOf(g, u.id) < 0) limit(`lookup:${ip}`, 60, 600_000); // guessing codes stays slow
    if (!g) throw new Game.GameError('Game not found', 404);
    return send(res, 200, { id: g.id, host: seatInfo(g, 0).name, open: !g.players[1] && !g.cpu, phase: g.phase, mine: !!u && Game.seatOf(g, u.id) >= 0 });
  }

  if (!u) throw new Game.GameError('Please sign in', 401);

  // ----- account -----
  if (route === 'POST /me') {
    const body = await readJson(req);
    const wasStatus = JSON.stringify(u.status);
    const wasName = u.name;
    users.update(u, body);
    if (u.name !== wasName || JSON.stringify(u.status) !== wasStatus) broadcastUser(u.id);
    return send(res, 200, { user: me(u) });
  }
  if (route === 'POST /auth/password') {
    const { current, password } = await readJson(req);
    limit(`login:${ip}`, 10, 900_000);
    try { await users.verify(u.username, current); } catch { throw new AuthError('Your current password is wrong', 401); }
    await users.setPassword(u, password);
    users.endOtherSessions(u, token);
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /auth/signout-others') {
    users.endOtherSessions(u, token);
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /auth/link') return send(res, 200, users.newLink(u));
  if (route === 'POST /invites') {
    limit(`invite:${u.id}`, 20, 3600_000);
    return send(res, 200, users.newInvite(u));
  }
  if (route === 'GET /players') return send(res, 200, { players: users.all().filter((x) => x.id !== u.id).map(publicInfo) });
  if (route === 'GET /stats') {
    const s = u.stats || Stats.emptyStats();
    const names = {};
    for (const k of Object.keys(s.vs)) names[k] = k.startsWith('cpu:') ? `Computer (${Bot.LEVELS[k.slice(4)] || k.slice(4)})` : users.get(k)?.name || 'Someone';
    return send(res, 200, { stats: s, names });
  }
  if (route === 'POST /push/subscribe') {
    const { subscription } = await readJson(req);
    const sub = validSubscription(subscription);
    if (!sub) throw new Game.GameError("This browser's notification service isn't supported");
    u.push = [...u.push.filter((s) => s.endpoint !== sub.endpoint), { ...sub, added: Date.now() }].slice(-10);
    if (isHttps(req)) u.pushSubject = siteOrigin(req); // VAPID asks for a way to reach the sender
    users.save();
    return send(res, 200, { ok: true, count: u.push.length });
  }
  if (route === 'POST /push/unsubscribe') {
    const { endpoint } = await readJson(req);
    u.push = u.push.filter((s) => s.endpoint !== endpoint);
    users.save();
    return send(res, 200, { ok: true, count: u.push.length });
  }
  if (route === 'POST /push/test') {
    limit(`pushtest:${u.id}`, 5, 600_000);
    notify(u, { title: 'Notifications are on 🎉', body: "You'll get one when it's your move.", tag: 'test', url: '/' });
    return send(res, 200, { ok: true });
  }

  // ----- games -----
  if (route === 'GET /games') {
    const list = myGames(u).map((g) => gameSummary(g, u));
    return send(res, 200, { games: list, badge: list.filter((s) => s.yourMove && !s.cpu).length });
  }
  if (route === 'POST /games') {
    limit(`create:${u.id}`, 40, 3_600_000);
    if (store.games.size >= MAX_GAMES) throw new Game.GameError('This server has reached its game limit', 503);
    const { opponent, cpu } = await readJson(req);
    const id = newId();
    if (cpu) {
      if (!Object.hasOwn(Bot.LEVELS, cpu)) throw new Game.GameError('Unknown difficulty');
      const g = Game.createGame(id, u.name, u.id, { cpu });
      Game.joinGame(g, 'Computer', 'cpu', { direct: true });
      changed(g, u.id);
      return send(res, 201, { id });
    }
    const g = Game.createGame(id, u.name, u.id);
    if (opponent) {
      const o = users.get(String(opponent));
      if (!o || o.id === u.id) throw new Game.GameError('Unknown player');
      Game.joinGame(g, o.name, o.id, { direct: true });
    }
    changed(g, u.id);
    return send(res, 201, { id });
  }
  if (route === 'POST /claim') {
    // Games from before accounts: the browser that holds a seat's token adds it to this account.
    const { games } = await readJson(req);
    const claimed = [];
    for (const { id, token: t } of Array.isArray(games) ? games.slice(0, 100) : []) {
      const g = store.get(String(id).toUpperCase());
      const seat = Game.seatFor(g, t);
      if (seat < 0 || g.players[seat].uid || Game.seatOf(g, u.id) >= 0) continue;
      g.players[seat].uid = u.id;
      g.players[seat].token = null;
      claimed.push(g.id);
      changed(g, u.id, snapshot(g));
    }
    return send(res, 200, { claimed });
  }

  if (parts[1] !== 'games' || !parts[2]) throw new Game.GameError('Not found', 404);
  const g = store.get(parts[2].toUpperCase());
  if (!g) throw new Game.GameError('Game not found', 404);
  const action = parts[3];
  const seat = Game.seatOf(g, u.id);

  if (req.method === 'POST' && action === 'join') {
    if (seat >= 0) return send(res, 200, { id: g.id });
    if (g.cpu) throw new Game.GameError('This is a game against the computer', 409);
    const before = snapshot(g);
    Game.joinGame(g, u.name, u.id);
    changed(g, u.id, before);
    return send(res, 200, { id: g.id });
  }
  if (seat < 0) throw new Game.GameError('Not a player in this game', 403);
  if (req.method === 'GET' && action === 'state') return send(res, 200, viewFor(g, seat));
  if (req.method === 'GET' && action === 'stream') return stream(req, res, g, seat, u);
  if (req.method === 'GET' && action === 'history') return send(res, 200, { hands: Game.history(g) });
  if (req.method === 'POST' && action === 'remove') {
    // Unjoined and computer games are deleted. Finished games are hidden from this account's list.
    if (g.cpu || g.phase === 'waiting') {
      if (g.phase === 'waiting' && seat !== 0) throw new Game.GameError('Only the host can cancel this game', 403);
      clearTimeout(botTimers.get(g.id));
      botTimers.delete(g.id);
      store.delete(g.id);
    } else if (g.phase === 'gameover') {
      u.hidden = [...(u.hidden || []).filter((h) => h.id !== g.id && store.has(h.id)), { id: g.id, gameNo: g.gameNo }];
      users.save();
    } else throw new Game.GameError('Finish the game first', 409);
    return send(res, 200, { ok: true });
  }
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
    const before = snapshot(g);
    Game.applyAction(g, seat, body);
    if (u.status && body.type !== 'rematch') { u.status = null; users.save(); broadcastUser(u.id); } // playing means you're back
    changed(g, u.id, before);
    return send(res, 200, viewFor(g, seat));
  }
  throw new Game.GameError('Not found', 404);
}

// ---------- admin (server/admin.js, run inside the container) ----------
// Only answers from inside the container itself, and only with the key from the data folder.
const ADMIN_KEY_FILE = path.join(DATA, 'admin.key');
if (!fs.existsSync(ADMIN_KEY_FILE)) fs.writeFileSync(ADMIN_KEY_FILE, randomBytes(24).toString('base64url'), { mode: 0o600 });
const ADMIN_KEY = Buffer.from(fs.readFileSync(ADMIN_KEY_FILE, 'utf8').trim());

async function admin(req, res) {
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const key = Buffer.from(String(req.headers['x-admin-key'] || ''));
  if (!loopback || req.headers['x-forwarded-for'] || key.length !== ADMIN_KEY.length || !timingSafeEqual(key, ADMIN_KEY))
    throw new Game.GameError('Not found', 404);
  const { cmd, username } = await readJson(req);
  if (cmd === 'list') return send(res, 200, { users: users.all().map((u) => ({ username: u.username, name: u.name, seen: u.seen })) });
  if (cmd === 'invite') {
    const first = users.all()[0];
    if (!first) throw new Game.GameError('There are no accounts yet: the first person to open the app can sign up.');
    return send(res, 200, users.newInvite(first));
  }
  if (cmd === 'reset-password') {
    const u = users.byUsername(String(username).toLowerCase());
    if (!u) throw new Game.GameError(`No account called ${username}`, 404);
    const password = randomBytes(6).toString('base64url');
    await users.setPassword(u, password);
    users.endOtherSessions(u, null);
    return send(res, 200, { username: u.username, password });
  }
  throw new Game.GameError('Unknown command');
}

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, version: VERSION });
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/admin' && req.method === 'POST') return await admin(req, res);
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname === '/' ? '/index.html' : url.pathname);
    send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    const known = e instanceof Game.GameError || e instanceof AuthError;
    if (!known) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: known ? e.message : 'Server error' });
  }
});

// Pick up any computer games that were waiting on the computer when the server stopped.
for (const g of store.games.values()) scheduleBot(g);

server.listen(PORT, () => console.log(`Cribbage listening on :${PORT} (assets ${VERSION})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { users.flush(); process.exit(0); });
