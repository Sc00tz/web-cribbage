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

// ---------- accounts era ----------
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createECDH } from 'node:crypto';
import * as Bot from '../server/bot.js';
import * as Stats from '../server/stats.js';
import { Users } from '../server/users.js';
import { encrypt, validSubscription } from '../server/push.js';

function playOut(g, chooser) {
  let steps = 0;
  while (g.phase !== 'gameover') {
    assert.ok(++steps < 5000);
    const seat = [0, 1].find((s) => Game.isMyMove(g, s));
    const p = g.players[seat];
    if (g.phase === 'discard') Game.applyAction(g, seat, { type: 'discard', cards: chooser.discard(p.hand, g.dealer === seat, seat) });
    else Game.applyAction(g, seat, { type: 'play', card: chooser.play(p.hand, g.peg.count, g.peg.seq.map((x) => x.card), seat) });
  }
}

test('computer players make legal moves at every level', () => {
  for (const level of Object.keys(Bot.LEVELS)) {
    for (let n = 0; n < 15; n++) {
      const g = Game.createGame('T', 'A', 'a');
      Game.joinGame(g, 'B', 'b');
      playOut(g, { discard: (h, d) => Bot.chooseDiscard(h, d, level), play: (h, c, s) => Bot.choosePlay(h, c, s, level) });
      assert.equal(g.players[g.winner].score, 121);
    }
  }
});

test('hard computer beats random play', () => {
  let wins = 0;
  for (let n = 0; n < 40; n++) {
    const g = Game.createGame('T', 'A', 'a');
    Game.joinGame(g, 'B', 'b');
    playOut(g, {
      discard: (h, d, seat) => (seat === 0 ? Bot.chooseDiscard(h, d, 'hard') : h.slice(0, 2)),
      play: (h, c, s, seat) => (seat === 0 ? Bot.choosePlay(h, c, s, 'hard') : h.find((x) => c + value(x) <= 31)),
    });
    if (g.winner === 0) wins++;
  }
  assert.ok(wins >= 28, `hard won only ${wins}/40`);
});

function tmpUsers() {
  return new Users(fs.mkdtempSync(path.join(os.tmpdir(), 'crib-')));
}

