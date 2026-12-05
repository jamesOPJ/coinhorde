// A simple computer opponent. It only sends the same inputs a player could.
import { CLASSES, ARENA, BASE_POS } from './sim.mjs';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// level 1 rookie (slow to react, misses threats), 2 veteran, 3 ace (quick, saves for bigger pushes);
// the server also gives the rookie 0.85x and the ace 1.25x energy refill
export const BOT_REGEN = { 1: 0.85, 2: 1, 3: 1.25 };
export function makeBot(side, seed, level = 2) {
  const rng = mulberry32(seed);
  const think = level === 1 ? [18, 18] : level === 3 ? [4, 6] : [8, 8];   // [min ticks, random extra]
  let nextThink = level === 3 ? 20 : 30;
  let pushAt = 9 + Math.floor(rng() * 2);
  const mine = (y) => side === 0 ? y > ARENA.mid : y < ARENA.mid;
  const home = BASE_POS[side];
  const toward = side === 0 ? 1 : -1; // +y is toward side 0's base

  return function think(st) {
    if (st.tick < nextThink || st.over) return null;
    nextThink = st.tick + think[0] + Math.floor(rng() * think[1]);
    const energy = st.energy[side] / 100;
    const cards = st.cards[side].map((c, i) => ({ ...c, ref: i }));
    st.loot[side].forEach((l, i) => cards.push({ ...st.cards[l.side][l.idx], ref: 'L' + i }));
    const afford = cards.filter(c => CLASSES[c.cls].cost <= energy && (!st.budget || !st.budget[side] || typeof c.ref !== 'number' || !(c.coin in st.budget[side]) || st.budget[side][c.coin] > 0));
    if (!afford.length) return null;

    const threats = st.units.filter(u => u.side !== side && mine(u.y));
    if (threats.length && !(level === 1 && rng() < 0.35)) {
      const cx = threats.reduce((a, u) => a + u.x, 0) / threats.length;
      const cy = threats.reduce((a, u) => a + u.y, 0) / threats.length;
      const armored = threats.some(u => u.armor >= 4);
      const cluster = threats.filter(u => Math.hypot(u.x - cx, u.y - cy) < 2.5).length;
      let pick = null;
      if (cluster >= 3) pick = afford.find(c => c.cls === 'fireball' && c.stats.radius >= 2) || afford.find(c => c.cls === 'mage') || afford.find(c => c.cls === 'swarm');
      if (!pick && armored) pick = [...afford].filter(c => !c.stats.spell).sort((a, b) => b.stats.level - a.stats.level)[0];
      if (!pick) pick = afford.filter(c => !c.stats.spell && c.cls !== 'golem')[Math.floor(rng() * 3) % Math.max(1, afford.length)] || afford.find(c => !c.stats.spell);
      if (!pick) return null;
      if (pick.stats.spell) return { card: pick.ref, x: cx, y: cy };
      // land between the threat and our base, inside our half
      let y = cy + toward * 2.5;
      y = side === 0 ? Math.max(y, ARENA.mid + 1.5) : Math.min(y, ARENA.mid - 1.5);
      y = Math.min(Math.max(y, 1), ARENA.h - 1);
      return { card: pick.ref, x: Math.min(Math.max(cx + (rng() - 0.5) * 2, 1), ARENA.w - 1), y };
    }

    if (energy >= pushAt) {
      pushAt = 7 + Math.floor(rng() * 4);
      const tank = afford.find(c => c.cls === 'golem') || afford.find(c => c.cls === 'knight');
      const pick = tank && rng() < 0.7 ? tank : afford.filter(c => !c.stats.spell)[Math.floor(rng() * afford.length) % Math.max(1, afford.filter(c => !c.stats.spell).length)];
      if (!pick) return null;
      const x = 3 + rng() * (ARENA.w - 6);
      const y = home.y + toward * -(3 + rng() * 6);
      return { card: pick.ref, x, y: side === 0 ? Math.max(y, ARENA.mid + 1.5) : Math.min(y, ARENA.mid - 1.5) };
    }

    // support our own push already in the enemy half
    const pushing = st.units.filter(u => u.side === side && !mine(u.y));
    if (pushing.length && energy >= 5 && rng() < 0.5) {
      const supp = afford.filter(c => !c.stats.spell && c.cls !== 'golem');
      const pick = supp[Math.floor(rng() * supp.length)];
      if (pick) return { card: pick.ref, x: Math.min(Math.max(pushing[0].x, 1), ARENA.w - 1), y: side === 0 ? ARENA.mid + 1.5 : ARENA.mid - 1.5 };
    }
    return null;
  };
}
