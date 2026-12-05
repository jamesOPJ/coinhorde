// Mono-class armies (4 coins at the same price) fight each other; prints each class's overall win rate.
import * as sim from '../server/sim.mjs';
import { makeBot } from '../server/bot.mjs';
const price = Number(process.argv[2] || 1);
const mk = (cls, i) => ({ cls, coin: 'cg:c' + i, price, stats: sim.cardStats(cls, price) });
const CL = ['knight', 'archer', 'mage', 'golem', 'swarm'];
const deck = cls => [0, 1, 2, 3].map(i => mk(cls, i));
const score = Object.fromEntries(CL.map(c => [c, [0, 0]]));
const rows = [];
for (let a = 0; a < CL.length; a++) for (let b = a + 1; b < CL.length; b++) {
  let wa = 0, wb = 0;
  for (let i = 0; i < 16; i++) {
    const flip = i % 2, d0 = flip ? deck(CL[b]) : deck(CL[a]), d1 = flip ? deck(CL[a]) : deck(CL[b]);
    const st = sim.createMatch({ cards: [d0, d1], mode: 'capture' });
    const bots = [makeBot(0, 50 + i), makeBot(1, 70 + i)];
    while (!st.over) { for (const s of [0, 1]) { const x = bots[s](st); if (x) sim.queueInput(st, s, x); } sim.step(st); }
    if (st.winner === null) continue;
    const aWon = (st.winner === 0) !== !!flip; if (aWon) wa++; else wb++;
  }
  score[CL[a]][0] += wa; score[CL[a]][1] += wa + wb; score[CL[b]][0] += wb; score[CL[b]][1] += wa + wb;
  rows.push(`${CL[a]} ${wa}:${wb} ${CL[b]}`);
}
console.log(`price $${price}:`, rows.join(' | '));
console.log('overall win%:', CL.map(c => `${c} ${Math.round(100 * score[c][0] / Math.max(1, score[c][1]))}%`).join('  '));
