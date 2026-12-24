// Cribbage PWA client. Vanilla JS, no build step.
import { scoreHand } from '/scoring.js?v=__VERSION__';

const VERSION = '__VERSION__';
const app = document.getElementById('app');
const overlay = document.getElementById('overlay');
const $ = (s, el = document) => el.querySelector(s);

// ---------- cards ----------
const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RL = [null, 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const rank = (c) => parseInt(c, 10);
const suit = (c) => c[c.length - 1];
const val = (c) => Math.min(rank(c), 10);
const label = (c) => RL[rank(c)] + SUIT[suit(c)];
const isRed = (c) => suit(c) === 'H' || suit(c) === 'D';
const sortCards = (cs) => [...cs].sort((a, b) => rank(a) - rank(b) || 'SHDC'.indexOf(suit(a)) - 'SHDC'.indexOf(suit(b)));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function cardHTML(c, cls = '', attrs = '') {
  const r = RL[rank(c)];
  const s = SUIT[suit(c)];
  const face = rank(c) > 10;
  return `<div class="card ${isRed(c) ? 'red' : 'black'} ${cls}" data-c="${c}" ${attrs}>
    <div class="idx">${r}<span>${s}</span></div>
    <div class="pip${face ? ' face' : ''}">${face ? `<b>${r}</b><i>${s}</i>` : s}</div>
    <div class="idx br">${r}<span>${s}</span></div></div>`;
}
const backHTML = (cls = '', attrs = '') => `<div class="card back ${cls}" ${attrs}></div>`;

// ---------- storage ----------
// The account lives on the server (a cookie). The browser only keeps a copy of your look
// settings, so the right felt and cards show before the server answers.
const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  /** Seats saved by this browser before accounts existed, waiting to be claimed. */
  legacyGames() {
    try { return JSON.parse(localStorage.getItem('crib.games')) || {}; } catch { return {}; }
  },
  dropLegacy(ids) {
    const g = this.legacyGames();
    for (const id of ids) delete g[id];
    if (Object.keys(g).length) localStorage.setItem('crib.games', JSON.stringify(g));
    else localStorage.removeItem('crib.games');
  },
  shown(id) { return Number(localStorage.getItem(`crib.shown.${id}`)) || 0; },
  setShown(id, n) { localStorage.setItem(`crib.shown.${id}`, n); },
};

// ---------- API ----------
async function req(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && ME && !url.startsWith('/api/auth/')) { ME = null; route(); } // signed out elsewhere
    throw Object.assign(new Error(j.error || `Error ${r.status}`), { status: r.status, body: j });
  }
  return j;
}

// ---------- session ----------
let ME = null; // { user, vapid, statuses }
const PREFS0 = { back: 'damask-blue', big: false, sound: true, felt: 'green' };
const prefs = () => ({ ...PREFS0, ...LS.get('crib.prefs', {}), ...(ME?.user.prefs || {}) });

function applyPrefs() {
  const p = prefs();
  LS.set('crib.prefs', p);
  applyBack(p.back);
  document.documentElement.dataset.big = p.big ? '1' : '';
  document.documentElement.dataset.felt = p.felt;
}
async function savePrefs(patch) {
  ME.user.prefs = { ...ME.user.prefs, ...patch };
  applyPrefs();
  try { ({ user: ME.user } = await req('POST', '/api/me', { prefs: patch })); } catch (e) { toastError(e.message); }
}

async function loadMe() {
  try {
    ME = await req('GET', '/api/me');
    applyPrefs();
    return { ok: true };
  } catch (e) {
    ME = null;
    authInfo = { setup: !!e.body?.setup, signupOpen: !!e.body?.signupOpen, offline: !e.status };
    return { ok: false, ...authInfo };
  }
}

/** Games this browser joined before accounts existed: add them to the account. */
async function claimLegacy() {
  const saved = LS.legacyGames();
  const ids = Object.keys(saved);
  if (!ids.length) return;
  try {
    const { claimed } = await req('POST', '/api/claim', { games: ids.map((id) => ({ id, token: saved[id].token })) });
    LS.dropLegacy(ids); // claimed, or not ours to claim (already taken by an account)
    if (claimed.length) toast(`<span>Added ${claimed.length} saved game${claimed.length > 1 ? 's' : ''} to your account</span>`);
  } catch {}
}

const ago = (t) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const since = (t) => ago(t).replace(' ago', '').replace('just now', 'now');
const LEVELS = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };

// ---------- routing ----------
function nav(path, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  route();
}
let authInfo = {};
function route() {
  const g = location.pathname.match(/^\/g\/([A-Za-z0-9]{6})\/?$/);
  const inv = location.pathname.match(/^\/i\/([A-Za-z0-9]{8})\/?$/);
  if (!ME) return renderAuth({ game: g?.[1].toUpperCase(), invite: inv?.[1].toUpperCase() });
  if (g) return openGame(g[1].toUpperCase());
  if (inv) { history.replaceState(null, '', '/'); toast("<span>You're already signed in</span>"); }
  renderHome();
}
addEventListener('popstate', route);

// ---------- sounds (made on the fly, no audio files) ----------
const sfx = (() => {
  let ctx;
  const on = () => prefs().sound && ctx && ctx.state === 'running';
  function tone(freq, dur, { type = 'sine', gain = 0.12, when = 0, to } = {}) {
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  function snap(gain = 0.5) {
    const len = Math.floor(ctx.sampleRate * 0.06);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    const src = ctx.createBufferSource();
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
    g.gain.value = gain;
    src.buffer = buf;
    src.connect(f).connect(g).connect(ctx.destination);
    src.start();
  }
  // Browsers only allow sound after the first tap.
  const unlock = () => {
    try {
      ctx ??= new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
    } catch {}
  };
  addEventListener('pointerdown', unlock, { passive: true });
  return {
    card: () => on() && snap(),
    peg: () => on() && (tone(1500, 0.05, { type: 'triangle', gain: 0.08 }), tone(1100, 0.07, { type: 'triangle', gain: 0.06, when: 0.06 })),
    turn: () => on() && (tone(660, 0.14, { gain: 0.07 }), tone(990, 0.22, { gain: 0.07, when: 0.12 })),
    win: () => on() && [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.28, { gain: 0.08, when: i * 0.13, type: 'triangle' })),
    lose: () => on() && tone(392, 0.5, { gain: 0.07, to: 262 }),
  };
})();

