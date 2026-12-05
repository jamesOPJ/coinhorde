// Coinhorde battle simulation. Runs on the server (authoritative) and in the
// browser (replay verification). Deterministic: only + - * / and Math.sqrt
// inside the tick loop; anything that needs log/pow (coin stats) is computed
// once when prices are locked and stored with the match.

export const TICK_HZ = 20;
export const MATCH_TICKS = 180 * TICK_HZ;          // 3 minutes
export const DOUBLE_ENERGY_TICK = 120 * TICK_HZ;    // last 60 s: energy x2
export const ARENA = { w: 18, h: 32, mid: 16 };
export const ENERGY = { max: 1000, start: 500, regen: 2 }; // hundredths per tick: 1 energy / 2.5 s
export const DEPLOY_TICKS = 20;                     // units stand still for 1 s after landing
export const SPELL_DELAY = 12;                      // fireball lands 0.6 s after cast
export const LOOT_MAX = 2;

export const BASE = { hp: 2600, radius: 1.6, range: 6.5, interval: 16, dmg: 40 };
export const BASE_POS = [{ x: 9, y: 29.5 }, { x: 9, y: 2.5 }];

// Price only moves the hit size / hit rate trade-off. Damage per second is
// fixed per class, so no price band is strictly best: big slow hits punch
// through armour, small fast hits waste nothing on small targets.
export const CLASSES = {
  knight: { name: 'Knight', cost: 3, count: 1, hp: 620, armor: 2, speed: 1.0, range: 0.9, sight: 5.5, dps: 36, interval: 1.2, radius: 0.55, targets: 'any' },
  archer: { name: 'Archers', cost: 3, count: 2, hp: 190, armor: 0, speed: 1.1, range: 5.0, sight: 6.0, dps: 20, interval: 1.0, radius: 0.4, targets: 'any', ranged: true },
  mage:   { name: 'Mage', cost: 4, count: 1, hp: 340, armor: 0, speed: 1.0, range: 4.5, sight: 6.0, dps: 28, interval: 1.5, radius: 0.45, targets: 'any', ranged: true, splash: 1.4 },
  golem:  { name: 'Golem', cost: 6, count: 1, hp: 3000, armor: 5, speed: 0.6, range: 1.0, sight: 7.0, dps: 80, interval: 1.6, radius: 0.9, targets: 'base' },
  swarm:  { name: 'Swarm', cost: 2, count: 4, hp: 100, armor: 0, speed: 1.5, range: 0.6, sight: 5.0, dps: 14, interval: 0.8, radius: 0.3, targets: 'any' },
  fireball: { name: 'Fireball', cost: 4, spell: true },
};
export const CLASS_IDS = Object.keys(CLASSES);

export const PRICE_LOG_MIN = -8, PRICE_LOG_MAX = 5;

// 0 = cheapest coin (fastest, lightest hits), 1 = priciest (slowest, heaviest)
export function priceLevel(price) {
  if (!(price > 0) || !Number.isFinite(price)) return null;
  const l = Math.min(Math.max(Math.log10(price), PRICE_LOG_MIN), PRICE_LOG_MAX);
  return (l - PRICE_LOG_MIN) / (PRICE_LOG_MAX - PRICE_LOG_MIN);
}

// Stats for one card = class x locked coin price. Called once at price lock.
export function cardStats(cls, price) {
  const c = CLASSES[cls];
  const t = priceLevel(price);
  if (!c || t === null) return null;
  if (c.spell) {
    const radius = Math.round((3.4 - 2.1 * t) * 100) / 100;
    const dmg = Math.round(200 + 280 * t);
    return { cls, level: t, cost: c.cost, spell: true, radius, dmg, baseDmg: Math.round(dmg * 0.3) };
  }
  const mult = Math.pow(2, (t - 0.5) * 2.6);                     // x0.41 .. x2.46
  const intervalTicks = Math.max(1, Math.round(c.interval * mult * TICK_HZ));
  const dmg = Math.round(c.dps * intervalTicks / TICK_HZ * 10) / 10; // same DPS for every coin
  // cheap coins also move faster; heavy hits knock the target back
  const speedMul = Math.round((1.2 - 0.4 * t) * 100) / 100;           // x1.2 .. x0.8
  const knock = Math.round(Math.min(0.5, Math.max(0, (dmg - 35) / 240)) * 100) / 100;
  return { cls, level: t, cost: c.cost, intervalTicks, dmg, speedMul, knock };
}

