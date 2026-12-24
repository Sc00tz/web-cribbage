// The computer opponent. Three levels:
//   easy:   keeps a decent-looking hand and often plays a random card
//   normal: keeps the hand with the best average score over every possible starter
//   hard:   also weighs what the discards are worth to the crib, and pegs defensively
import { randomInt } from 'node:crypto';
import { scoreHand, scorePegging, value, rank, suit } from './cribbage.js';

export const LEVELS = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };
const FULL_DECK = [];
for (const s of 'SHDC') for (let r = 1; r <= 13; r++) FULL_DECK.push(`${r}${s}`);

const rand = (n) => randomInt(n);
const pick = (a) => a[rand(a.length)];

function* pairs(hand) {
  for (let i = 0; i < hand.length; i++) for (let j = i + 1; j < hand.length; j++) yield [hand[i], hand[j]];
}

/** Average hand score over every starter that could still be cut. */
function expectedHand(keep, unseen) {
  let sum = 0;
  for (const s of unseen) sum += scoreHand(keep, s, false).total;
  return sum / unseen.length;
}

/** Estimated crib value of two discards, by sampling the other two crib cards and the starter. */
function expectedCrib(discards, unseen, samples = 90) {
  let sum = 0;
  for (let n = 0; n < samples; n++) {
    const a = rand(unseen.length);
    let b = rand(unseen.length - 1); if (b >= a) b++;
    let c; do c = rand(unseen.length); while (c === a || c === b);
    sum += scoreHand([...discards, unseen[a], unseen[b]], unseen[c], true).total;
  }
  return sum / samples;
}

export function chooseDiscard(hand, isDealer, level = 'normal') {
  const unseen = FULL_DECK.filter((c) => !hand.includes(c));
  const options = [];
  for (const d of pairs(hand)) {
    const keep = hand.filter((c) => !d.includes(c));
    let score;
    if (level === 'easy') score = scoreHand(keep.slice(0, 3), keep[3], false).total + Math.random() * 6; // no foresight, lots of noise
    else {
      score = expectedHand(keep, unseen);
      if (level === 'hard') score += (isDealer ? 1 : -1) * expectedCrib(d, unseen);
      else score += (isDealer ? 1 : -1) * quickCrib(d);
    }
    options.push({ d, score });
  }
  options.sort((a, b) => b.score - a.score);
  return options[0].d;
}

// A rough crib value: what the two cards score together, plus a little for fives and near-runs.
function quickCrib([a, b]) {
  let v = 0;
  if (value(a) + value(b) === 15) v += 2;
  if (rank(a) === rank(b)) v += 2;
  if (Math.abs(rank(a) - rank(b)) === 1) v += 1;
  if (rank(a) === 5) v += 1.5;
  if (rank(b) === 5) v += 1.5;
  if (suit(a) === suit(b)) v += 0.3;
  return v;
}

/**
 * Picks a card to play. `seq` is the cards played in the current count, oldest first.
 * Returns null when nothing can be played (the engine calls the go itself).
 */
export function choosePlay(hand, count, seq, level = 'normal') {
  const legal = hand.filter((c) => count + value(c) <= 31);
  if (!legal.length) return null;
  if (legal.length === 1) return legal[0];
  const pts = (c) => scorePegging([...seq, c]).reduce((a, i) => a + i.points, 0);

  if (level === 'easy') {
    const best = legal.reduce((a, c) => (pts(c) > pts(a) ? c : a));
    return pts(best) > 0 && Math.random() < 0.6 ? best : pick(legal);
  }

  let bestCard = null;
  let bestScore = -Infinity;
  for (const c of legal) {
    const n = count + value(c);
    let s = pts(c) * 10;
    if (level === 'hard') {
      // Don't hand the opponent an easy 15 or 31 (ten-value cards are the most common).
      if (n === 5 || n === 21) s -= 7;
      if (n > 5 && n < 15) s -= 2.5; // anything they hold could make 15
      if (n > 21 && n < 31) s -= 1.5;
      // Playing next to the last card invites a run; a card they might pair gives them 2.
      const last = seq.at(-1);
      if (last && Math.abs(rank(last) - rank(c)) === 1 && n < 29) s -= 1.5;
      if (seq.length === 0) {
        if (value(c) < 5) s += 3; // a low lead can't be made into 15
        if (rank(c) === 5) s -= 6;
        if (hand.some((x) => x !== c && rank(x) === rank(c))) s += 2; // lead from a pair: ready to make three of a kind
      }
    } else if (n === 5 || n === 21) s -= 4;
    // Tie-break: keep low cards for later, they're what squeezes in under 31.
    s += value(c) * 0.15;
    if (s > bestScore) { bestScore = s; bestCard = c; }
  }
  return bestCard;
}
