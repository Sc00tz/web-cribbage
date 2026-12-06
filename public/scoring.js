// Pure cribbage scoring, shared by the server and the browser (no Node APIs here).
// Cards are strings: rank (1-13) + suit letter, e.g. "1S" = A♠, "10H", "11D" = J♦, "13C" = K♣.
export const rank = (c) => parseInt(c, 10);
export const suit = (c) => c[c.length - 1];
export const value = (c) => Math.min(rank(c), 10);

function isRun(cards) {
  const r = cards.map(rank).sort((a, b) => a - b);
  for (let i = 1; i < r.length; i++) if (r[i] !== r[i - 1] + 1) return false;
  return true;
}

function popcount(m) {
  let n = 0;
  while (m) { n += m & 1; m >>= 1; }
  return n;
}

/**
 * Score a 4-card hand (or crib) with the starter.
 * Returns { total, items: [{ kind, cards, points }] } in traditional counting order.
 */
export function scoreHand(hand, starter, isCrib = false) {
  const all = [...hand, starter];
  const n = all.length;
  const items = [];
  const pick = (m) => all.filter((_, i) => m & (1 << i));

  // Fifteens
  for (let m = 1; m < 1 << n; m++) {
    const cs = pick(m);
    if (cs.reduce((a, c) => a + value(c), 0) === 15) items.push({ kind: 'fifteen', cards: cs, points: 2 });
  }

  // Pairs
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      if (rank(all[i]) === rank(all[j])) items.push({ kind: 'pair', cards: [all[i], all[j]], points: 2 });

  // Runs: longest length only, every distinct combination counts
  for (let len = n; len >= 3; len--) {
    const runs = [];
    for (let m = 1; m < 1 << n; m++) if (popcount(m) === len && isRun(pick(m))) runs.push(pick(m));
    if (runs.length) {
      for (const cs of runs) items.push({ kind: 'run', cards: cs, points: len });
      break;
    }
  }

  // Flush
  const s0 = suit(hand[0]);
  if (hand.every((c) => suit(c) === s0)) {
    if (suit(starter) === s0) items.push({ kind: 'flush', cards: all, points: 5 });
    else if (!isCrib) items.push({ kind: 'flush', cards: [...hand], points: 4 });
  }

  // His nobs
  for (const c of hand)
    if (rank(c) === 11 && suit(c) === suit(starter)) items.push({ kind: 'nobs', cards: [c, starter], points: 1 });

  return { items, total: items.reduce((a, it) => a + it.points, 0) };
}

/**
 * Score the card just played during pegging. `seq` is the cards in the current count
 * (oldest first, the newest last). Returns [{ kind, label, points }].
 */
export function scorePegging(seq) {
  const items = [];
  const count = seq.reduce((a, c) => a + value(c), 0);
  if (count === 15) items.push({ kind: 'fifteen', label: 'Fifteen', points: 2 });
  if (count === 31) items.push({ kind: 'thirtyone', label: 'Thirty-one', points: 2 });

  const last = rank(seq[seq.length - 1]);
  let k = 1;
  while (k < seq.length && rank(seq[seq.length - 1 - k]) === last) k++;
  if (k === 2) items.push({ kind: 'pair', label: 'Pair', points: 2 });
  if (k === 3) items.push({ kind: 'pair', label: 'Pair royal', points: 6 });
  if (k === 4) items.push({ kind: 'pair', label: 'Double pair royal', points: 12 });

  for (let len = seq.length; len >= 3; len--) {
    if (isRun(seq.slice(-len))) {
      items.push({ kind: 'run', label: `Run of ${len}`, points: len });
      break;
    }
  }
  return items;
}