export function effectiveHit(dmg, armor) {
  return Math.max(dmg - armor, dmg * 0.4);
}

// Boss raid: the enemy castle is replaced by a boss coin. Its locked price sets how it fights,
// on the same scale as the soldiers: a pricey boss slams rarely but huge and throws soldiers back,
// a cheap boss slams small and often and floods the field with fast minions.
export const BOSS = { hp: 10000, radius: 2.3, x: 9, y: 3.2, range: 6.5, warn: 25, reachY: 11, minionHp: 0.6 };
export function bossStats(price) {
  const t = priceLevel(price);
  if (t === null) return null;
  const mult = Math.pow(2, (t - 0.5) * 2.6);
  const boltEvery = Math.max(4, Math.round(0.8 * mult * TICK_HZ));  // castle-like bolt, 40 damage a second
  return {
    level: t,
    slamEvery: Math.round((4 + 5 * t) * TICK_HZ),          // 4 .. 9 s between slams
    slamR: Math.round((1.4 + 1.4 * t) * 100) / 100,         // 1.4 .. 2.8 tiles
    slamDmg: Math.round(80 + 220 * t),                      // 80 .. 300
    knock: Math.round((0.3 + 1.2 * t) * 100) / 100,         // 0.3 .. 1.5 tiles
    boltEvery, boltDmg: Math.round(40 * boltEvery / TICK_HZ),
    armor: Math.round(3 * t),                               // a pricey boss shrugs off the smallest hits
    minion: t < 0.45 ? 'swarm' : 'knight',
    // minions cost the boss about half the energy a player gets (0.2 a second)
    summonEvery: Math.round(CLASSES[t < 0.45 ? 'swarm' : 'knight'].cost / 0.2 * TICK_HZ),
  };
}
// the boss's own soldiers: one card of its coin, class picked by its price
export function bossCards(coin, price) {
  const b = bossStats(price);
  return b ? [{ cls: b.minion, coin, stats: cardStats(b.minion, price) }] : null;
}
export function bossScore(st) {
  if (!st.boss) return 0;
  const dealt = Math.round(BOSS.hp - Math.max(0, st.bases[1].hp));
  const killBonus = st.bases[1].hp <= 0 ? Math.round((MATCH_TICKS - st.tick) / TICK_HZ) * 100 : 0;
  return dealt + killBonus;
}

// cards: [[4 cards side 0], [4 cards side 1]]; each card { cls, stats }
// budget: null (unlimited) or [{coinKey: deploys}, {coinKey: deploys}]. Only the coins listed are limited
// (in cups: the sponsor's coin, $1 held = one deploy); every other coin is unlimited.
// regenMul: optional [side0, side1] energy refill multipliers (the computer's difficulty levels)
export function createMatch({ cards, mode = 'capture', budget = null, boss = null, regenMul = null }) {
  const st = {
    tick: 0, mode, over: false, winner: null, reason: null,
    cards, budget: budget ? budget.map(b => ({ ...b })) : null,
    energy: [ENERGY.start, ENERGY.start],
    bases: [0, 1].map(s => ({ id: -1 - s, side: s, x: BASE_POS[s].x, y: BASE_POS[s].y, hp: BASE.hp, cd: 0, base: true, radius: BASE.radius })),
    units: [], spells: [], nextId: 1, groups: {}, loot: [[], []],
    pending: [], events: [], boss: null, regenMul: regenMul ? regenMul.slice() : null,
  };
  if (boss) {
    const bs = bossStats(boss.price);
    if (!bs) throw new Error('boss needs a price');
    Object.assign(st.bases[1], { x: BOSS.x, y: BOSS.y, hp: BOSS.hp, radius: BOSS.radius, boss: true, armor: bs.armor });
    st.boss = { coin: boss.coin, price: boss.price, stats: bs, phase: 1, slam: null, nextSlam: 6 * TICK_HZ, nextSummon: 4 * TICK_HZ, summons: 0, dealt: {} };
  }
  return st;
}

function cardFor(st, side, ref) {
  if (typeof ref === 'number') {
    const c = st.cards[side][ref];
    return c ? { card: c, owner: side, idx: ref } : null;
  }
  if (typeof ref === 'string' && /^L[01]$/.test(ref)) {
    const l = st.loot[side][Number(ref[1])];
    return l ? { card: st.cards[l.side][l.idx], owner: l.side, idx: l.idx, loot: Number(ref[1]) } : null;
  }
  return null;
}

