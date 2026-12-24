// Authoritative two-player cribbage game state machine.
// The whole game is a plain JSON object so it can be persisted and resumed at any point.
import { timingSafeEqual } from 'node:crypto';
import { newDeck, rank, value, cardLabel, scoreHand, scorePegging } from './cribbage.js';

export const WIN = 121;
const MAX_EVENTS = 60;
const MAX_HISTORY = 60; // hands kept for the history view
export const REACTIONS = ['👍', '😂', '😮', '😭', '😡', '🔥', '👏', '❤️', '🙈', '😴', '🍀', '🤞'];

export class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// uid: the account that owns this seat ('cpu' for the computer). token: only on games made
// before accounts existed, so the browser that holds it can claim the seat for its account.
function mkPlayer(name, uid = null) {
  return { name, uid, token: null, score: 0, prev: 0, hand: [], kept: [], discarded: false };
}

export function createGame(id, name, uid, opts = {}) {
  const now = Date.now();
  return {
    id,
    v: 1, // bumped on every change; clients ignore stale views
    created: now,
    updated: now,
    phase: 'waiting', // waiting | discard | pegging | gameover
    players: [mkPlayer(name, uid), null],
    dealer: 0,
    handNo: 0,
    gameNo: 0,
    wins: [0, 0],
    deck: [],
    crib: [],
    starter: null,
    peg: null,
    lastShow: null,
    winner: null,
    skunk: 0,
    events: [],
    eventId: 0,
    history: [],
    heels: null,
    ...(opts.cpu ? { cpu: opts.cpu } : {}), // computer difficulty: easy | normal | hard
  };
}

/** Which seat an account plays in (-1 if none). */
export function seatOf(g, uid) {
  if (!g || !uid) return -1;
  return g.players.findIndex((p) => p?.uid === uid);
}

/** Which seat a legacy browser token belongs to (-1 if none). Compared in constant time. */
export function seatFor(g, token) {
  if (!g || typeof token !== 'string' || !token) return -1;
  const t = Buffer.from(token);
  return g.players.findIndex((p) => {
    if (!p?.token) return false;
    const pt = Buffer.from(p.token);
    return pt.length === t.length && timingSafeEqual(pt, t);
  });
}

function event(g, seat, text, points = 0, kind) {
  g.events.push({ id: ++g.eventId, seat, text, points, t: Date.now(), ...(kind ? { kind } : {}) });
  if (g.events.length > MAX_EVENTS) g.events.splice(0, g.events.length - MAX_EVENTS);
}

// Facts are what happened, for lifetime stats. The server drains them after every change.
function fact(g, f) {
  (g.facts ??= []).push(f);
}

export function joinGame(g, name, uid, { direct = false } = {}) {
  if (g.players[1]) throw new GameError('This game already has two players', 409);
  if (uid && g.players[0].uid === uid) throw new GameError("You can't join your own game", 409);
  g.players[1] = mkPlayer(name, uid);
  event(g, direct ? null : 1, direct ? `${g.players[0].name} started a game with ${name}` : 'joined the game');
  let a, b;
  do [a, b] = newDeck(); while (rank(a) === rank(b));
  const dealer = rank(a) < rank(b) ? 0 : 1;
  event(g, null, `Cut for deal: ${g.players[0].name} ${cardLabel(a)}, ${name} ${cardLabel(b)}. ${g.players[dealer].name} deals first.`);
  startGame(g, dealer);
  g.v++;
}

function startGame(g, dealer) {
  for (const p of g.players) { p.score = 0; p.prev = 0; }
  g.winner = null;
  g.skunk = 0;
  g.lastShow = null;
  g.gameNo++;
  g.dealer = dealer;
  deal(g);
}

function deal(g) {
  g.deck = newDeck();
  g.crib = [];
  g.starter = null;
  g.peg = null;
  g.heels = null;
  g.inShow = false;
  g.handNo++;
  g.phase = 'discard';
  for (const p of g.players) { p.hand = []; p.kept = []; p.discarded = false; }
  const pone = 1 - g.dealer;
  for (let i = 0; i < 6; i++) {
    g.players[pone].hand.push(g.deck.pop());
    g.players[g.dealer].hand.push(g.deck.pop());
  }
}

