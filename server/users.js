// Accounts, sessions, invites and device-link codes.
// Saved as data/users.json and data/sessions.json (written atomically, like games).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomInt, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1 };
const SESSION_MS = 400 * 24 * 3600 * 1000; // the longest a browser keeps a cookie
const INVITE_MS = 14 * 24 * 3600 * 1000;
const LINK_MS = 10 * 60 * 1000;
const MAX_SESSIONS_PER_USER = 30;

export const STATUSES = {
  away: { emoji: '🚑', text: 'Called away' },
  busy: { emoji: '⏳', text: 'Busy, back soon' },
  night: { emoji: '😴', text: 'Done for the night' },
};
export const PREF_DEFAULTS = { back: 'damask-blue', big: false, sound: true, felt: 'green' };
const PREF_CHOICES = {
  back: ['damask-blue', 'damask-burgundy', 'mandala-green', 'mandala-blue', 'classic'],
  felt: ['green', 'blue', 'burgundy', 'charcoal'],
};

export const cleanName = (n) => String(n ?? '').replace(/[\p{C}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 20);
export const cleanUsername = (u) => String(u ?? '').trim().toLowerCase();
const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{1,23}$/;
const sha = (s) => createHash('sha256').update(s).digest('base64url');
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const code = (n) => Array.from({ length: n }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') console.error(`Could not read ${file}:`, e.message);
    return fallback;
  }
}
function writeAtomic(file, obj) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}

export class AuthError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// A real hash to compare against when the username doesn't exist, so a wrong username
// takes as long as a wrong password and doesn't reveal which accounts exist.
const DUMMY = { s: randomBytes(16).toString('base64'), h: randomBytes(64).toString('base64') };

export class Users {
  constructor(dir) {
    this.file = path.join(dir, 'users.json');
    this.sfile = path.join(dir, 'sessions.json');
    const d = readJson(this.file, {});
    this.users = new Map(Object.entries(d.users || {}));
    this.invites = d.invites || {}; // code -> { by, exp }
    this.sessions = new Map(Object.entries(readJson(this.sfile, {}))); // sha(token) -> { uid, created, seen, ua }
    this.links = new Map(); // device-link code -> { uid, exp } (memory only: they last minutes)
    this.dirty = false;
    this.sdirty = false;
    this.prune();
    setInterval(() => { this.prune(); this.flush(); }, 30_000).unref();
    console.log(`Loaded ${this.users.size} account(s)`);
  }

  get count() { return this.users.size; }
  get(uid) { return this.users.get(uid); }
  byUsername(username) {
    for (const u of this.users.values()) if (u.username === username) return u;
    return null;
  }
  all() { return [...this.users.values()]; }

  save() {
    writeAtomic(this.file, { users: Object.fromEntries(this.users), invites: this.invites });
    this.dirty = false;
  }
  flush() {
    if (this.dirty) this.save();
    if (this.sdirty) {
      writeAtomic(this.sfile, Object.fromEntries(this.sessions));
      this.sdirty = false;
    }
  }
  prune() {
    const now = Date.now();
    for (const [k, s] of this.sessions) if (now - s.seen > SESSION_MS || !this.users.has(s.uid)) { this.sessions.delete(k); this.sdirty = true; }
    for (const [k, i] of Object.entries(this.invites)) if (now > i.exp) { delete this.invites[k]; this.dirty = true; }
    for (const [k, l] of this.links) if (now > l.exp) this.links.delete(k);
  }

  // ---------- accounts ----------
  async create({ username, password, name }) {
    username = cleanUsername(username);
    name = cleanName(name) || username;
    if (!USERNAME_RE.test(username)) throw new AuthError('Usernames are 2–24 letters, numbers, dots, dashes or underscores');
    checkPassword(password);
    if (this.byUsername(username)) throw new AuthError('That username is taken', 409);
    const u = {
      id: randomBytes(9).toString('base64url'),
      username,
      name,
      pw: await hashPassword(password),
      created: Date.now(),
      seen: Date.now(),
      prefs: { ...PREF_DEFAULTS },
      status: null,
      push: [],
      hidden: [],
      stats: null,
    };
    this.users.set(u.id, u);
    this.save();
    return u;
  }

  async verify(username, password) {
    const u = this.byUsername(cleanUsername(username));
    const ok = await checkHash(String(password ?? ''), u?.pw || DUMMY);
    if (!u || !ok) throw new AuthError('Wrong username or password', 401);
    return u;
  }

  async setPassword(u, password) {
    checkPassword(password);
    u.pw = await hashPassword(password);
    this.save();
  }

