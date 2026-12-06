import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreHand, scorePegging, value } from '../server/cribbage.js';
import * as Game from '../server/game.js';

const hand = (h, s, crib) => scoreHand(h, s, crib).total;

test('classic hands', () => {
  assert.equal(hand(['5S', '5H', '5D', '11C'], '5C'), 29, 'perfect 29');
  assert.equal(hand(['5S', '5H', '5D', '5C'], '11H'), 28);
  assert.equal(hand(['3S', '3H', '4D', '4C'], '5S'), 20, 'double double run');
  assert.equal(hand(['2S', '4H', '6D', '8C'], '13S'), 0, 'nineteen');
  assert.equal(hand(['4S', '5H', '6D', '6C'], '1S'), 2 * 2 + 2 + 3 * 2, '15s, pair, double run');
  assert.equal(hand(['7H', '8H', '9H', '13H'], '2C'), 2 + 3 + 4, '15, run, 4-flush');
  assert.equal(hand(['7H', '8H', '9H', '13H'], '2C', true), 2 + 3, 'no 4-card flush in crib');
  assert.equal(hand(['7H', '8H', '9H', '13H'], '2H', true), 2 + 3 + 5, '5-card flush in crib');
  assert.equal(hand(['11D', '2C', '4S', '9H'], '13D'), 1 + 2, 'nobs + one 15 (2+4+9)');
  assert.equal(hand(['1S', '2H', '3D', '4C'], '5S'), 2 + 5, 'run of 5 + fifteen');
});

test('pegging', () => {
  const peg = (seq) => scorePegging(seq).reduce((a, i) => a + i.points, 0);
  assert.equal(peg(['5S', '13H']), 2);
  assert.equal(peg(['7S', '7H']), 2);
  assert.equal(peg(['7S', '7H', '7D']), 6);
  assert.equal(peg(['2S', '2H', '2D', '2C']), 12);
  assert.equal(peg(['4S', '6H', '5D']), 2 + 3, 'fifteen and run');
  assert.equal(peg(['3S', '4H', '6D', '5C']), 4);
  assert.equal(peg(['4S', '5H', '4D']), 0);
  assert.equal(peg(['10S', '10H', '11D', '1C']), 2, 'thirty-one, no pair (10 and J differ)');
});

test('random games play to completion with consistent state', () => {
  for (let n = 0; n < 300; n++) {
    const g = Game.createGame('T', 'A', 'ta');
    Game.joinGame(g, 'B', 'tb');
    let steps = 0;
    while (g.phase !== 'gameover') {
      assert.ok(++steps < 5000, 'game should end');
      const seat = [0, 1].find((s) => Game.isMyMove(g, s));
      assert.notEqual(seat, undefined, `someone must be able to move in ${g.phase}`);
      const p = g.players[seat];
      if (g.phase === 'discard') {
        assert.equal(p.hand.length, 6);
        const h = [...p.hand].sort(() => Math.random() - 0.5);
        Game.applyAction(g, seat, { type: 'discard', cards: h.slice(0, 2) });
      } else {
        const ok = p.hand.filter((c) => g.peg.count + value(c) <= 31);
        assert.ok(ok.length, 'player on turn must have a legal card');
        assert.throws(() => Game.applyAction(g, 1 - seat, { type: 'play', card: g.players[1 - seat].hand[0] }));
        Game.applyAction(g, seat, { type: 'play', card: ok[Math.floor(Math.random() * ok.length)] });
        if (g.phase === 'pegging') assert.ok(g.peg.count <= 31);
      }
      for (const pl of g.players) assert.ok(pl.score <= 121 && pl.prev <= pl.score);
    }
    assert.equal(g.players[g.winner].score, 121);
    assert.equal(g.history.length, g.handNo, 'every hand is archived exactly once');
    assert.deepEqual(g.history.map((h) => h.handNo), Array.from({ length: g.handNo }, (_, i) => i + 1));
    const lastHand = g.history.at(-1);
    assert.deepEqual(lastHand.scores, g.players.map((p) => p.score), 'archive has the final scores');
    assert.equal(g.lastShow.handNo, g.handNo, 'final hands are revealed even when the game ends mid-hand');
    for (const h of g.history) {
      assert.equal(h.parts.length, 3);
      const played = h.peg.filter((e) => e.c).length;
      if (h.parts.every((x) => x.counted)) assert.equal(played, 8, 'all eight cards pegged before the show');
    }
    assert.ok(g.players[1 - g.winner].score < 121);
    const winner = g.winner;
    Game.applyAction(g, 0, { type: 'rematch' });
    assert.equal(g.phase, 'discard');
    assert.equal(g.dealer, 1 - winner, 'loser deals the next game');
  }
});

test('views hide the opponent hand', () => {
  const g = Game.createGame('T', 'A', 'ta');
  Game.joinGame(g, 'B', 'tb');
  const v = JSON.stringify(Game.view(g, 0));
  for (const c of g.players[1].hand) assert.ok(!v.includes(`"${c}"`), `${c} leaked`);
  assert.ok(!v.includes('"tb"') && !v.includes('"ta"'), 'tokens leaked');
});

test('reactions', () => {
  const g = Game.createGame('T', 'A', 'ta');
  Game.joinGame(g, 'B', 'tb');
  const v0 = g.v;
  Game.react(g, 1, '🔥');
  assert.equal(g.events.at(-1).kind, 'react');
  assert.equal(g.events.at(-1).text, '🔥');
  assert.ok(g.v > v0);
  assert.throws(() => Game.react(g, 0, '<script>'));
});