// ---------- push notifications ----------
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function keyBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
async function currentSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function enablePush() {
  if (Notification.permission === 'denied') throw new Error('Notifications are blocked for this site. Allow them in your browser or phone settings, then try again.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications were not allowed');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made for a different server key won't work: replace it.
  if (sub && sub.options?.applicationServerKey) {
    const k = new Uint8Array(sub.options.applicationServerKey);
    const want = keyBytes(ME.vapid);
    if (k.length !== want.length || k.some((b, i) => b !== want[i])) { await sub.unsubscribe(); sub = null; }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(ME.vapid) });
  await req('POST', '/api/push/subscribe', { subscription: sub.toJSON() });
}
async function disablePush() {
  const sub = await currentSub();
  if (sub) {
    await req('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  }
}
/** Keeps the server's copy of this device's subscription fresh (browsers rotate them). */
async function refreshPush() {
  try {
    if (pushSupported() && Notification.permission === 'granted' && (await currentSub())) await enablePush();
  } catch {}
}
function setBadge(n) {
  try { if (n) navigator.setAppBadge?.(n); else navigator.clearAppBadge?.(); } catch {}
}

// ---------- sign in / create account ----------
async function renderAuth({ game, invite } = {}) {
  closeGame();
  const info = authInfo;
  if (info.offline) {
    app.innerHTML = `<div class="home"><div class="brand"><div class="logo">${miniBoardSVG()}</div><h1>Cribbage</h1></div><section class="panel center"><p>Can't reach the server right now.</p><button class="btn primary wide" id="retry">Try again</button></section></div>`;
    $('#retry').onclick = async () => { if ((await loadMe()).ok) await claimLegacy(); route(); };
    return;
  }
  let host = null;
  let inviter = null;
  if (game) {
    try {
      const g = await req('GET', `/api/games/${game}`);
      if (g.open) host = g.host;
    } catch {}
  }
  if (invite) {
    try { const r = await req('GET', `/api/invites/${invite}`); inviter = r.valid ? r.by : false; } catch { inviter = false; }
  }
  const canSignup = info.setup || info.signupOpen || host || inviter;
  const lead = info.setup
    ? "Welcome! Make the first account. After that, you'll invite whoever you play with."
    : host ? `<strong>${esc(host)}</strong> invited you to a game. Sign in, or make an account to join.`
    : inviter ? `<strong>${esc(inviter)}</strong> invited you to play cribbage. Make an account to get started.`
    : inviter === false ? 'That invite has expired or was already used. Ask for a new one, or sign in.'
    : game ? 'Sign in to open this game.'
    : 'Sign in to play.';
  app.innerHTML = `
  <div class="home auth">
    <div class="brand"><div class="logo">${miniBoardSVG()}</div><h1>Cribbage</h1></div>
    <p class="lead center">${lead}</p>
    <section class="panel">
      <nav class="tabs seg" id="authTabs">
        ${info.setup ? '' : '<button data-mode="login">Sign in</button>'}
        ${canSignup || !info.setup ? '<button data-mode="signup">New account</button>' : ''}
        ${info.setup ? '' : '<button data-mode="code">Use a code</button>'}
      </nav>
      <form id="authForm" autocomplete="on"></form>
    </section>
  </div>`;
  const form = $('#authForm');
  const mode0 = info.setup || ((host || inviter) && !LS.get('crib.hadAccount', false)) ? 'signup' : 'login';
  const show = (mode) => {
    for (const b of app.querySelectorAll('#authTabs [data-mode]')) b.classList.toggle('on', b.dataset.mode === mode);
    form.dataset.mode = mode;
    if (mode === 'login') form.innerHTML = `
      <label class="field"><span>Username</span><input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn primary wide">Sign in</button>`;
    if (mode === 'signup') form.innerHTML = `
      ${canSignup ? '' : '<p class="muted small">You need an invite to make an account here. Ask someone who plays for a link, or enter their invite code.</p><label class="field"><span>Invite code</span><input name="invite" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="8"></label>'}
      <label class="field"><span>Your name (what your opponent sees)</span><input name="name" maxlength="20" autocomplete="nickname" value="${esc(localStorage.getItem('crib.name') || '')}" required></label>
      <label class="field"><span>Username (for signing in)</span><input name="username" maxlength="24" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label class="field"><span>Password (6+ characters)</span><input name="password" type="password" minlength="6" autocomplete="new-password" required></label>
      <button class="btn primary wide">Create account</button>`;
    if (mode === 'code') form.innerHTML = `
      <p class="muted small">Already signed in on another phone or computer? There, open <b>☰ → Settings → Sign in another device</b> and enter the 6-digit code here.</p>
      <label class="field"><span>Code</span><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" class="code-in" required></label>
      <button class="btn primary wide">Sign in</button>`;
    form.querySelector('input')?.focus({ preventScroll: true });
  };
  $('#authTabs').onclick = (e) => { const b = e.target.closest('[data-mode]'); if (b) { e.preventDefault(); show(b.dataset.mode); } };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      let r;
      if (form.dataset.mode === 'login') r = await req('POST', '/api/auth/login', data);
      if (form.dataset.mode === 'signup') r = await req('POST', '/api/auth/signup', { ...data, invite: data.invite || invite || game });
      if (form.dataset.mode === 'code') r = await req('POST', '/api/auth/link/redeem', data);
      LS.set('crib.hadAccount', true);
      await loadMe();
      await claimLegacy();
      refreshPush();
      if (invite) history.replaceState(null, '', '/');
      route();
    } catch (err) {
      toastError(err.message);
      btn.disabled = false;
    }
  };
  show(mode0);
}

// ---------- home ----------
let homeToken = 0;
let homeTimer = null;
async function renderHome() {
  closeGame();
  const tok = ++homeToken;
  document.title = 'Cribbage';
  const u = ME.user;
  app.innerHTML = `
  <div class="home">
    <header class="hbar">
      <button class="who" id="statusBtn">
        <span class="avatar me-av">${esc((u.name[0] || '?').toUpperCase())}</span>
        <span class="who-t"><b>${esc(u.name)}</b><small>${u.status ? `${u.status.emoji} ${esc(u.status.text)}` : 'Available'}</small></span>
      </button>
      <button class="icon" id="menuBtn" aria-label="Stats, rules and settings">☰</button>
    </header>
    <div class="home-cols">
      <div class="col">
        <section class="games" id="games"><h2>Your games</h2><div class="glist"><div class="gitem skeleton"></div></div></section>
      </div>
      <div class="col">
        <div class="brand"><div class="logo">${miniBoardSVG()}</div><h1>Cribbage</h1><p class="tag">Fifteen two, fifteen four, and a pair is six.</p></div>
        <section class="panel newgame">
          <h2>New game</h2>
          <div id="players" class="players-list"></div>
          <div class="cpu-row">
            <span>🤖 Play the computer</span>
            <div class="seg-btns">${Object.entries(LEVELS).map(([k, l]) => `<button class="btn sm" data-cpu="${k}">${l}</button>`).join('')}</div>
          </div>
          <button class="btn wide" id="inviteGame">🔗 Invite someone with a link</button>
        </section>
        <div class="home-links">
          <button class="btn" data-menu="stats">📊 Stats</button>
          <button class="btn" data-menu="scoring">📖 Scoring</button>
          <button class="btn" data-menu="settings">⚙︎ Settings</button>
        </div>
      </div>
    </div>
  </div>`;
  $('#menuBtn').onclick = () => openMenu('stats');
  for (const b of app.querySelectorAll('[data-menu]')) b.onclick = () => openMenu(b.dataset.menu);
  $('#statusBtn').onclick = (e) => statusPicker(e.currentTarget);
  const create = async (body, btn) => {
    if (btn) btn.disabled = true;
    try {
      const r = await req('POST', '/api/games', body);
      nav(`/g/${r.id}`);
    } catch (err) { toastError(err.message); if (btn) btn.disabled = false; }
  };
  $('#inviteGame').onclick = (e) => create({}, e.currentTarget);
  for (const b of app.querySelectorAll('[data-cpu]')) b.onclick = () => create({ cpu: b.dataset.cpu }, b);

  req('GET', '/api/players').then(({ players }) => {
    if (tok !== homeToken) return;
    $('#players').innerHTML = players.map((p) => `<button class="btn primary wide" data-opp="${esc(p.id)}">Play ${esc(p.name)}</button>`).join('');
    $('#players').onclick = (e) => { const b = e.target.closest('[data-opp]'); if (b) create({ opponent: b.dataset.opp }, b); };
  }).catch(() => {});

  const list = $('#games');
  const load = async () => {
    try {
      const { games, badge } = await req('GET', '/api/games');
      if (tok !== homeToken) return;
      setBadge(badge);
      games.sort((a, b) => (b.yourMove - a.yourMove) || ((a.phase === 'gameover') - (b.phase === 'gameover')) || ((b.updated || 0) - (a.updated || 0)));
      list.innerHTML = `<h2>Your games</h2><div class="glist">${games.length ? games.map(gameItemHTML).join('') : '<p class="muted empty-note">No games yet. Start one →</p>'}</div>`;
    } catch {
      if (tok === homeToken) list.innerHTML = '<h2>Your games</h2><p class="muted">Couldn\'t reach the server.</p>';
    }
  };
  list.onclick = async (e) => {
    const rm = e.target.closest('[data-remove]');
    if (rm) {
      e.stopPropagation();
      const msg = { waiting: 'Cancel this invite?', cpu: 'Delete this game against the computer?', gameover: 'Remove this finished game from your list?' }[rm.dataset.kind];
      if (!confirm(msg)) return;
      try { await req('POST', `/api/games/${rm.dataset.remove}/remove`, {}); load(); } catch (err) { toastError(err.message); }
      return;
    }
    const it = e.target.closest('[data-open]');
    if (it) nav(`/g/${it.dataset.open}`);
  };
  await load();
  clearInterval(homeTimer);
  homeTimer = setInterval(() => { if (tok === homeToken && document.visibilityState === 'visible') load(); else if (tok !== homeToken) clearInterval(homeTimer); }, 20000);
}