test('accounts: passwords, sessions, link codes, invites', async () => {
  const users = tmpUsers();
  const u = await users.create({ username: 'Travis', password: 'secret123', name: 'Travis' });
  assert.equal(u.username, 'travis');
  await assert.rejects(users.create({ username: 'travis', password: 'secret123' }), /taken/);
  await assert.rejects(users.create({ username: 'x', password: 'secret123' }), /Usernames/);
  await assert.rejects(users.create({ username: 'sam', password: '123' }), /6 characters/);
  assert.equal((await users.verify('TRAVIS', 'secret123')).id, u.id);
  await assert.rejects(users.verify('travis', 'nope'), /Wrong/);
  await assert.rejects(users.verify('nobody', 'secret123'), /Wrong/);
  assert.ok(!JSON.stringify(u).includes('secret123'), 'password stored hashed');

  const t = users.startSession(u);
  assert.equal(users.session(t).user.id, u.id);
  assert.equal(users.session(`${t}x`), null);
  assert.ok(!fs.readFileSync(users.sfile, 'utf8').includes(t), 'session tokens stored hashed');
  const t2 = users.startSession(u);
  users.endOtherSessions(u, t2);
  assert.equal(users.session(t), null);
  assert.ok(users.session(t2));

  const { code } = users.newLink(u);
  assert.match(code, /^\d{6}$/);
  assert.equal(users.redeemLink(code).id, u.id);
  assert.throws(() => users.redeemLink(code), /didn't work/, 'link codes are single use');

  const inv = users.newInvite(u);
  assert.ok(users.invite(inv.code.toLowerCase()));
  users.useInvite(inv.code);
  assert.equal(users.invite(inv.code), null);

  users.update(u, { prefs: { big: 1, felt: 'blue', back: '../../etc', evil: 1 }, status: 'away' });
  assert.equal(u.prefs.big, true);
  assert.equal(u.prefs.felt, 'blue');
  assert.equal(u.prefs.back, 'damask-blue', 'unknown card back ignored');
  assert.ok(!('evil' in u.prefs));
  assert.equal(u.status.key, 'away');
  assert.throws(() => users.update(u, { status: 'hacked' }));
});

test('stats: skunks counted separately, hands and pegging tallied', async () => {
  const users = tmpUsers();
  const a = await users.create({ username: 'aaa', password: 'secret123' });
  const b = await users.create({ username: 'bbb', password: 'secret123' });
  let games = 0, skunks = 0;
  for (let n = 0; n < 30; n++) {
    const g = Game.createGame('T', 'A', a.id);
    Game.joinGame(g, 'B', b.id);
    let steps = 0;
    while (g.phase !== 'gameover') {
      assert.ok(++steps < 5000);
      const seat = [0, 1].find((s) => Game.isMyMove(g, s));
      const p = g.players[seat];
      // Seat 0 plays well, seat 1 badly, so skunks happen.
      if (g.phase === 'discard') Game.applyAction(g, seat, { type: 'discard', cards: seat === 0 ? Bot.chooseDiscard(p.hand, g.dealer === 0, 'normal') : p.hand.slice(0, 2) });
      else Game.applyAction(g, seat, { type: 'play', card: seat === 0 ? Bot.choosePlay(p.hand, g.peg.count, g.peg.seq.map((x) => x.card), 'normal') : p.hand.find((c) => g.peg.count + value(c) <= 31) });
      Stats.record(users, g);
    }
    games++;
    if (g.skunk) skunks++;
  }
  const va = a.stats.vs[b.id], vb = b.stats.vs[a.id];
  assert.equal(va.games, games);
  assert.equal(va.wins + va.losses, games, 'a skunk is still one game');
  assert.equal(va.wins, vb.losses);
  assert.equal(va.skunks + va.dskunks + vb.skunks + vb.dskunks, skunks);
  assert.equal(va.skunks, vb.skunked);
  assert.equal(va.dskunks, vb.dskunked);
  assert.ok(a.stats.hands > 0 && a.stats.handPts > 0 && a.stats.pegPts > 0 && a.stats.best.pts > 0);
});

test('stats: games from before accounts are counted once both seats are claimed', async () => {
  const users = tmpUsers();
  const a = await users.create({ username: 'aaa', password: 'secret123' });
  const b = await users.create({ username: 'bbb', password: 'secret123' });
  const g = Game.createGame('T', 'A', null);
  Game.joinGame(g, 'B', null);
  playOut(g, { discard: (h) => h.slice(0, 2), play: (h, c) => h.find((x) => c + value(x) <= 31) });
  assert.equal(Stats.record(users, g), false);
  g.players[0].uid = a.id;
  Stats.record(users, g);
  assert.equal(a.stats, null, 'not counted with one seat claimed');
  g.players[1].uid = b.id;
  Stats.record(users, g);
  assert.equal(a.stats.vs[b.id].games, 1);
  assert.equal(a.stats.hands, g.history.filter((h) => h.parts.find((p) => p.seat === 0 && !p.crib).counted).length);
  Stats.record(users, g);
  assert.equal(a.stats.vs[b.id].games, 1, 'not counted twice');
});

test('push: encryption matches RFC 8291, subscriptions are checked', () => {
  const b = (s) => Buffer.from(s, 'base64url');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
  const out = encrypt('When I grow up, I want to be a watermelon', b('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), b('BTBZMqHH6r4Tts7J_aSIgg'), { salt: b('DGv6ra1nlYgDCS1FRnbzlw'), ecdh });
  assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  assert.ok(validSubscription({ endpoint: 'https://web.push.apple.com/abc', keys }));
  assert.ok(validSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }));
  assert.equal(validSubscription({ endpoint: 'http://fcm.googleapis.com/x', keys }), null, 'https only');
  assert.equal(validSubscription({ endpoint: 'https://192.168.1.1/admin', keys }), null, 'no arbitrary hosts');
  assert.equal(validSubscription({ endpoint: 'https://web.push.apple.com.evil.net/x', keys }), null);
  assert.equal(validSubscription({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'AAAA', auth: keys.auth } }), null);
});