/** Adds points; returns true if that won the game. */
function addScore(g, seat, pts, text) {
  if (pts <= 0 || g.phase === 'gameover') return false;
  const p = g.players[seat];
  p.prev = p.score;
  p.score = Math.min(WIN, p.score + pts);
  event(g, seat, text, pts);
  if (p.score >= WIN) {
    if (g.starter && !g.inShow) {
      // Won before the show: reveal the hands anyway so both players can see them.
      const parts = handParts(g).map((x) => ({ ...x, counted: false }));
      g.lastShow = { handNo: g.handNo, starter: g.starter, dealer: g.dealer, parts, early: true };
      archive(g, parts);
    }
    g.phase = 'gameover';
    g.winner = seat;
    g.wins[seat]++;
    const loser = g.players[1 - seat].score;
    g.skunk = loser < 61 ? 2 : loser < 91 ? 1 : 0;
    fact(g, { k: 'game', w: seat, scores: g.players.map((x) => x.score), skunk: g.skunk });
    event(g, seat, g.skunk === 2 ? 'wins with a double skunk!' : g.skunk ? 'wins with a skunk!' : 'wins the game!');
    return true;
  }
  return false;
}

export function applyAction(g, seat, action) {
  if (seat < 0) throw new GameError('Not a player in this game', 403);
  if (!g.players[1]) throw new GameError('Waiting for an opponent to join', 409);
  switch (action?.type) {
    case 'discard': discard(g, seat, action.cards); break;
    case 'play': play(g, seat, action.card); break;
    case 'rematch': rematch(g); break;
    default: throw new GameError('Unknown action');
  }
  g.v++;
}

function discard(g, seat, cards) {
  if (g.phase !== 'discard') throw new GameError('Not time to discard');
  const p = g.players[seat];
  if (p.discarded) throw new GameError('Already discarded');
  if (!Array.isArray(cards) || cards.length !== 2 || cards[0] === cards[1] || !cards.every((c) => p.hand.includes(c)))
    throw new GameError('Choose two cards from your hand');
  p.hand = p.hand.filter((c) => !cards.includes(c));
  p.kept = [...p.hand];
  g.crib.push(...cards);
  p.discarded = true;

  if (!g.players.every((x) => x.discarded)) return;

  g.starter = g.deck.pop();
  if (rank(g.starter) === 11) g.heels = g.dealer;
  g.peg = { count: 0, seq: [], prevSeq: [], turn: 1 - g.dealer, last: null, passed: [false, false], log: [] };
  if (rank(g.starter) === 11 && addScore(g, g.dealer, 2, `His heels (${cardLabel(g.starter)} cut) for 2`)) return;
  g.phase = 'pegging';
  advance(g);
}

const canPlay = (g, seat) => g.players[seat].hand.some((c) => g.peg.count + value(c) <= 31);

function resetCount(g) {
  const pg = g.peg;
  pg.prevSeq = pg.seq;
  pg.seq = [];
  pg.count = 0;
  pg.passed = [false, false];
  pg.turn = 1 - pg.last; // the player who did not play last leads
  pegLog(g, { reset: 1 });
}

function play(g, seat, card) {
  if (g.phase !== 'pegging') throw new GameError('Not time to play');
  const pg = g.peg;
  const p = g.players[seat];
  if (pg.turn !== seat) throw new GameError("It's not your turn");
  if (!p.hand.includes(card)) throw new GameError("That card isn't in your hand");
  if (pg.count + value(card) > 31) throw new GameError('That would go over 31');

  p.hand = p.hand.filter((c) => c !== card);
  pg.count += value(card);
  pg.seq.push({ seat, card });
  pg.last = seat;

  const items = scorePegging(pg.seq.map((x) => x.card));
  const pts = items.reduce((a, i) => a + i.points, 0);
  pegLog(g, { s: seat, c: card, n: pg.count, ...(pts ? { p: pts, t: items.map((i) => i.label).join(' + ') } : {}) });
  if (pts) fact(g, { k: 'peg', s: seat, p: pts });
  if (pts && addScore(g, seat, pts, `${items.map((i) => i.label).join(' + ')} for ${pts}`)) return;

  if (pg.count === 31) resetCount(g);
  else pg.turn = 1 - seat;
  advance(g);
}

// Resolve "go"s, last card and end of pegging until someone must make a choice.
function advance(g) {
  const pg = g.peg;
  for (let guard = 0; guard < 50; guard++) {
    if (g.phase !== 'pegging') return;
    if (g.players.every((p) => p.hand.length === 0)) {
      if (pg.count > 0) {
        pegLog(g, { s: pg.last, p: 1, t: 'Last card' });
        fact(g, { k: 'peg', s: pg.last, p: 1 });
        if (addScore(g, pg.last, 1, 'Last card for 1')) return;
      }
      if (pg.seq.length) { pg.prevSeq = pg.seq; pg.seq = []; pg.count = 0; }
      return show(g);
    }
    const t = pg.turn;
    const o = 1 - t;
    if (canPlay(g, t)) return;
    if (!pg.passed[t]) {
      pg.passed[t] = true;
      if (g.players[t].hand.length) {
        event(g, t, 'Go');
        pegLog(g, { s: t, go: 1 });
      }
    }
    if (canPlay(g, o)) {
      pg.turn = o;
      continue;
    }
    // Nobody can play: point for the go, then a new count.
    pegLog(g, { s: pg.last, p: 1, t: 'Go' });
    fact(g, { k: 'peg', s: pg.last, p: 1 });
    if (addScore(g, pg.last, 1, 'Go for 1')) return;
    resetCount(g);
  }
  throw new Error('pegging did not settle');
}