function gameItemHTML(s) {
  let status;
  if (s.phase === 'waiting') status = '<span class="badge">Waiting for someone to join</span>';
  else if (s.phase === 'gameover') status = `<span class="badge ${s.won ? 'good' : ''}">${s.won ? 'You won' : 'You lost'}</span>`;
  else if (s.yourMove) status = '<span class="badge hot">Your move</span>';
  else status = `<span class="badge">${s.cpu ? 'Computer\'s move' : 'Their move'}</span>`;
  const away = s.oppStatus ? `<span class="badge away">${s.oppStatus.emoji} ${esc(s.oppStatus.text)}</span>` : '';
  const record = s.wins[0] + s.wins[1] ? `<small>Match ${s.wins[0]}–${s.wins[1]}</small>` : '';
  const kind = s.phase === 'waiting' ? 'waiting' : s.cpu ? 'cpu' : s.phase === 'gameover' ? 'gameover' : '';
  const removable = kind && (kind !== 'waiting' || s.host);
  const title = s.cpu ? `vs Computer <span class="lvl">${LEVELS[s.cpu]}</span>` : s.opponent ? `vs ${esc(s.opponent)}${s.oppOnline ? '<span class="dot on"></span>' : ''}` : 'Open invite';
  return `<div class="gitem ${s.yourMove ? 'yours' : ''}" data-open="${esc(s.id)}">
    <div class="gmain"><b>${title}</b><div class="gbadges">${status}${away}</div>${record}</div>
    ${s.phase !== 'waiting' ? `<div class="gscore"><span class="me">${s.myScore}</span><span class="sep">–</span><span class="op">${s.oppScore}</span></div>` : ''}
    ${removable ? `<button class="x" data-remove="${esc(s.id)}" data-kind="${kind}" aria-label="Remove">✕</button>` : '<span class="x-gap"></span>'}
  </div>`;
}

// ---------- away status ----------
function statusPicker(anchor) {
  $('.pop')?.remove();
  const cur = ME.user.status?.key;
  const pop = document.createElement('div');
  pop.className = 'pop';
  pop.innerHTML = `<p class="muted small">Let your opponent know where you are. It clears when you next play.</p>
    ${Object.entries(ME.statuses).map(([k, s]) => `<button class="pop-opt${cur === k ? ' on' : ''}" data-status="${k}">${s.emoji} ${esc(s.text)}</button>`).join('')}
    <button class="pop-opt${cur ? '' : ' on'}" data-status="">🟢 I'm available</button>`;
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = `${Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8)}px`;
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  const close = (e) => { if (!pop.contains(e.target)) { pop.remove(); removeEventListener('pointerdown', close, true); } };
  setTimeout(() => addEventListener('pointerdown', close, true));
  pop.onclick = async (e) => {
    const b = e.target.closest('[data-status]');
    if (!b) return;
    pop.remove();
    removeEventListener('pointerdown', close, true);
    await setStatus(b.dataset.status || null);
  };
}
async function setStatus(key) {
  try {
    ({ user: ME.user } = await req('POST', '/api/me', { status: key }));
    toast(`<span>${key ? `${ME.statuses[key].emoji} ${esc(ME.statuses[key].text)}` : "🟢 You're available"}</span>`);
    if (!G) renderHome();
  } catch (e) { toastError(e.message); }
}

// ---------- join (an invite link while signed in) ----------
async function renderJoin(id) {
  closeGame();
  app.innerHTML = `<div class="home"><div class="brand"><div class="logo">${miniBoardSVG()}</div><h1>Cribbage</h1></div><section class="panel" id="joinPanel"><p class="muted">Loading…</p></section></div>`;
  const panel = $('#joinPanel');
  let info;
  try { info = await req('GET', `/api/games/${id}`); } catch (e) {
    panel.innerHTML = `<p>${e.status === 404 ? 'That game doesn\'t exist.' : esc(e.message)}</p><button class="btn wide" id="back">Back</button>`;
    $('#back').onclick = () => nav('/', true);
    return;
  }
  if (!info.open) {
    panel.innerHTML = `<p>This game already has two players.</p><button class="btn wide" id="back">Back</button>`;
    $('#back').onclick = () => nav('/', true);
    return;
  }
  panel.innerHTML = `
    <p class="invite-line"><strong>${esc(info.host)}</strong> invited you to a game.</p>
    <button class="btn primary wide" id="join">Join as ${esc(ME.user.name)}</button>
    <button class="btn wide" id="back" style="margin-top:8px">Not now</button>`;
  $('#back').onclick = () => nav('/', true);
  $('#join').onclick = async (e) => {
    e.target.disabled = true;
    try {
      await req('POST', `/api/games/${id}/join`, {});
      openGame(id);
    } catch (err) { toastError(err.message); e.target.disabled = false; }
  };
}

// ---------- toasts ----------
function toast(html, cls = '') {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${cls}`;
  el.innerHTML = html;
  box.append(el);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => el.classList.add('out'), 2600);
  setTimeout(() => el.remove(), 3000);
}
const toastError = (msg) => toast(`<span>${esc(msg)}</span>`, 'error');

function who(v, seat) {
  if (seat == null) return '';
  return seat === v.me ? 'You' : esc(v.players[seat]?.name);
}
function eventHTML(v, e) {
  const name = who(v, e.seat);
  return `${e.points ? `<b class="pts">+${e.points}</b>` : ''}${name ? `<strong>${name}</strong> ` : ''}<span>${esc(e.text)}</span>`;
}

// ---------- board ----------
// The board is artwork (public/img/board.webp, drawn at 2870×917). All coordinates below are
// pixels in that image, measured from its holes, so pegs sit exactly in them at any size.
const BOARD_W = 2870, BOARD_H = 917;
// Each player keeps one lane all the way round: blue is you, red is your opponent.
const LANE = {
  blue: { top: 188, mid: 490, bot: 722, rRight: 267, rLeft: 116 },
  red: { top: 118, mid: 420, bot: 792, rRight: 337, rLeft: 186 },
};
const holeX = (i) => 422 + 56 * i + 5 * Math.floor(i / 5); // i = 0..34 along a straight
const START_X = [108, 169, 230];
const RIGHT_BEND = [2388, 455], LEFT_BEND = [391, 606], FINISH = [2455, 455];
const onArc = ([cx, cy], r, deg) => [cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180)];

function holePos(n, lane, back = false) {
  const L = LANE[lane];
  if (n <= 0) return [START_X[back ? 0 : 1], L.top]; // start holes, top left
  if (n >= 121) return FINISH;
  if (n <= 35) return [holeX(n - 1), L.top]; // top row, left to right
  // Bends: holes are spaced evenly round the curve, half a step in from each end, so the
  // right bend's divider line falls between 40 and 41 like every other group of five.
  if (n <= 45) return onArc(RIGHT_BEND, L.rRight, -90 + (n - 35.5) * 18); // right bend, 36-45
  if (n <= 80) return [holeX(80 - n), L.bot]; // bottom row, right to left
  if (n <= 85) return onArc(LEFT_BEND, L.rLeft, 90 + (n - 80.5) * 36); // left bend, 81-85
  return [holeX(n - 86), L.mid]; // middle row, left to right, then FINISH
}

// The board art has no holes on its bends, so draw them where holePos puts the pegs.
function bendHolesSVG() {
  let h = '';
  for (const lane of ['blue', 'red'])
    for (const n of [36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 81, 82, 83, 84, 85]) {
      const [x, y] = holePos(n, lane);
      h += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="12.5"/>`;
    }
  return `<g class="bend-holes" fill="#000">${h}</g>`;
}

function boardSVG() {
  const peg = (cls) => `<g class="peg ${cls}"><circle r="31"/><circle class="shine" r="10" cx="-9" cy="-10"/></g>`;
  return `<svg id="board" viewBox="0 0 ${BOARD_W} ${BOARD_H}" role="img" aria-label="Cribbage board">
    <image href="/img/board.webp?v=${VERSION}" width="${BOARD_W}" height="${BOARD_H}"/>
    ${bendHolesSVG()}
    ${peg('opp back')}${peg('opp front')}${peg('me back')}${peg('me front')}
  </svg>`;
}

function updatePegs(v) {
  const svg = $('#board');
  if (!svg) return;
  for (const [cls, seat, lane] of [['me', v.me, 'blue'], ['opp', 1 - v.me, 'red']]) {
    const p = v.players[seat] || { score: 0, prev: 0 };
    const place = (sel, n, back) => {
      const [x, y] = holePos(n, lane, back);
      svg.querySelector(sel).style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    };
    place(`.peg.${cls}.front`, p.score, false);
    place(`.peg.${cls}.back`, p.prev, true);
    svg.querySelector(`.peg.${cls}.back`).classList.toggle('hidden', p.prev === p.score && p.score > 0);
  }
}

function miniBoardSVG() {
  let h = '';
  for (let r = 0; r < 3; r++) for (let i = 0; i < 10; i++) h += `<circle cx="${14 + i * 9 + Math.floor(i / 5) * 4}" cy="${16 + r * 12}" r="2" fill="#3b2410"/>`;
  return `<svg viewBox="0 0 124 56"><rect x="2" y="2" width="120" height="52" rx="10" fill="#9a6633"/>${h}
    <circle cx="${14 + 6 * 9 + 4}" cy="16" r="4.2" fill="#c8474c" stroke="#fff" stroke-width="1.2"/><circle cx="${14 + 3 * 9}" cy="28" r="4.2" fill="#2f73c9" stroke="#fff" stroke-width="1.2"/></svg>`;
}

