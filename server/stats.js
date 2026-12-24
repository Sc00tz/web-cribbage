// Lifetime stats per account, built from the facts the game engine records.
// Skunks and double skunks are counted on their own; they don't count as extra games.

export function emptyStats() {
  return { vs: {}, hands: 0, handPts: 0, cribs: 0, cribPts: 0, pegPts: 0, zeros: 0, h29: 0, best: null, bestCrib: null };
}
const emptyVs = () => ({ games: 0, wins: 0, losses: 0, skunks: 0, dskunks: 0, skunked: 0, dskunked: 0, streak: 0, bestStreak: 0 });

/** Whose stats a seat's facts go to, and what the opponent is called in them. */
function keyFor(g, seat) {
  const p = g.players[seat];
  if (!p?.uid || p.uid === 'cpu') return null;
  const o = g.players[1 - seat];
  return { uid: p.uid, opp: o?.uid === 'cpu' ? `cpu:${g.cpu}` : o?.uid };
}

function applyOne(users, g, f) {
  if (f.k === 'game') {
    for (const seat of [0, 1]) {
      const k = keyFor(g, seat);
      const u = k?.opp && users.get(k.uid);
      if (!u) continue;
      const s = (u.stats ??= emptyStats());
      const v = (s.vs[k.opp] ??= emptyVs());
      v.games++;
      if (f.w === seat) {
        v.wins++;
        if (f.skunk === 1) v.skunks++;
        if (f.skunk === 2) v.dskunks++;
        v.streak = v.streak > 0 ? v.streak + 1 : 1;
      } else {
        v.losses++;
        if (f.skunk === 1) v.skunked++;
        if (f.skunk === 2) v.dskunked++;
        v.streak = v.streak < 0 ? v.streak - 1 : -1;
      }
      v.bestStreak = Math.max(v.bestStreak, v.streak);
    }
    return;
  }
  const k = keyFor(g, f.s);
  const u = k && users.get(k.uid);
  if (!u) return;
  const s = (u.stats ??= emptyStats());
  if (f.k === 'peg') s.pegPts += f.p;
  if (f.k === 'hand') {
    const rec = { pts: f.total, cards: f.cards, starter: f.starter, t: Date.now() };
    if (f.crib) {
      if (f.counted) { s.cribs++; s.cribPts += f.total; }
      if (!s.bestCrib || f.total > s.bestCrib.pts) s.bestCrib = rec;
    } else {
      if (f.counted) {
        s.hands++;
        s.handPts += f.total;
        if (f.total === 0) s.zeros++;
      }
      if (f.total === 29) s.h29++;
      if (!s.best || f.total > s.best.pts) s.best = rec;
    }
  }
}

/**
 * Adds a game's new facts to its players' stats. Returns true if any account changed.
 * Games from before accounts existed are counted once from their hand history, as soon as
 * both seats belong to accounts (only win totals are known for them, not skunks).
 */
export function record(users, g) {
  const facts = g.facts || [];
  delete g.facts;
  const owned = g.players.every((p) => p?.uid);
  if (!g.statsSeeded) {
    if (!owned) return false; // still in history; counted once both seats are claimed
    g.statsSeeded = true;
    seed(users, g);
    return true;
  }
  for (const f of facts) applyOne(users, g, f);
  return facts.length > 0;
}

function seed(users, g) {
  for (const h of g.history || []) {
    for (const p of h.parts) applyOne(users, g, { k: 'hand', s: p.seat, crib: p.crib, total: p.total, cards: p.cards, starter: h.starter, counted: p.counted !== false });
    for (const e of h.peg || []) if (e.p) applyOne(users, g, { k: 'peg', s: e.s, p: e.p });
  }
  for (const seat of [0, 1]) {
    const k = keyFor(g, seat);
    const u = k?.opp && users.get(k.uid);
    if (!u) continue;
    const v = ((u.stats ??= emptyStats()).vs[k.opp] ??= emptyVs());
    v.wins += g.wins[seat];
    v.losses += g.wins[1 - seat];
    v.games += g.wins[0] + g.wins[1];
  }
}