function pegLog(g, entry) {
  (g.peg.log ??= []).push(entry);
}

function handParts(g) {
  const d = g.dealer;
  const pone = 1 - d;
  return [
    { seat: pone, cards: g.players[pone].kept, crib: false },
    { seat: d, cards: g.players[d].kept, crib: false },
    { seat: d, cards: g.crib, crib: true },
  ].map((o) => {
    const r = scoreHand(o.cards, g.starter, o.crib);
    return { ...o, items: r.items, total: r.total };
  });
}

function archive(g, parts) {
  const h = (g.history ??= []);
  h.push({
    handNo: g.handNo,
    gameNo: g.gameNo,
    dealer: g.dealer,
    starter: g.starter,
    heels: g.heels,
    parts,
    peg: g.peg?.log ?? [],
    scores: g.players.map((p) => p.score),
    t: Date.now(),
  });
  if (h.length > MAX_HISTORY) h.splice(0, h.length - MAX_HISTORY);
  for (const p of parts) fact(g, { k: 'hand', s: p.seat, crib: p.crib, total: p.total, cards: p.cards, starter: g.starter, counted: p.counted !== false });
}

function show(g) {
  g.inShow = true;
  const parts = handParts(g);
  const s = { handNo: g.handNo, starter: g.starter, dealer: g.dealer, parts };
  g.lastShow = s;
  let won = false;
  for (const part of parts) {
    if (won) { part.counted = false; continue; }
    part.counted = true;
    won = addScore(g, part.seat, part.total, `${part.crib ? 'Crib' : 'Hand'} for ${part.total}`);
  }
  // Scores after the show belong in the archive, so record it after counting.
  archive(g, parts);
  g.inShow = false;
  if (won) return;
  g.dealer = 1 - g.dealer;
  deal(g);
}

export function react(g, seat, emoji) {
  if (!REACTIONS.includes(emoji)) throw new GameError('Unknown reaction');
  event(g, seat, emoji, 0, 'react');
  g.v++;
}

/** Hand history for one seat. Only finished hands are listed, so nothing secret leaks. */
export function history(g) {
  return [...(g.history ?? [])].reverse();
}

function rematch(g) {
  if (g.phase !== 'gameover') throw new GameError('The game is still in progress');
  event(g, null, `New game: ${g.players[1 - g.winner].name} deals first.`);
  startGame(g, 1 - g.winner); // loser deals first
}

export function isMyMove(g, seat) {
  if (g.phase === 'discard') return !g.players[seat].discarded;
  if (g.phase === 'pegging') return g.peg.turn === seat;
  return false;
}

/** The game as seen by one seat: no hidden information leaks. */
export function view(g, seat, connected = [false, false]) {
  const me = g.players[seat];
  return {
    id: g.id,
    v: g.v,
    phase: g.phase,
    me: seat,
    dealer: g.dealer,
    handNo: g.handNo,
    gameNo: g.gameNo,
    wins: g.wins,
    players: g.players.map((p, i) =>
      p && { name: p.name, score: p.score, prev: p.prev, handCount: p.hand.length, discarded: p.discarded, connected: connected[i], ...(p.uid === 'cpu' ? { cpu: g.cpu } : {}) }
    ),
    hand: me.hand,
    kept: me.kept,
    cribCount: g.crib.length,
    starter: g.starter,
    peg: g.peg && { count: g.peg.count, seq: g.peg.seq, prevSeq: g.peg.prevSeq, turn: g.peg.turn, passed: g.peg.passed },
    lastShow: g.lastShow,
    winner: g.winner,
    skunk: g.skunk,
    events: g.events.slice(-30),
  };
}

export function summary(g, seat) {
  const opp = g.players[1 - seat];
  return {
    id: g.id,
    phase: g.phase,
    opponent: opp?.name ?? null,
    myScore: g.players[seat].score,
    oppScore: opp?.score ?? 0,
    yourMove: isMyMove(g, seat),
    won: g.phase === 'gameover' ? g.winner === seat : null,
    wins: [g.wins[seat], g.wins[1 - seat]],
    updated: g.updated,
  };
}