// ---------- reactions ----------
const REACTIONS = ['👍', '😂', '😮', '😭', '😡', '🔥', '👏', '❤️', '🙈', '😴', '🍀', '🤞']; // keep in sync with server/game.js

function floatEmoji(emoji, fromName) {
  const el = document.createElement('div');
  el.className = `float-emoji ${fromName ? 'theirs' : 'mine'}`;
  el.innerHTML = `<span>${esc(emoji)}</span>${fromName ? `<small>${esc(fromName)}</small>` : ''}`;
  document.body.append(el);
  if (fromName) navigator.vibrate?.([20, 40, 20]);
  setTimeout(() => el.remove(), 2400);
}

async function sendReaction(emoji) {
  const g = G;
  if (!g) return;
  floatEmoji(emoji);
  try { await req('POST', `/api/games/${g.id}/react`, { emoji }); } catch (e) { toastError(e.message); }
}

document.addEventListener('click', (e) => {
  const tray = $('#tray');
  if (tray && !tray.hidden && !e.target.closest('#tray')) tray.hidden = true;
});

// ---------- card backs & table colours ----------
const BACKS = [
  ['damask-blue', 'Damask blue'],
  ['damask-burgundy', 'Damask burgundy'],
  ['mandala-green', 'Mandala green'],
  ['mandala-blue', 'Mandala blue'],
  ['classic', 'Classic red'],
];
const FELTS = [['green', 'Green'], ['blue', 'Blue'], ['burgundy', 'Burgundy'], ['charcoal', 'Charcoal']];
const backUrl = (name) => `url('/backs/${name}.svg?v=${VERSION}')`; // single quotes: also used inside style="" attributes
function applyBack(name) {
  if (!BACKS.some(([n]) => n === name)) name = 'damask-blue';
  document.documentElement.style.setProperty('--back', backUrl(name));
}

// ---------- game ----------
let G = null;

function closeGame() {
  if (!G) return;
  G.es?.close();
  G = null;
  overlay.className = 'overlay';
  overlay.innerHTML = '';
  delete overlay.dataset.hand;
  $('.pop')?.remove();
}

function openGame(id) {
  closeGame();
  G = { id, view: null, sel: [], seenHand: new Set(), seenPile: new Set(), seenStarter: null, lastEvent: null, busy: false, scores: null };
  buildShell();
  refresh();
  connect();
}

async function refresh() {
  const g = G;
  if (!g) return;
  try {
    const v = await req('GET', `/api/games/${g.id}/state`);
    if (G === g) applyView(v);
  } catch (e) {
    if (G !== g) return;
    if (e.status === 403) return renderJoin(g.id); // not in this game (yet): it's an invite
    if (e.status === 404) {
      app.innerHTML = `<div class="home"><section class="panel"><p>This game no longer exists.</p><button class="btn wide" id="back">Back</button></section></div>`;
      $('#back').onclick = () => nav('/', true);
      closeGame();
    }
  }
}

function connect() {
  const g = G;
  if (!g) return;
  g.es?.close();
  const es = new EventSource(`/api/games/${g.id}/stream`);
  g.es = es;
  es.onopen = () => setConn(true);
  es.onmessage = (e) => { if (G === g) { setConn(true); applyView(JSON.parse(e.data)); } };
  es.onerror = () => {
    if (G !== g) return;
    setConn(false);
    if (es.readyState === EventSource.CLOSED) setTimeout(() => G === g && g.es === es && document.visibilityState === 'visible' && connect(), 3000);
  };
}

// Phones freeze background tabs. Close the live connection when hidden (so the server knows
// to send a notification instead) and reconnect fresh when we come back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (G?.es) { G.es.close(); G.es = null; }
    return;
  }
  if (G) { connect(); refresh(); }
  else if (ME && !location.pathname.startsWith('/g/')) renderHome();
});
addEventListener('online', () => { if (G) { connect(); refresh(); } });
addEventListener('pageshow', (e) => { if (e.persisted && G) { connect(); refresh(); } });

function setConn(ok) {
  const el = $('#conn');
  if (el) { el.className = `conn ${ok ? 'ok' : 'bad'}`; el.title = ok ? 'Connected' : 'Reconnecting…'; }
}

function buildShell() {
  app.innerHTML = `
  <div class="game">
    <header class="top">
      <button class="icon" id="home" aria-label="All games">‹</button>
      <div class="gcode">Game <b>${G.id}</b><span id="conn" class="conn"></span></div>
      <div class="top-r">
        <button class="icon emoji" id="reactBtn" aria-label="Reactions and status">😊</button>
        <button class="icon" id="helpBtn" aria-label="Scoring guide">?</button>
        <button class="icon" id="logBtn" aria-label="Hands, plays and settings">☰</button>
      </div>
      <div class="tray" id="tray" hidden>
        <div class="tray-emoji">${REACTIONS.map((e) => `<button data-emoji="${e}">${e}</button>`).join('')}</div>
        <div class="tray-status">${Object.entries(ME.statuses).map(([k, s]) => `<button data-status="${k}">${s.emoji} ${esc(s.text)}</button>`).join('')}<button data-status="">🟢 I'm back</button></div>
      </div>
    </header>
    <div class="col-board">
      <div class="player opp" id="oppRow"></div>
      <div class="board-wrap">${boardSVG()}</div>
      <div class="player me" id="meRow"></div>
    </div>
    <div class="col-play">
      <div class="table" id="table"></div>
      <div class="status" id="status"></div>
      <div class="hand" id="hand"></div>
      <div class="actions" id="actions"></div>
    </div>
  </div>`;
  $('#home').onclick = () => nav('/');
  $('#logBtn').onclick = () => openMenu('hands');
  $('#helpBtn').onclick = () => openMenu('scoring');
  const tray = $('#tray');
  $('#reactBtn').onclick = (e) => { e.stopPropagation(); tray.hidden = !tray.hidden; };
  tray.onclick = (e) => {
    const b = e.target.closest('[data-emoji],[data-status]');
    if (!b) return;
    e.stopPropagation();
    tray.hidden = true;
    if (b.dataset.emoji) sendReaction(b.dataset.emoji);
    else setStatus(b.dataset.status || null).then(() => G?.view && render());
  };
  $('#hand').onclick = (e) => {
    const el = e.target.closest('[data-tap]');
    if (el) tapCard(el.dataset.tap, el);
  };
  app.querySelector('.game').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (b && !b.disabled) onAct(b.dataset.act);
  });
}

function isMyMove(v) {
  if (v.phase === 'discard') return !v.players[v.me].discarded;
  if (v.phase === 'pegging') return v.peg.turn === v.me;
  return false;
}

function applyView(v) {
  if (!G) return;
  const prev = G.view;
  if (prev && v.v < prev.v) return; // stale
  G.view = v;
  if (prev && v.handNo !== prev.handNo) { G.sel = []; G.seenHand.clear(); G.seenPile.clear(); }

  const maxId = v.events.length ? v.events[v.events.length - 1].id : 0;
  const showPending = v.lastShow && v.lastShow.handNo > LS.shown(v.id); // the show sheet tells the story
  if (G.lastEvent == null) G.lastEvent = maxId;
  else {
    for (const e of v.events) {
      if (e.id <= G.lastEvent) continue;
      if (e.kind === 'react') {
        if (e.seat !== v.me) floatEmoji(e.text, v.players[e.seat]?.name); // our own floated when sent
      } else if (!showPending) toast(eventHTML(v, e), e.seat == null ? '' : e.seat === v.me ? 'mine' : 'theirs');
    }
    G.lastEvent = Math.max(G.lastEvent, maxId);
  }
  if (prev && isMyMove(v) && !isMyMove(prev)) { navigator.vibrate?.(30); if (v.phase === 'pegging') sfx.turn(); }
  if (prev) {
    const played = (x) => (x.peg ? x.peg.seq.length + x.peg.prevSeq.length * 100 : 0);
    if (v.handNo === prev.handNo && played(v) !== played(prev)) sfx.card();
    if (v.players.some((p, i) => p && prev.players[i] && p.score !== prev.players[i].score)) setTimeout(sfx.peg, 120);
    if (v.phase === 'gameover' && prev.phase !== 'gameover') setTimeout(v.winner === v.me ? sfx.win : sfx.lose, 400);
  }

  G.sel = G.sel.filter((c) => v.hand.includes(c));
  render();
}

