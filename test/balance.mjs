import * as sim from '../server/sim.mjs';
import { makeBot } from '../server/bot.mjs';
const mk = (cls, price, i) => ({ cls, coin: 'cg:c' + i + '_' + price, price, stats: sim.cardStats(cls, price) });
function play(d0, d1, seed) {
  const st = sim.createMatch({ cards: [d0, d1], mode: 'capture' });
  const bots = [makeBot(0, seed), makeBot(1, seed + 7)];
  while (!st.over) { for (const s of [0, 1]) { const inp = bots[s](st); if (inp) sim.queueInput(st, s, inp); } sim.step(st); }
  return st.winner;
}
function versus(classes, pHi, pLo, n = 40) {
  let hi = 0, lo = 0;
  for (let i = 0; i < n; i++) {
    const H = classes.map((c, j) => mk(c, pHi, j)), L = classes.map((c, j) => mk(c, pLo, j));
    const flip = i % 2, w = play(flip ? L : H, flip ? H : L, 1000 + i);
    if (w === null) continue; if (w === (flip ? 1 : 0)) hi++; else lo++;
  }
  return `${hi}:${lo}`;
}
const sets = { mixed: ['knight', 'archer', 'swarm', 'fireball'], tank: ['golem', 'mage', 'archer', 'knight'], k4: ['knight', 'knight', 'knight', 'knight'], a4: ['archer', 'archer', 'archer', 'archer'], s4: ['swarm', 'swarm', 'swarm', 'swarm'], m4: ['mage', 'mage', 'mage', 'mage'] };
const out = [];
for (const [n, c] of Object.entries(sets)) out.push(`${n} ${versus(c, 50000, 0.00001)}  mid:${versus(c, 50000, 1, 20)}`);
console.log('high:low wins ->', out.join(' | '));
