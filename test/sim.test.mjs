import * as sim from '../server/sim.mjs';
import { makeBot } from '../server/bot.mjs';
const mk = (cls, price, coin) => ({ cls, coin, price, stats: sim.cardStats(cls, price) });
function deck(prices, classes = ['knight', 'archer', 'swarm', 'fireball']) {
  return classes.map((c, i) => mk(c, prices[i], 'cg:c' + i + '_' + prices[i]));
}
function play(d0, d1, seed, mode = 'capture') {
  const st = sim.createMatch({ cards: [d0, d1], mode });
  const bots = [makeBot(0, seed), makeBot(1, seed + 7)];
  const inputs = [];
  while (!st.over) {
    for (const s of [0, 1]) { const inp = bots[s](st); if (inp && !sim.queueInput(st, s, inp)) inputs.push({ tick: st.tick, side: s, card: inp.card, x: Math.round(inp.x * 100) / 100, y: Math.round(inp.y * 100) / 100 }); }
    sim.step(st);
  }
  return { st, inputs };
}
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };
// 1. determinism: replay reproduces result
const g = play(deck([52000, 66, 0.000002, 0.14]), deck([0.2, 3600, 1, 700]), 1);
const inputs = g.inputs.map(i => ({ ...i, x: i.x, y: i.y }));
const r = sim.replay({ cards: g.st.cards, mode: g.st.mode, budget: null, inputs, finalTick: g.st.tick });
console.log('match:', g.st.reason, 'winner', g.st.winner, 'tick', g.st.tick, 'bases', g.st.bases.map(b => Math.round(b.hp)), 'inputs', inputs.length, 'loot events?');
console.log('replay:', r);
ok(r.winner === g.st.winner && r.finalTick === g.st.tick, 'replay mismatch');
// 2. stat sanity
for (const [n, p] of [['BTC', 52380], ['SPYx', 737], ['SOL', 66], ['WIF', 0.14], ['BONK', 0.00000203]]) {
  const s = sim.cardStats('knight', p); console.log(n.padEnd(5), 'knight every', (s.intervalTicks / 20).toFixed(2) + 's', 'hit', s.dmg);
}
// 3. balance: same classes, high-price deck vs low-price deck, 60 games
let w = [0, 0, 0];
for (let i = 0; i < 60; i++) {
  const hi = deck([50000, 50000, 50000, 50000]), lo = deck([0.00001, 0.00001, 0.00001, 0.00001]);
  const flip = i % 2;
  const { st } = play(flip ? lo : hi, flip ? hi : lo, 100 + i);
  const hiSide = flip ? 1 : 0;
  w[st.winner === null ? 2 : st.winner === hiSide ? 0 : 1]++;
}
console.log('high-price deck wins', w[0], 'low-price wins', w[1], 'draws', w[2]);
// 4. timing
const t0 = Date.now(); for (let i = 0; i < 10; i++) play(deck([52000, 66, 0.000002, 0.14]), deck([0.2, 3600, 1, 700], ['golem', 'mage', 'swarm', 'knight']), 500 + i);
console.log('10 full matches in', Date.now() - t0, 'ms');
console.log(fails ? `${fails} FAILED` : 'ALL OK');
process.exit(fails ? 1 : 0);