function render() {
  const v = G.view;
  document.title = isMyMove(v) ? '● Your move · Cribbage' : 'Cribbage';
  const me = v.me;
  const op = 1 - me;
  renderPlayer($('#oppRow'), v, op);
  renderPlayer($('#meRow'), v, me);
  updatePegs(v);
  renderTable(v);
  renderStatus(v);
  renderHand(v);
  renderActions(v);
  renderShow(v);
  G.scores = v.players.map((p) => p?.score ?? 0);
}

function renderPlayer(el, v, seat) {
  const p = v.players[seat];
  const isMe = seat === v.me;
  const turn = v.phase === 'pegging' ? v.peg.turn === seat : v.phase === 'discard' ? !p?.discarded : false;
  el.className = `player ${isMe ? 'me' : 'opp'}${turn ? ' turn' : ''}`;
  if (!p) {
    el.innerHTML = `<div class="avatar ghost">?</div><div class="pinfo"><div class="pname muted">Waiting for opponent…</div></div>`;
    return;
  }
  const gain = p.score - p.prev;
  const bumped = G.scores && G.scores[seat] !== p.score;
  const backs = !isMe && (v.phase === 'discard' || v.phase === 'pegging')
    ? `<div class="mini-backs">${'<i></i>'.repeat(p.handCount)}</div>` : '';
  const went = v.phase === 'pegging' && v.peg.passed[seat] && p.handCount > 0 ? '<span class="chip go">Go</span>' : '';
  let presence = '';
  if (p.cpu) presence = `<span class="chip cpu">🤖 ${LEVELS[p.cpu]}</span>`;
  else if (p.status) presence = `<span class="chip away" title="${esc(p.status.text)}">${p.status.emoji} ${esc(p.status.text)} · ${since(p.status.since)}</span>`;
  else if (!isMe && !p.connected && p.seen) presence = `<span class="seen">${p.online ? 'online' : `seen ${ago(p.seen)}`}</span>`;
  el.innerHTML = `
    <div class="avatar">${esc((p.name[0] || '?').toUpperCase())}</div>
    <div class="pinfo">
      <div class="pname">${esc(p.name)}${isMe || p.cpu ? '' : `<span class="dot ${p.connected ? 'on' : ''}" title="${p.connected ? 'In this game now' : 'Not in this game'}"></span>`}</div>
      <div class="pmeta">${v.dealer === seat && v.phase !== 'waiting' ? '<span class="chip">Dealer</span>' : ''}${went}${presence}${v.wins[seat] ? `<span class="wins">${v.wins[seat]} ${v.wins[seat] === 1 ? 'win' : 'wins'}</span>` : ''}</div>
    </div>
    ${backs}
    <div class="score${bumped ? ' bump' : ''}">${gain > 0 ? `<span class="gain">+${gain}</span>` : ''}<span class="num">${p.score}</span></div>`;
}

function renderTable(v) {
  const t = $('#table');
  if (v.phase === 'waiting') {
    t.className = 'table center';
    t.innerHTML = `<div class="invite">
      <h2>Invite your opponent</h2>
      <p>Send them this link. Whoever opens it first signs in (or makes an account) and joins.</p>
      <div class="code-big">${v.id}</div>
      <div class="row"><button class="btn primary" data-act="share">Share link</button><button class="btn" data-act="copy">Copy</button></div>
    </div>`;
    return;
  }
  if (v.phase === 'gameover') {
    const w = v.winner;
    const iWon = w === v.me;
    const opName = esc(v.players[1 - v.me].name);
    t.className = 'table center';
    t.innerHTML = `<div class="result ${iWon ? 'win' : 'lose'}">
      <div class="trophy">${iWon ? '🏆' : '🃏'}</div>
      <h2>${iWon ? 'You win!' : `${esc(v.players[w].name)} wins`}</h2>
      <p class="final">${v.players[w].score} – ${v.players[1 - w].score}${v.skunk === 2 ? ' · <b>Double skunk!</b>' : v.skunk ? ' · <b>Skunk!</b>' : ''}</p>
      <p class="tally">Match: you ${v.wins[v.me]} – ${v.wins[1 - v.me]} ${opName}</p>
      <button class="btn primary" data-act="rematch">Play again</button>
    </div>`;
    return;
  }
  t.className = 'table';
  const cribLabel = v.dealer === v.me ? 'Your crib' : `${esc(v.players[v.dealer].name)}'s crib`;
  const flipStarter = v.starter && G.seenStarter !== v.starter;
  G.seenStarter = v.starter;

  let pile = '<div class="pile empty"></div>';
  let count = '';
  if (v.peg) {
    const live = v.peg.seq.length > 0;
    const seq = live ? v.peg.seq : v.peg.prevSeq;
    pile = `<div class="pile${live ? '' : ' faded'}" style="--n:${seq.length}">${seq
      .map((x, i) => {
        const fresh = !G.seenPile.has(x.card);
        G.seenPile.add(x.card);
        return cardHTML(x.card, `pc ${x.seat === v.me ? 'mine' : 'theirs'}${fresh ? (x.seat === v.me ? ' fly-up' : ' fly-down') : ''}`, `style="--i:${i}"`);
      })
      .join('')}</div>`;
    count = `<div class="count${v.peg.count === 15 || v.peg.count === 31 ? ' hot' : ''}">${v.peg.count}</div>`;
  } else {
    pile = `<div class="pile empty"><span>${v.players[v.me].discarded ? 'Waiting…' : 'Discard two'}</span></div>`;
  }

  t.innerHTML = `
    <div class="zone deck">
      <div class="stack">${backHTML('deckcard')}${v.starter ? cardHTML(v.starter, `starter${flipStarter ? ' flip' : ''}`) : ''}</div>
      <label>${v.starter ? 'Starter' : 'Deck'}</label>
    </div>
    <div class="zone peg">${pile}${count}</div>
    <div class="zone crib">
      <div class="stack crib-stack">${Array.from({ length: v.cribCount }, (_, i) => backHTML('', `style="--i:${i}"`)).join('') || '<div class="card slot"></div>'}</div>
      <label>${cribLabel}</label>
    </div>`;
}

function renderStatus(v) {
  const el = $('#status');
  const op = v.players[1 - v.me];
  let text = '';
  let cls = '';
  if (v.phase === 'discard') {
    if (!v.players[v.me].discarded) {
      text = `Choose 2 cards for ${v.dealer === v.me ? 'your' : `${esc(op.name)}'s`} crib`;
      cls = 'mine';
    } else text = `Waiting for ${esc(op.name)} to discard…`;
  } else if (v.phase === 'pegging') {
    if (v.peg.turn === v.me) {
      text = v.peg.passed[1 - v.me] && op.handCount > 0 ? `${esc(op.name)} says Go. Keep playing.` : 'Your play';
      cls = 'mine';
    } else text = `${esc(op.name)}'s play…`;
  }
  el.className = `status ${cls}`;
  el.innerHTML = text;
}

function renderHand(v) {
  const h = $('#hand');
  let cards = [];
  if (v.phase === 'discard') cards = sortCards(v.hand);
  else if (v.phase === 'pegging') cards = sortCards(v.kept);
  const myTurn = v.phase === 'pegging' && v.peg.turn === v.me;
  const canTap = (v.phase === 'discard' && !v.players[v.me].discarded) || v.phase === 'pegging';
  h.style.setProperty('--n', cards.length);
  h.innerHTML = cards
    .map((c, i) => {
      const played = v.phase === 'pegging' && !v.hand.includes(c);
      const dead = myTurn && !played && v.peg.count + val(c) > 31;
      const cls = [played && 'played', dead && 'dead', G.sel.includes(c) && 'sel', !G.seenHand.has(c) && 'deal'].filter(Boolean).join(' ');
      return cardHTML(c, cls, `style="--i:${i}"${canTap && !played ? ` data-tap="${c}"` : ''}`);
    })
    .join('');
  cards.forEach((c) => G.seenHand.add(c));
}

function syncSel() {
  for (const el of $('#hand').querySelectorAll('.card')) el.classList.toggle('sel', G.sel.includes(el.dataset.c));
}

function tapCard(c, el) {
  const v = G.view;
  if (v.phase === 'discard' && !v.players[v.me].discarded) {
    if (G.sel.includes(c)) G.sel = G.sel.filter((x) => x !== c);
    else {
      G.sel.push(c);
      if (G.sel.length > 2) G.sel.shift();
    }
  } else if (v.phase === 'pegging' && v.hand.includes(c)) {
    const myTurn = v.peg.turn === v.me;
    if (myTurn && v.peg.count + val(c) > 31) {
      el.classList.remove('shake');
      void el.offsetWidth;
      el.classList.add('shake');
      return toastError(`${label(c)} would go over 31`);
    }
    if (myTurn && G.sel[0] === c) return onAct('play');
    G.sel = G.sel[0] === c ? [] : [c];
  } else return;
  syncSel();
  renderActions(v);
}