export function inZone(side, x, y, spell) {
  if (x < 0.5 || x > ARENA.w - 0.5 || y < 0.5 || y > ARENA.h - 0.5) return false;
  if (spell) return true;
  return side === 0 ? y >= ARENA.mid + 1 : y <= ARENA.mid - 1;
}

// Validate an input. Returns an error string or null. Queued for next tick.
export function queueInput(st, side, inp) {
  if (st.over) return 'over';
  const x = Math.round(Number(inp.x) * 100) / 100, y = Math.round(Number(inp.y) * 100) / 100;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 'bad position';
  const f = cardFor(st, side, inp.card);
  if (!f) return 'no such card';
  const cost = CLASSES[f.card.cls].cost * 100;
  const committed = st.pending.filter(p => p.side === side).reduce((a, p) => a + p.cost, 0);
  if (st.energy[side] - committed < cost) return 'not enough energy';
  if (st.budget && f.loot === undefined && st.budget[side] && f.card.coin in st.budget[side]) {
    const key = f.card.coin, left = st.budget[side][key];
    const queued = st.pending.filter(p => p.side === side && typeof p.card === 'number' && st.cards[side][p.card].coin === key).length;
    if (left - queued <= 0) return 'no coins left';
  }
  if (!inZone(side, x, y, f.card.stats.spell)) return 'outside your half';
  st.pending.push({ side, card: inp.card, x, y, cost });
  return null;
}

