// Server-side card helpers: the shuffled deck and labels. Scoring lives in public/scoring.js
// so the browser can use the exact same code (for the scoring guide).
import { randomInt } from 'node:crypto';
import { rank, suit } from '../public/scoring.js';
export { rank, suit, value, scoreHand, scorePegging } from '../public/scoring.js';

export const SUITS = ['S', 'H', 'D', 'C'];
const RANK_LABELS = [null, 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUIT_SYMBOLS = { S: '♠', H: '♥', D: '♦', C: '♣' };

export const cardLabel = (c) => RANK_LABELS[rank(c)] + SUIT_SYMBOLS[suit(c)];

export function newDeck() {
  const d = [];
  for (const s of SUITS) for (let r = 1; r <= 13; r++) d.push(`${r}${s}`);
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