function renderActions(v) {
  const a = $('#actions');
  let html = '';
  if (v.phase === 'discard' && !v.players[v.me].discarded) {
    const n = G.sel.length;
    const whose = v.dealer === v.me ? 'your' : `${esc(v.players[v.dealer].name)}'s`;
    html = `<button class="btn primary" data-act="discard" ${n === 2 ? '' : 'disabled'}>${n === 2 ? `Send to ${whose} crib` : `Select ${2 - n} more`}</button>`;
  } else if (v.phase === 'pegging' && v.peg.turn === v.me) {
    const c = G.sel[0];
    html = c && v.peg.count + val(c) <= 31
      ? `<button class="btn primary" data-act="play">Play ${label(c)} <small>→ ${v.peg.count + val(c)}</small></button>`
      : '<div class="hint">Tap a card, then tap again to play</div>';
  }
  a.innerHTML = html;
}

async function onAct(type) {
  const v = G?.view;
  if (!v) return;
  if (type === 'share' || type === 'copy') {
    const url = `${location.origin}/g/${v.id}`;
    if (type === 'share' && navigator.share) {
      try { await navigator.share({ title: 'Cribbage', text: `${v.players[v.me].name} wants to play cribbage`, url }); } catch {}
      return;
    }
    try { await navigator.clipboard.writeText(url); toast('<span>Link copied</span>'); } catch { prompt('Copy this link:', url); }
    return;
  }
  const body = { type };
  if (type === 'discard') body.cards = [...G.sel];
  if (type === 'play') body.card = G.sel[0];
  if (G.busy) return;
  G.busy = true;
  const g = G;
  try {
    const nv = await req('POST', `/api/games/${g.id}/action`, body);
    if (G !== g) return;
    if (type === 'discard' || type === 'play') G.sel = [];
    applyView(nv);
  } catch (e) {
    toastError(e.message);
    refresh();
  } finally {
    g.busy = false;
  }
}

// ---------- the show (hand counting) ----------
const ITEM_LABEL = { fifteen: 'Fifteen', pair: 'Pair', flush: 'Flush', nobs: 'His nobs' };
const chip = (c) => `<i class="${isRed(c) ? 'r' : ''}">${label(c)}</i>`;

/** One counted hand: its cards, the starter, and every scoring combination with a running total. */
function partHTML(v, part, starter, { title, delay = 0 } = {}) {
  const name = title ?? `${part.seat === v.me ? 'Your' : `${esc(v.players[part.seat].name)}'s`} ${part.crib ? 'crib' : 'hand'}`;
  const side = part.seat == null ? 'neutral' : part.seat === v.me ? 'mine' : 'theirs';
  let run = 0;
  const rows = part.items.map((it) => {
    run += it.points;
    const lbl = it.kind === 'run' ? `Run of ${it.cards.length}` : ITEM_LABEL[it.kind];
    return `<li><span class="k">${lbl}</span><span class="mini">${sortCards(it.cards).map(chip).join('')}</span><span class="run">${run}</span></li>`;
  }).join('');
  return `<section class="part ${side}${part.counted === false ? ' uncounted' : ''}" style="--d:${delay}ms">
    <header><h3>${name}</h3><span class="total">${part.total}</span></header>
    ${part.counted === false ? '<p class="nc">Not counted: the game was already won.</p>' : ''}
    <div class="cards-row">${sortCards(part.cards).map((c) => cardHTML(c, 'sm')).join('')}<span class="plus">+</span>${cardHTML(starter, 'sm starter')}</div>
    <ul>${rows || '<li class="zero"><span class="k">Nineteen (nothing)</span></li>'}</ul>
  </section>`;
}

function renderShow(v) {
  if (overlay.dataset.hand === 'menu') return; // don't interrupt the menu; shown when it closes
  const s = v.lastShow;
  if (!s || s.handNo <= LS.shown(v.id)) {
    if (overlay.dataset.hand) { overlay.className = 'overlay'; overlay.innerHTML = ''; delete overlay.dataset.hand; }
    return;
  }
  if (overlay.dataset.hand === String(s.handNo)) return;
  overlay.dataset.hand = s.handNo;
  overlay.innerHTML = `<div class="sheet" role="dialog" aria-label="The show">
    <div class="grab"></div>
    <h2>${s.early ? 'Final hands' : 'The Show'}</h2>
    ${s.parts.map((part, i) => partHTML(v, part, s.starter, { delay: i * 120 })).join('')}
    <button class="btn primary wide" id="showDone">${v.phase === 'gameover' ? 'See result' : 'Next hand'}</button>
  </div>`;
  requestAnimationFrame(() => (overlay.className = 'overlay open'));
  $('#showDone').onclick = () => {
    LS.setShown(v.id, s.handNo);
    overlay.className = 'overlay';
    setTimeout(() => { if (overlay.dataset.hand === String(s.handNo)) { overlay.innerHTML = ''; delete overlay.dataset.hand; } }, 300);
  };
}

// ---------- menu: hands, plays, stats, scoring guide, settings ----------
const TABS = { hands: 'Hands', plays: 'Plays', stats: 'Stats', scoring: 'Scoring', settings: 'Settings' };

function openMenu(tab, tabs) {
  tabs ??= G?.view ? ['hands', 'plays', 'scoring', 'settings'] : ['stats', 'scoring', 'settings'];
  if (!tabs.includes(tab)) tab = tabs[0];
  overlay.dataset.hand = 'menu';
  overlay.innerHTML = `<div class="sheet menu" role="dialog" aria-label="Menu">
    <div class="grab"></div>
    <nav class="tabs">${tabs.map((t) => `<button data-tab="${t}">${TABS[t]}</button>`).join('')}</nav>
    <div id="tabBody" class="tab-body"></div>
    <button class="btn wide" id="menuDone">Close</button>
  </div>`;
  const sheet = $('.sheet', overlay);
  const body = $('#tabBody');
  const select = (t) => {
    for (const b of overlay.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === t);
    sheet.scrollTop = 0;
    body.onclick = null;
    body.onchange = null;
    if (t === 'hands') renderHandsTab(body);
    if (t === 'plays') body.innerHTML = playsHTML(G.view);
    if (t === 'stats') renderStatsTab(body);
    if (t === 'scoring') body.innerHTML = guideHTML();
    if (t === 'settings') renderSettingsTab(body);
  };
  $('nav.tabs', overlay).onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) select(b.dataset.tab); };
  select(tab);
  requestAnimationFrame(() => (overlay.className = 'overlay open'));
  const close = () => {
    overlay.className = 'overlay';
    clearInterval(linkTimer);
    setTimeout(() => {
      if (overlay.dataset.hand !== 'menu') return;
      overlay.innerHTML = '';
      delete overlay.dataset.hand;
      if (G?.view) renderShow(G.view);
      else if (ME && !G) renderHome(); // a new name or status shows on the home screen
    }, 300);
  };
  $('#menuDone').onclick = close;
  overlay.onclick = (e) => { if (e.target === overlay && overlay.dataset.hand === 'menu') close(); };
}

