// What happens with 4 identical cards? Each extreme deck plays 20 games vs the bot's mixed deck.
import * as sim from '../server/sim.mjs';
import { makeBot } from '../server/bot.mjs';
const P = { BTC: 51000, SOL: 64, WIF: 0.136, BONK: 0.000002 };
const mk = (cls, sym, i) => ({ cls, coin: 'cg:' + sym.toLowerCase() + i, symbol: sym, price: P[sym], stats: sim.cardStats(cls, P[sym]) });
const mixed = () => [mk('knight', 'BTC', 0), mk('archer', 'SOL', 1), mk('swarm', 'BONK', 2), mk('fireball', 'WIF', 3)];
// a player who only throws fireballs at the enemy castle whenever it can
function castleSniper(side) { return (st) => { if (st.energy[side] >= 400) { const b = sim.BASE_POS[1 - side]; return { card: 0, x: b.x, y: b.y }; } return null; }; }
function run(deck0, brain0, n = 20) {
  let w = 0, l = 0, d = 0, ticks = 0;
  for (let i = 0; i < n; i++) {
    const st = sim.createMatch({ cards: [deck0(), mixed()], mode: 'capture' });
    const b0 = brain0 ? brain0(0) : makeBot(0, 100 + i), b1 = makeBot(1, 900 + i);
    while (!st.over) { const a = b0(st); if (a) sim.queueInput(st, 0, a); const b = b1(st); if (b) sim.queueInput(st, 1, b); sim.step(st); }
    if (st.winner === 0) w++; else if (st.winner === 1) l++; else d++; ticks += st.tick;
  }
  return `win ${w}  lose ${l}  draw ${d}  (avg ${Math.round(ticks / n / 20)} s)`;
}
console.log('mixed deck (baseline)      ', run(mixed));
console.log('4x BTC knight              ', run(() => [0, 1, 2, 3].map(i => mk('knight', 'BTC', i))));
console.log('4x BONK swarm              ', run(() => [0, 1, 2, 3].map(i => mk('swarm', 'BONK', i))));
console.log('4x BTC golem               ', run(() => [0, 1, 2, 3].map(i => mk('golem', 'BTC', i))));
console.log('4x SOL archer              ', run(() => [0, 1, 2, 3].map(i => mk('archer', 'SOL', i))));
console.log('4x BTC fireball, castle only', run(() => [0, 1, 2, 3].map(i => mk('fireball', 'BTC', i)), castleSniper));
