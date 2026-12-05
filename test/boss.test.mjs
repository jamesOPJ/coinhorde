// Daily boss: simulation determinism, then a raid through a running server (TEST_BASE, started by test/run.mjs).
import * as sim from '../server/sim.mjs';
import { makeRaider } from './raidbot.mjs';
import WebSocket from '../node_modules/ws/wrapper.mjs';
let fails = 0; const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) fails++; };

// 1. a whole raid in the simulation, then its replay gives the same result
const P = { btc: 90000, eth: 3000, sol: 140, bonk: 2e-5 };
const deck = [['knight', 'btc'], ['archer', 'eth'], ['golem', 'sol'], ['fireball', 'bonk']].map(([cls, c]) => ({ cls, coin: 'cg:' + c, stats: sim.cardStats(cls, P[c]) }));
const bossCfg = { coin: 'cg:bonk', price: 2e-5 };
const st = sim.createMatch({ cards: [deck, sim.bossCards(bossCfg.coin, bossCfg.price)], mode: 'boss', boss: bossCfg });
const bot = makeRaider(42), inputs = [];
let warned = 0, slammed = 0;
while (!st.over) { const i = bot(st); if (i && !sim.queueInput(st, 0, i)) inputs.push({ tick: st.tick, side: 0, ...i }); sim.step(st); for (const e of st.events) { if (e.k === 'warn') warned++; if (e.k === 'slam') slammed++; } }
const score = sim.bossScore(st), dealt = Object.values(st.boss.dealt).reduce((a, b) => a + b, 0);
ok(score > 0 && ['boss', 'base', 'time'].includes(st.reason), `raid ends (${st.reason}) with score ${score}`);
ok(warned > 0 && slammed > 0 && warned >= slammed, `slams are telegraphed first (${warned} warnings, ${slammed} slams)`);
ok(Math.abs(dealt - Math.min(sim.BOSS.hp, sim.BOSS.hp - st.bases[1].hp)) < 1, `damage by card adds up to the boss damage (${Math.round(dealt)})`);
const r = sim.replay({ cards: st.cards, mode: 'boss', budget: null, boss: bossCfg, inputs, finalTick: st.tick });
ok(r.score === score && r.finalTick === st.tick, 'replay gives the same score');
const pricey = sim.bossStats(90000), cheap = sim.bossStats(2e-5);
ok(pricey.slamEvery > cheap.slamEvery && pricey.slamR > cheap.slamR && pricey.knock > cheap.knock && pricey.armor > cheap.armor, 'pricey boss: slower, wider, harder slams; cheap boss: quick small ones');

// 2. through the server: start a raid, retreat after a few seconds, the score is kept and counted
const BASE = process.env.TEST_BASE;
if (BASE) {
  const b = await (await fetch(BASE + '/api/boss')).json();
  ok(b.boss && b.boss.price > 0 && b.boss.coin.startsWith('cg:'), `boss of the day: ${b.boss?.symbol} (${b.boss?.source}) at $${b.boss?.price}`);
  const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws'); const q = []; let waiter = null;
  ws.on('message', d => { const m = JSON.parse(d); if (waiter && waiter.f(m)) { const w = waiter; waiter = null; w.res(m); } else q.push(m); });
  const next = (f, ms = 60000) => { const i = q.findIndex(f); if (i >= 0) return Promise.resolve(q.splice(i, 1)[0]); return new Promise((res, rej) => { waiter = { f, res }; setTimeout(() => rej(new Error('timeout')), ms); }); };
  await new Promise(r => ws.on('open', r));
  ws.send(JSON.stringify({ t: 'hello' }));
  const play = [{ cls: 'knight', coin: 'cg:bitcoin' }, { cls: 'archer', coin: 'cg:solana' }, { cls: 'golem', coin: 'cg:ethereum' }, { cls: 'fireball', coin: 'cg:bitcoin' }];
  const raid = async (secs) => {
    ws.send(JSON.stringify({ t: 'play', vs: 'boss', deck: play }));
    const s = await next(m => m.t === 'start' || m.t === 'err');
    ws.send(JSON.stringify({ t: 'ready' }));
    await next(m => m.t === 'go');
    await new Promise(r => setTimeout(r, 3500));
    const t0 = Date.now();
    while (Date.now() - t0 < secs * 1000) { ws.send(JSON.stringify({ t: 'deploy', card: 3, x: 9, y: 4 })); ws.send(JSON.stringify({ t: 'deploy', card: 2, x: 9, y: 18 })); await new Promise(r => setTimeout(r, 1500)); }
    ws.send(JSON.stringify({ t: 'leave' }));
    return { s, end: await next(m => m.t === 'end') };
  };
  // a quick retreat (under 30 s) is not counted anywhere and leaves no replay
  const q1 = await raid(3);
  ok(q1.s.t === 'start' && q1.s.mode === 'boss' && q1.s.boss?.symbol === b.boss.symbol && q1.s.cards[1][0].price === b.boss.price, "raid starts against today's boss at the day's locked price");
  ok(q1.end.reason === 'retreat' && q1.end.raid?.short && !q1.end.replayId, 'a retreat under 30 s is not counted and leaves no replay');
  const b1 = await (await fetch(BASE + '/api/boss')).json();
  ok(b1.board.world.runs === 0, 'the quick retreat is not in the day totals');
  // a real raid: retreat after ~32 s of fighting, the damage counts
  const { end } = await raid(32);
  ok(end.reason === 'retreat' && end.raid && !end.raid.short && end.raid.dealt > 0 && end.raid.score === end.raid.dealt, `retreat keeps the damage: ${end.raid?.dealt}`);
  const rep = await (await fetch(BASE + '/api/replay/' + end.replayId)).json();
  ok(rep.boss?.price === b.boss.price && rep.result.score === end.raid.score, 'replay file carries the boss and the score');
  const v = sim.replay(rep);
  ok(v.score === rep.result.score && v.finalTick === rep.result.finalTick, 'the saved raid replays to the same score');
  await new Promise(r => setTimeout(r, 3200));
  const b2 = await (await fetch(BASE + '/api/boss')).json();
  ok(b2.board.world.runs === 1 && b2.board.legions.some(l => l.coin === 'cg:bitcoin' && l.dealt > 0), "world total and the BTC army's damage are counted (guests too)");
  ok(b2.board.top.length === 0, 'guests are not on the player leaderboard');
  ws.close();
}
console.log(fails ? `${fails} FAILED` : 'ALL OK');
process.exit(fails ? 1 : 0);