// ---------- stats ----------
async function renderStatsTab(body) {
  body.innerHTML = '<p class="muted center">Loading…</p>';
  let r;
  try { r = await req('GET', '/api/stats'); } catch (e) { body.innerHTML = `<p class="muted center">${esc(e.message)}</p>`; return; }
  if (!$('[data-tab=stats].on', overlay)) return;
  const { stats: s, names } = r;
  const opps = Object.entries(s.vs).sort((a, b) => (a[0].startsWith('cpu:') - b[0].startsWith('cpu:')) || b[1].games - a[1].games);
  const avg = (pts, n) => (n ? (pts / n).toFixed(1) : '–');
  const pct = (v) => (v.games ? `${Math.round((100 * v.wins) / v.games)}%` : '–');
  const streak = (v) => (v.streak > 1 ? `🔥 ${v.streak} wins in a row` : v.streak < -1 ? `${-v.streak} losses in a row` : '');
  const bestHTML = (b, crib) => (b ? `<div class="best"><div class="mini">${sortCards(b.cards).map(chip).join('')}<span class="plus">+</span>${chip(b.starter)}</div><b>${b.pts}</b></div>` : '<p class="muted small">Not yet</p>');
  body.innerHTML = `<div class="stats">
    ${opps.length ? opps.map(([k, v]) => `<section class="vs-card">
      <header><h3>vs ${esc(names[k])}</h3><span class="muted small">${v.games} game${v.games === 1 ? '' : 's'} · ${pct(v)}</span></header>
      <div class="wl"><div><b class="me">${v.wins}</b><small>won</small></div><span class="sep">–</span><div><b class="op">${v.losses}</b><small>lost</small></div></div>
      <table class="skunks">
        <tr><th></th><td>You gave</td><td>You got</td></tr>
        <tr><th>Skunks</th><td>${v.skunks}</td><td>${v.skunked}</td></tr>
        <tr><th>Double skunks</th><td>${v.dskunks}</td><td>${v.dskunked}</td></tr>
      </table>
      ${streak(v) ? `<p class="streak">${streak(v)}</p>` : ''}
    </section>`).join('') : '<p class="muted center">Finish a game and your record shows up here.</p>'}
    <h3 class="stats-h">Your cards</h3>
    <div class="tiles">
      <div class="tile"><b>${avg(s.handPts, s.hands)}</b><small>Average hand</small></div>
      <div class="tile"><b>${avg(s.cribPts, s.cribs)}</b><small>Average crib</small></div>
      <div class="tile"><b>${avg(s.pegPts, s.hands)}</b><small>Pegging per hand</small></div>
      <div class="tile"><b>${s.hands}</b><small>Hands counted</small></div>
      <div class="tile"><b>${s.zeros}</b><small>Nineteens (zero)</small></div>
      <div class="tile"><b>${s.h29}</b><small>Perfect 29s</small></div>
    </div>
    <div class="bests">
      <div><h4>Best hand</h4>${bestHTML(s.best)}</div>
      <div><h4>Best crib</h4>${bestHTML(s.bestCrib)}</div>
    </div>
    <p class="muted small center">Games from before accounts count their wins, hands and pegging, but not skunks.</p>
  </div>`;
}

// ---------- settings ----------
let linkTimer = null;
function toggleHTML(key, label, on, note = '') {
  return `<label class="toggle"><span>${label}${note ? `<small>${note}</small>` : ''}</span><input type="checkbox" data-pref="${key}"${on ? ' checked' : ''}><i></i></label>`;
}
async function renderSettingsTab(body) {
  const p = prefs();
  const u = ME.user;
  body.innerHTML = `<div class="settings">
    <h3>You</h3>
    <label class="field"><span>Your name</span><input id="setName" maxlength="20" value="${esc(u.name)}"></label>
    <p class="muted small">Signed in as <b>${esc(u.username)}</b></p>

    <h3>Look &amp; sound</h3>
    ${toggleHTML('big', 'Large cards', p.big, 'Bigger cards and numbers')}
    ${toggleHTML('sound', 'Sounds', p.sound)}
    <div class="felt-row"><span>Table</span><div class="felts">${FELTS.map(([k, l]) => `<button class="felt f-${k}${p.felt === k ? ' on' : ''}" data-felt="${k}" aria-label="${l}" title="${l}"></button>`).join('')}</div></div>
    <h4 class="sub">Card backs</h4>
    <div class="backs-grid">${BACKS.map(([n, title]) => `<button class="back-opt${n === p.back ? ' on' : ''}" data-back="${n}">
      <div class="card back" style="--back:${backUrl(n)}"></div><span>${title}</span></button>`).join('')}</div>

    <h3>Notifications</h3>
    <div id="pushBox"><p class="muted small">Checking…</p></div>

    <h3>Devices &amp; invites</h3>
    <button class="btn wide" id="linkBtn">📱 Sign in another device</button>
    <div id="linkBox"></div>
    <button class="btn wide" id="inviteBtn">✉️ Invite someone to make an account</button>
    <div id="inviteBox"></div>

    <h3>Account</h3>
    <details class="pw"><summary class="btn wide">Change password</summary>
      <form id="pwForm">
        <label class="field"><span>Current password</span><input name="current" type="password" autocomplete="current-password" required></label>
        <label class="field"><span>New password (6+ characters)</span><input name="password" type="password" minlength="6" autocomplete="new-password" required></label>
        <button class="btn primary wide">Save new password</button>
      </form>
    </details>
    <button class="btn wide" id="othersBtn">Sign out my other devices</button>
    <button class="btn wide danger" id="logoutBtn">Sign out</button>
  </div>`;

  const nameIn = $('#setName');
  nameIn.onchange = async () => {
    try { ({ user: ME.user } = await req('POST', '/api/me', { name: nameIn.value })); toast('<span>Name saved</span>'); } catch (e) { toastError(e.message); nameIn.value = ME.user.name; }
  };
  body.onchange = (e) => {
    const t = e.target.closest('[data-pref]');
    if (t) savePrefs({ [t.dataset.pref]: t.checked });
  };
  body.onclick = async (e) => {
    const back = e.target.closest('[data-back]');
    if (back) {
      savePrefs({ back: back.dataset.back });
      for (const x of body.querySelectorAll('.back-opt')) x.classList.toggle('on', x === back);
    }
    const felt = e.target.closest('[data-felt]');
    if (felt) {
      savePrefs({ felt: felt.dataset.felt });
      for (const x of body.querySelectorAll('.felt')) x.classList.toggle('on', x === felt);
    }
  };
  $('#pwForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await req('POST', '/api/auth/password', Object.fromEntries(new FormData(e.target)));
      e.target.reset();
      e.target.closest('details').open = false;
      toast('<span>Password changed. Other devices were signed out.</span>');
    } catch (err) { toastError(err.message); }
  };
  $('#othersBtn').onclick = async () => {
    if (!confirm('Sign out everywhere except this device?')) return;
    try { await req('POST', '/api/auth/signout-others', {}); toast('<span>Other devices signed out</span>'); } catch (err) { toastError(err.message); }
  };
  $('#logoutBtn').onclick = async () => {
    if (!confirm('Sign out on this device?')) return;
    await disablePush().catch(() => {});
    await req('POST', '/api/auth/logout', {}).catch(() => {});
    ME = null;
    authInfo = {};
    overlay.className = 'overlay';
    overlay.innerHTML = '';
    delete overlay.dataset.hand;
    setBadge(0);
    nav('/', true);
  };
  $('#linkBtn').onclick = async () => {
    const box = $('#linkBox');
    try {
      const { code, expires } = await req('POST', '/api/auth/link', {});
      const tick = () => {
        const left = Math.max(0, Math.round((expires - Date.now()) / 1000));
        if (!box.isConnected) return clearInterval(linkTimer);
        box.innerHTML = left
          ? `<div class="linkcode"><div class="code-big">${code.slice(0, 3)} ${code.slice(3)}</div><p class="muted small">On the other device, open Cribbage, choose <b>Use a code</b> and enter this. It works once, for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} more.</p></div>`
          : '<p class="muted small">That code expired. Tap the button for a new one.</p>';
        if (!left) clearInterval(linkTimer);
      };
      clearInterval(linkTimer);
      tick();
      linkTimer = setInterval(tick, 1000);
    } catch (err) { toastError(err.message); }
  };
  $('#inviteBtn').onclick = async () => {
    try {
      const { code } = await req('POST', '/api/invites', {});
      const url = `${location.origin}/i/${code}`;
      $('#inviteBox').innerHTML = `<div class="linkcode"><p class="muted small">Send them this link. It works once, for 14 days.</p><div class="code-big sm">${code}</div>
        <div class="row"><button class="btn primary" id="invShare">Share link</button><button class="btn" id="invCopy">Copy</button></div></div>`;
      const share = async (viaShare) => {
        if (viaShare && navigator.share) { try { await navigator.share({ title: 'Cribbage', text: `${ME.user.name} invited you to play cribbage`, url }); } catch {} return; }
        try { await navigator.clipboard.writeText(url); toast('<span>Link copied</span>'); } catch { prompt('Copy this link:', url); }
      };
      $('#invShare').onclick = () => share(true);
      $('#invCopy').onclick = () => share(false);
    } catch (err) { toastError(err.message); }
  };
  renderPushBox();
}