function spawn(st, side, f, x, y) {
  const c = CLASSES[f.card.cls];
  const s = f.card.stats;
  if (s.spell) {
    st.spells.push({ side, x, y, land: st.tick + SPELL_DELAY, radius: s.radius, dmg: s.dmg, baseDmg: s.baseDmg, owner: f.owner, idx: f.idx });
    st.events.push({ k: 'cast', side, x, y, r: s.radius, land: SPELL_DELAY });
    return;
  }
  const gid = st.nextId;
  st.groups[gid] = { alive: c.count, owner: f.owner, idx: f.idx, side };
  for (let i = 0; i < c.count; i++) {
    // spread a group in a small ring, deterministic offsets
    const ox = c.count === 1 ? 0 : [-0.45, 0.45, -0.45, 0.45][i];
    const oy = c.count <= 2 ? 0 : [-0.45, -0.45, 0.45, 0.45][i];
    const u = {
      id: st.nextId++, gid, side, cls: f.card.cls, owner: f.owner, idx: f.idx,
      x: clamp(x + ox, 0.4, ARENA.w - 0.4), y: clamp(y + oy, 0.4, ARENA.h - 0.4),
      hp: c.hp, maxHp: c.hp, armor: c.armor, speed: c.speed * (s.speedMul ?? 1) / TICK_HZ, range: c.range, knock: s.knock || 0,
      sight: c.sight, radius: c.radius, targets: c.targets, splash: c.splash || 0,
      interval: s.intervalTicks, dmg: s.dmg, cd: DEPLOY_TICKS + Math.floor(s.intervalTicks / 2),
      deploy: DEPLOY_TICKS, target: null, retarget: 0, lastHitBy: null,
    };
    st.units.push(u);
  }
  st.events.push({ k: 'spawn', side, cls: f.card.cls, x, y });
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function dist(a, b) { const dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }

function findById(st, id) {
  if (id === null) return null;
  if (id < 0) return st.bases[-1 - id];
  for (const u of st.units) if (u.id === id) return u;
  return null;
}

function chooseTarget(st, u) {
  const enemyBase = st.bases[1 - u.side];
  if (u.targets === 'base') return enemyBase.id;
  let best = null, bd = Infinity;
  for (const e of st.units) {
    if (e.side === u.side || e.hp <= 0) continue;
    const d = dist(u, e) - e.radius;
    if (d < u.sight && d < bd) { bd = d; best = e; }
  }
  const db = dist(u, enemyBase) - enemyBase.radius;
  if (db < u.sight && db < bd) return enemyBase.id;
  return best ? best.id : enemyBase.id;
}

function damage(st, target, amount, fromSide, attackerUnit, card = null) {
  const attacker = attackerUnit && typeof attackerUnit === 'object' ? attackerUnit : null;
  if (target.hp <= 0) return 0;
  const armor = target.base ? (target.armor || 0) : target.armor;
  const eff = effectiveHit(amount, armor);
  // boss raids: which card (and so which coin) dealt the damage, for the coin-army board
  const src = card || attacker;
  if (st.boss && target === st.bases[1] && src && src.owner !== undefined) {
    const k = src.owner + ':' + src.idx;
    st.boss.dealt[k] = Math.round(((st.boss.dealt[k] || 0) + Math.min(eff, target.hp)) * 10) / 10;
  }
  target.hp -= eff;
  target.lastHitBy = fromSide;
  // knock-back from heavy hits (golems and castles stand firm)
  if (attacker && attacker.knock > 0 && !target.base && target.cls !== 'golem') {
    const dx = target.x - attacker.x, dy = target.y - attacker.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
    target.x = clamp(target.x + dx / d * attacker.knock, 0.3, ARENA.w - 0.3);
    target.y = clamp(target.y + dy / d * attacker.knock, 0.3, ARENA.h - 0.3);
    target.cd = Math.max(target.cd, 3);
    st.events.push({ k: 'knock', t: target.id });
  }
  st.events.push({ k: 'hit', a: attacker ? attacker.id : (typeof attackerUnit === 'number' ? attackerUnit : null), t: target.id, d: Math.round(eff * 10) / 10, r: Math.round(amount * 10) / 10, x: Math.round(target.x * 100) / 100, y: Math.round(target.y * 100) / 100 });
  return eff;
}

export function step(st) {
  if (st.over) return;
  st.events = [];
  // 1. inputs
  for (const p of st.pending) {
    const f = cardFor(st, p.side, p.card);
    const cost = f ? CLASSES[f.card.cls].cost * 100 : Infinity;
    if (!f || st.energy[p.side] < cost) continue;
    if (st.budget && f.loot === undefined && st.budget[p.side] && f.card.coin in st.budget[p.side]) {
      const key = f.card.coin;
      if (!(st.budget[p.side][key] > 0)) continue;
      st.budget[p.side][key]--;
    }
    st.energy[p.side] -= cost;
    if (f.loot !== undefined) st.loot[p.side].splice(f.loot, 1);
    spawn(st, p.side, f, p.x, p.y);
  }
  st.pending = [];

  // 2. energy
  const regen = st.tick >= DOUBLE_ENERGY_TICK ? ENERGY.regen * 2 : ENERGY.regen;
  for (const s of [0, 1]) st.energy[s] = Math.min(ENERGY.max, st.energy[s] + regen * (st.regenMul ? st.regenMul[s] : 1));

  // 3. spells landing
  for (const sp of st.spells) {
    if (sp.land !== st.tick) continue;
    for (const e of st.units) {
      if (e.side !== sp.side && e.hp > 0 && dist(e, sp) <= sp.radius + e.radius) damage(st, e, sp.dmg, sp.side, null);
    }
    const eb = st.bases[1 - sp.side];
    if (dist(eb, sp) <= sp.radius + eb.radius) damage(st, eb, sp.baseDmg, sp.side, null, sp);
    st.events.push({ k: 'boom', side: sp.side, x: sp.x, y: sp.y, r: sp.radius });
  }
  st.spells = st.spells.filter(sp => sp.land > st.tick);

  // 4. units: target, move, attack
  for (const u of st.units) {
    if (u.hp <= 0) continue;
    if (u.cd > 0) u.cd--;
    if (u.deploy > 0) { u.deploy--; continue; }
    let t = findById(st, u.target);
    if (!t || t.hp <= 0 || u.retarget <= 0) {
      const prev = u.target;
      u.target = chooseTarget(st, u); u.retarget = 5; t = findById(st, u.target);
      // heavy hitters need time to wind up on every new target
      if (u.target !== prev) u.cd = Math.max(u.cd, Math.round(u.interval * 0.4));
    }
    u.retarget--;
    if (!t) continue;
    const gap = dist(u, t) - t.radius - u.radius;
    if (gap <= u.range) {
      if (u.cd <= 0) {
        u.cd = u.interval;
        if (u.splash) {
          for (const e of st.units) if (e.side !== u.side && e.hp > 0 && dist(e, t) <= u.splash + e.radius) damage(st, e, u.dmg, u.side, u);
          const eb = st.bases[1 - u.side];
          if (t !== eb && dist(eb, t) <= u.splash + eb.radius) damage(st, eb, u.dmg, u.side, u);
          if (t.base) damage(st, t, u.dmg, u.side, u);
        } else damage(st, t, u.dmg, u.side, u);
      }
    } else {
      const d = dist(u, t) || 1;
      u.x += (t.x - u.x) / d * u.speed;
      u.y += (t.y - u.y) / d * u.speed;
    }
  }

  // 5. bases shoot the nearest enemy unit in range
  for (const b of st.bases) {
    if (b.cd > 0) b.cd--;
    if (b.hp <= 0 || b.cd > 0) continue;
    let best = null, bd = Infinity;
    if (b.boss) continue;                      // the boss attacks in bossThink
    for (const e of st.units) {
      if (e.side === b.side || e.hp <= 0) continue;
      const d = dist(b, e) - e.radius;
      if (d <= BASE.range && d < bd) { bd = d; best = e; }
    }
    if (best) { damage(st, best, BASE.dmg, b.side, b.id); b.cd = BASE.interval; }
  }
  if (st.boss) bossThink(st);

  // 6. separation (units push each other and stay out of bases)
  const us = st.units;
  for (let i = 0; i < us.length; i++) {
    const a = us[i]; if (a.hp <= 0) continue;
    for (let j = i + 1; j < us.length; j++) {
      const b = us[j]; if (b.hp <= 0) continue;
      const dx = b.x - a.x, dy = b.y - a.y, min = a.radius + b.radius;
      const d2 = dx * dx + dy * dy;
      if (d2 >= min * min) continue;
      const d = Math.sqrt(d2) || 0.01, push = (min - d) / 2;
      const nx = d2 ? dx / d : 1, ny = d2 ? dy / d : 0;
      a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
    }
    for (const b of st.bases) {
      const dx = a.x - b.x, dy = a.y - b.y, min = a.radius + b.radius, d = Math.sqrt(dx * dx + dy * dy);
      if (d < min) { const k = (min - (d || 0.01)) / (d || 0.01); a.x += dx * k; a.y += dy * k; }
    }
    a.x = clamp(a.x, 0.3, ARENA.w - 0.3); a.y = clamp(a.y, 0.3, ARENA.h - 0.3);
  }

  // 7. deaths and loot (capture mode: wiping out a whole deployment gives the killer a one-use copy)
  for (const u of st.units) {
    if (u.hp > 0 || u.dead) continue;
    u.dead = true;
    st.events.push({ k: 'die', id: u.id, side: u.side, x: Math.round(u.x * 100) / 100, y: Math.round(u.y * 100) / 100 });
    const g = st.groups[u.gid];
    if (g && --g.alive === 0) {
      const killer = u.lastHitBy;
      if ((st.mode === 'capture' || st.mode === 'boss') && killer !== null && killer !== u.side && st.loot[killer].length < LOOT_MAX) {
        st.loot[killer].push({ side: g.owner, idx: g.idx });
        st.events.push({ k: 'loot', side: killer, from: g.owner, idx: g.idx });
      }
      delete st.groups[u.gid];
    }
  }
  st.units = st.units.filter(u => u.hp > 0);

  // 8. end conditions
  st.tick++;
  const dead = st.bases.map(b => b.hp <= 0);
  if (st.boss) {
    if (dead[1] || dead[0] || st.tick >= MATCH_TICKS) {
      st.over = true;
      st.reason = dead[1] ? 'boss' : dead[0] ? 'base' : 'time';
      st.winner = dead[1] ? 0 : dead[0] ? 1 : null;
    }
  } else if (dead[0] || dead[1]) {
    st.over = true; st.reason = 'base';
    st.winner = dead[0] && dead[1] ? null : dead[0] ? 1 : 0;
  } else if (st.tick >= MATCH_TICKS) {
    st.over = true; st.reason = 'time';
    const r0 = st.bases[0].hp, r1 = st.bases[1].hp;
    st.winner = Math.abs(r0 - r1) < 0.5 ? null : r0 > r1 ? 0 : 1;
  }
}

// Re-run a whole match from its replay record. Same result = not tampered.
export function replay(rec) {
  const st = createMatch({ cards: rec.cards, mode: rec.mode, budget: rec.budget, boss: rec.boss || null, regenMul: rec.regenMul || null });
  const byTick = new Map();
  for (const i of rec.inputs) { if (!byTick.has(i.tick)) byTick.set(i.tick, []); byTick.get(i.tick).push(i); }
  while (!st.over && st.tick < rec.finalTick) {
    for (const i of byTick.get(st.tick) || []) queueInput(st, i.side, i);
    step(st);
  }
  return { winner: st.winner, reason: st.reason, finalTick: st.tick, bases: st.bases.map(b => Math.round(b.hp * 10) / 10), score: st.boss ? bossScore(st) : undefined };
}

export function snapshot(st) {
  return {
    tick: st.tick,
    energy: st.energy.slice(),
    bases: st.bases.map(b => Math.round(Math.max(0, b.hp))),
    units: st.units.map(u => [u.id, u.side, u.cls, u.owner, u.idx, Math.round(u.x * 100), Math.round(u.y * 100), Math.round(u.hp), u.maxHp, u.deploy > 0 ? 1 : 0]),
    spells: st.spells.map(s => [s.side, s.x, s.y, s.radius, s.land - st.tick]),
    loot: st.loot.map(l => l.map(x => [x.side, x.idx])),
    budget: st.budget,
    boss: st.boss ? { phase: st.boss.phase, slam: st.boss.slam ? [st.boss.slam.x, st.boss.slam.y, st.boss.slam.r, st.boss.slam.land - st.tick] : null, score: bossScore(st) } : undefined,
  };
}

// One tick of the boss: bolts at the nearest soldier, telegraphed slams on the thickest crowd,
// minions of its own coin, and faster everything as its HP drops.
function bossThink(st) {
  const b = st.bases[1], B = st.boss, S = B.stats;
  if (b.hp <= 0) return;
  const phase = b.hp > BOSS.hp * 2 / 3 ? 1 : b.hp > BOSS.hp / 3 ? 2 : 3;
  if (phase !== B.phase) { B.phase = phase; st.events.push({ k: 'phase', p: phase }); }
  const pace = phase === 1 ? 1 : phase === 2 ? 0.85 : 0.7;
  // bolt
  if (b.cd <= 0) {
    let best = null, bd = Infinity;
    for (const e of st.units) {
      if (e.side === 1 || e.hp <= 0) continue;
      const d = dist(b, e) - e.radius;
      if (d <= BOSS.range && d < bd) { bd = d; best = e; }
    }
    if (best) { damage(st, best, S.boltDmg, 1, b.id); b.cd = S.boltEvery; }
  }
  // slam: land the one already marked, or mark the thickest crowd in reach
  if (B.slam && B.slam.land === st.tick) {
    const sl = B.slam;
    for (const e of st.units) {
      if (e.side === 1 || e.hp <= 0) continue;
      const dx = e.x - sl.x, dy = e.y - sl.y, d = Math.sqrt(dx * dx + dy * dy);
      if (d > sl.r + e.radius) continue;
      damage(st, e, S.slamDmg, 1, null);
      if (e.cls !== 'golem') {
        const ux = d ? dx / d : 0, uy = d ? dy / d : 1;
        e.x = clamp(e.x + ux * S.knock, 0.3, ARENA.w - 0.3);
        e.y = clamp(e.y + uy * S.knock, 0.3, ARENA.h - 0.3);
        e.cd = Math.max(e.cd, 6);
      }
    }
    st.events.push({ k: 'slam', x: sl.x, y: sl.y, r: sl.r });
    B.slam = null;
  }
  if (!B.slam && st.tick >= B.nextSlam) {
    let best = null, bc = 0;
    for (const u of st.units) {
      if (u.side === 1 || u.hp <= 0 || u.y > BOSS.reachY) continue;
      let c = 0;
      for (const v of st.units) if (v.side === 0 && v.hp > 0 && dist(u, v) <= S.slamR) c += v.hp;
      if (c > bc) { bc = c; best = u; }
    }
    if (best) {
      B.slam = { x: Math.round(best.x * 100) / 100, y: Math.round(best.y * 100) / 100, r: S.slamR, land: st.tick + BOSS.warn };
      st.events.push({ k: 'warn', x: B.slam.x, y: B.slam.y, r: S.slamR, land: BOSS.warn });
      B.nextSlam = st.tick + Math.round(S.slamEvery * pace);
    } else B.nextSlam = st.tick + 10;
  }
  // minions
  if (st.tick >= B.nextSummon) {
    const x = [6, 12, 9, 4.5, 13.5][B.summons % 5];
    const first = st.nextId;
    spawn(st, 1, { card: st.cards[1][0], owner: 1, idx: 0 }, x, BOSS.y + BOSS.radius + 1.4);
    for (const u of st.units) if (u.id >= first) { u.hp = u.maxHp = Math.round(u.maxHp * BOSS.minionHp); }
    B.summons++;
    B.nextSummon = st.tick + Math.round(S.summonEvery * pace);
  }
}
