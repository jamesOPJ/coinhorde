import * as sim from '../server/sim.mjs';
import { makeBot } from '../server/bot.mjs';
const mk = (cls, price, i) => ({ cls, coin: 'cg:c' + i + '_' + price, price, stats: sim.cardStats(cls, price) });
function play(d0, d1, seed) { const st = sim.createMatch({ cards: [d0, d1], mode: 'capture' }); const b = [makeBot(0, seed), makeBot(1, seed + 7)];
  while (!st.over) { for (const s of [0, 1]) { const i = b[s](st); if (i) sim.queueInput(st, s, i); } sim.step(st); } return st.winner; }
function vs(cl, pa, pb, n = 60) { let a = 0, b = 0; for (let i = 0; i < n; i++) { const A = cl.map((c, j) => mk(c, pa, j)), B = cl.map((c, j) => mk(c, pb, j)); const f = i % 2, w = play(f ? B : A, f ? A : B, 2000 + i); if (w === null) continue; if (w === (f ? 1 : 0)) a++; else b++; } return a + ':' + b; }
const sets = { mixed: ['knight', 'archer', 'swarm', 'fireball'], tank: ['golem', 'mage', 'archer', 'knight'], rush: ['swarm', 'archer', 'knight', 'mage'] };
for (const [n, c] of Object.entries(sets)) console.log(n.padEnd(6), 'high:low', vs(c, 50000, 0.00001), ' high:mid', vs(c, 50000, 1), ' mid:low', vs(c, 1, 0.00001));