async function renderPushBox() {
  const box = $('#pushBox');
  if (!box) return;
  const set = (html) => { if (box.isConnected) box.innerHTML = html; };
  if (!pushSupported()) {
    return set(isIOS() && !standalone()
      ? '<p class="muted small">On iPhone and iPad, notifications only work from the Home Screen app. In Safari, tap <b>Share → Add to Home Screen</b>, open Cribbage from there, sign in, and turn them on here.</p>'
      : '<p class="muted small">This browser can\'t do notifications.</p>');
  }
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return set('<p class="muted small">Notifications need the site to be on https.</p>');
  const sub = await currentSub().catch(() => null);
  const on = !!sub && Notification.permission === 'granted';
  set(`${toggleHTML('push', 'Tell me when it\'s my move', on, 'On this device. Turn on for each phone or computer you use.')}
    ${on ? '<button class="btn wide" id="pushTest">Send a test notification</button>' : ''}
    ${Notification.permission === 'denied' ? '<p class="muted small">Notifications are blocked for this site in your browser or phone settings.</p>' : ''}`);
  const t = box.querySelector('[data-pref=push]');
  t.removeAttribute('data-pref'); // handled here, not as a look setting
  t.onchange = async () => {
    t.disabled = true;
    try {
      if (t.checked) { await enablePush(); toast('<span>Notifications on 🔔</span>'); } else { await disablePush(); toast('<span>Notifications off</span>'); }
    } catch (e) { toastError(e.message); }
    renderPushBox();
  };
  const test = $('#pushTest');
  if (test) test.onclick = async () => {
    try { await req('POST', '/api/push/test', {}); toast('<span>Sent. It should arrive in a few seconds.</span>'); } catch (e) { toastError(e.message); }
  };
}

function playsHTML(v) {
  const time = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `<ul class="loglist">${[...v.events].reverse().map((e) => {
    const side = e.seat == null ? '' : e.seat === v.me ? 'mine' : 'theirs';
    const body = e.kind === 'react' ? `<strong>${who(v, e.seat)}</strong> <span class="react">${esc(e.text)}</span>` : eventHTML(v, e);
    return `<li class="${side}">${body}<time>${time(e.t)}</time></li>`;
  }).join('')}</ul>`;
}

// Pegging, play by play: each card with the count after it and anything it scored.
function pegLineHTML(log, me) {
  if (!log?.length) return '<p class="muted small">No pegging this hand.</p>';
  let html = '<div class="pegline">';
  for (const e of log) {
    if (e.reset) { html += '<span class="pl-reset" title="Count starts again"></span>'; continue; }
    const side = e.s === me ? 'mine' : 'theirs';
    if (e.go) html += `<span class="pl-go ${side}">Go</span>`;
    else if (e.c) html += `<span class="pl-card ${side}">${chip(e.c)}<small>${e.n}</small>${e.p ? `<b>${esc(e.t)} +${e.p}</b>` : ''}</span>`;
    else if (e.p) html += `<span class="pl-pt ${side}"><b>${esc(e.t)} +${e.p}</b></span>`;
  }
  return `${html}</div>`;
}

async function renderHandsTab(body) {
  const g = G;
  const v = g.view;
  body.innerHTML = '<p class="muted center">Loading…</p>';
  let hands;
  try { ({ hands } = await req('GET', `/api/games/${g.id}/history`)); } catch (e) {
    body.innerHTML = `<p class="muted center">${esc(e.message)}</p>`;
    return;
  }
  if (!$('[data-tab=hands].on', overlay)) return; // switched tabs while loading
  if (!hands.length) { body.innerHTML = '<p class="muted center">Finished hands will show up here.</p>'; return; }
  const nm = (seat) => (seat === v.me ? 'You' : esc(v.players[seat].name));
  const perGame = {};
  for (const h of hands) perGame[h.gameNo] = (perGame[h.gameNo] || 0) + 1;
  const seen = {};
  let lastGame = null;
  body.innerHTML = hands.map((h, i) => {
    const n = perGame[h.gameNo] - (seen[h.gameNo] = (seen[h.gameNo] || 0) + 1) + 1;
    const sep = h.gameNo !== lastGame && Object.keys(perGame).length > 1 ? `<h3 class="game-sep">Game ${h.gameNo}</h3>` : '';
    lastGame = h.gameNo;
    const totals = h.parts.map((p) => `${p.crib ? 'Crib' : nm(p.seat)} ${p.total}`).join(' · ');
    return `${sep}<details class="hist"${i === 0 ? ' open' : ''}>
      <summary>
        <span class="hn">Hand ${n}</span>
        <span class="mini">${chip(h.starter)}</span>
        <span class="ht">${totals}</span>
        <span class="hsc"><b class="me">${h.scores[v.me]}</b>–<b class="op">${h.scores[1 - v.me]}</b></span>
      </summary>
      <div class="hist-body">
        <p class="muted small">${nm(h.dealer)} dealt. Starter ${label(h.starter)}${h.heels != null ? ', a jack: his heels, 2 for the dealer' : ''}.</p>
        <h4>Pegging</h4>
        ${pegLineHTML(h.peg, v.me)}
        <h4>The show</h4>
        ${h.parts.map((p) => partHTML(v, p, h.starter)).join('')}
      </div>
    </details>`;
  }).join('');
}

// ---------- scoring guide ----------
const C = (s) => s.split(' '); // "5S 5H" -> ['5S', '5H']
const ruleRow = (name, what, pts, cards = '') =>
  `<tr><th>${name}</th><td>${what}${cards ? `<div class="mini">${C(cards).map(chip).join('')}</div>` : ''}</td><td class="pts">${pts}</td></tr>`;

function guideHTML() {
  const example = (title, hand, starter, crib = false) => {
    const r = scoreHand(C(hand), starter, crib);
    return partHTML(null, { seat: null, cards: C(hand), crib, items: r.items, total: r.total }, starter, { title });
  };
  return `<div class="guide">
    <h3>Counting a hand</h3>
    <p class="muted small">Your 4 cards plus the starter. Face cards count 10, aces 1.</p>
    <table class="rules">
      ${ruleRow('Fifteen', 'Any cards that add up to 15', '2 each', '7H 8C')}
      ${ruleRow('Pair', 'Two of a kind. Three of a kind is 3 pairs (6), four is 6 pairs (12).', '2 each', '9S 9D')}
      ${ruleRow('Run', '3 or more cards in sequence. Aces are low: Q-K-A isn’t a run.', '1 per card', '4D 5S 6C')}
      ${ruleRow('Flush', 'All 4 hand cards the same suit, 5 with the starter. The crib only scores a 5-card flush.', '4 or 5')}
      ${ruleRow('His nobs', 'The jack of the starter’s suit in your hand', '1')}
    </table>

    <h3>Combinations worth knowing</h3>
    <table class="rules">
      ${ruleRow('Double run', 'A run of 3 with one card paired: 2 runs + the pair', '8', '4S 4H 5D 6C')}
      ${ruleRow('Double run of 4', 'A run of 4 with one card paired', '10', '4S 5H 5D 6C 7S')}
      ${ruleRow('Triple run', 'A run of 3 with three of a kind: 3 runs + 6 for pairs', '15', '4S 4H 4D 5C 6S')}
      ${ruleRow('Double double run', 'A run of 3 with two pairs: 4 runs + 2 pairs', '16', '4S 4H 5D 5C 6S')}
    </table>

    <h3>Pegging (playing to 31)</h3>
    <table class="rules">
      ${ruleRow('Fifteen', 'Bring the count to exactly 15', '2')}
      ${ruleRow('Thirty-one', 'Bring the count to exactly 31', '2')}
      ${ruleRow('Pair', 'Play the same rank as the card just played. Three in a row is 6, four is 12.', '2 / 6 / 12')}
      ${ruleRow('Run', '3 or more of the last cards played form a sequence, in any order', '1 per card', '3H 5C 4D')}
      ${ruleRow('Go', 'Your opponent can’t play without passing 31: the last player to lay a card scores', '1')}
      ${ruleRow('Last card', 'Playing the final card of the hand (unless it makes 31)', '1')}
    </table>

    <h3>Everything else</h3>
    <table class="rules">
      ${ruleRow('His heels', 'The starter is a jack: the dealer scores', '2')}
      ${ruleRow('Order', 'The non-dealer counts first, then the dealer’s hand, then the crib. You can win before your opponent counts.', '')}
      ${ruleRow('Winning', 'First to 121. Loser under 91 is skunked; under 61, double skunked.', '')}
    </table>

    <h3>Example hands</h3>
    ${example('The perfect hand: 29', '5S 5H 5D 11C', '5C')}
    ${example('Four fives: 28', '5S 5H 5D 5C', '10H')}
    ${example('A double double run', '3S 3H 4D 4C', '5S')}
    ${example('Run, pair and fifteens', '4S 5H 6D 6C', '1S')}
    ${example('Nineteen (nothing at all)', '2S 4H 6D 8C', '13S')}
  </div>`;
}

// ---------- boot ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  // A tapped notification asks an open window to show its game.
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'open' && e.data.url) nav(e.data.url); });
}
applyPrefs();
(async () => {
  if ((await loadMe()).ok) { await claimLegacy(); refreshPush(); }
  route();
})();