  update(u, { name, prefs, status }) {
    if (name !== undefined) {
      const n = cleanName(name);
      if (!n) throw new AuthError('Please enter a name');
      u.name = n;
    }
    if (prefs && typeof prefs === 'object') {
      for (const [k, v] of Object.entries(prefs)) {
        if (!(k in PREF_DEFAULTS)) continue;
        if (typeof PREF_DEFAULTS[k] === 'boolean') u.prefs[k] = !!v;
        else if (PREF_CHOICES[k]?.includes(v)) u.prefs[k] = v;
      }
    }
    if (status !== undefined) {
      if (status === null || status === '') u.status = null;
      else if (STATUSES[status]) u.status = { key: status, since: Date.now() };
      else throw new AuthError('Unknown status');
    }
    this.save();
  }

  touch(u) {
    const now = Date.now();
    if (now - (u.seen || 0) > 30_000) { u.seen = now; this.dirty = true; }
  }

  // ---------- sessions ----------
  startSession(u, ua = '') {
    const token = randomBytes(32).toString('base64url');
    this.sessions.set(sha(token), { uid: u.id, created: Date.now(), seen: Date.now(), ua: String(ua).slice(0, 120) });
    // Keep only each account's most recent sessions.
    const mine = [...this.sessions].filter(([, s]) => s.uid === u.id).sort((a, b) => b[1].seen - a[1].seen);
    for (const [k] of mine.slice(MAX_SESSIONS_PER_USER)) this.sessions.delete(k);
    this.sdirty = true;
    this.flush();
    return token;
  }
  session(token) {
    if (typeof token !== 'string' || token.length < 20) return null;
    const s = this.sessions.get(sha(token));
    if (!s || Date.now() - s.seen > SESSION_MS) return null;
    const u = this.users.get(s.uid);
    if (!u) return null;
    if (Date.now() - s.seen > 3600_000) { s.seen = Date.now(); this.sdirty = true; }
    return { user: u, session: s };
  }
  endSession(token) {
    if (this.sessions.delete(sha(String(token)))) { this.sdirty = true; this.flush(); }
  }
  /** Signs out every other device of this account. */
  endOtherSessions(u, keepToken) {
    const keep = sha(String(keepToken));
    for (const [k, s] of this.sessions) if (s.uid === u.id && k !== keep) this.sessions.delete(k);
    this.sdirty = true;
    this.flush();
  }

  // ---------- invites (for making new accounts) ----------
  newInvite(u) {
    const c = code(8);
    this.invites[c] = { by: u.id, exp: Date.now() + INVITE_MS };
    this.save();
    return { code: c, expires: this.invites[c].exp };
  }
  invite(c) {
    const i = this.invites[String(c ?? '').toUpperCase()];
    return i && Date.now() < i.exp ? i : null;
  }
  useInvite(c) {
    delete this.invites[String(c).toUpperCase()];
    this.save();
  }

  // ---------- device link codes ----------
  newLink(u) {
    for (const [k, l] of this.links) if (l.uid === u.id) this.links.delete(k); // one at a time
    let c;
    do c = String(randomInt(1_000_000)).padStart(6, '0'); while (this.links.has(c));
    this.links.set(c, { uid: u.id, exp: Date.now() + LINK_MS });
    return { code: c, expires: Date.now() + LINK_MS };
  }
  redeemLink(c) {
    c = String(c ?? '').replace(/\D/g, '');
    const l = this.links.get(c);
    if (!l || Date.now() > l.exp) throw new AuthError("That code didn't work. Codes last 10 minutes.", 401);
    this.links.delete(c);
    const u = this.users.get(l.uid);
    if (!u) throw new AuthError("That code didn't work.", 401);
    return u;
  }
}

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 6) throw new AuthError('Passwords need at least 6 characters');
  if (pw.length > 200) throw new AuthError('That password is too long');
}
async function hashPassword(pw) {
  const s = randomBytes(16);
  const h = await scryptAsync(pw.normalize('NFKC'), s, 64, SCRYPT);
  return { s: s.toString('base64'), h: h.toString('base64') };
}
async function checkHash(pw, { s, h }) {
  const got = await scryptAsync(pw.normalize('NFKC'), Buffer.from(s, 'base64'), 64, SCRYPT);
  const want = Buffer.from(h, 'base64');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** What other people can see about an account. */
export function publicInfo(u) {
  return { id: u.id, name: u.name, status: u.status ? { ...STATUSES[u.status.key], key: u.status.key, since: u.status.since } : null, seen: u.seen };
}
