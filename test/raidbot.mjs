// Calibration stand-in for a sensible human raider: hold energy, then send a tank with support behind it,
// defend anything that crosses into our half, fireball the boss with spare energy.
import { CLASSES, ARENA, BOSS } from '../server/sim.mjs';
import { mulberry32 } from '../server/bot.mjs';
export function makeRaider(seed) {
  const rng = mulberry32(seed);
  let next = 20, wave = [];
  return st => {
    if (st.tick < next || st.over) return null;
    next = st.tick + 6 + Math.floor(rng() * 6);
    const e = st.energy[0] / 100;
    const cards = st.cards[0].map((c, i) => ({ ...c, ref: i }));
    st.loot[0].forEach((l, i) => cards.push({ ...st.cards[l.side][l.idx], ref: 'L' + i }));
    const can = c => CLASSES[c.cls].cost <= e;
    const threats = st.units.filter(u => u.side === 1 && u.y > ARENA.mid - 2);
    if (threats.length) {
      const t = threats[0];
      const pick = cards.filter(c => !c.stats.spell && c.cls !== 'golem' && can(c))[0];
      if (pick) return { card: pick.ref, x: Math.min(Math.max(t.x, 1), 17), y: Math.max(ARENA.mid + 1.5, Math.min(t.y + 2.5, 30)) };
    }
    if (wave.length) { const c = wave[0]; if (can(c)) { wave.shift(); return { card: c.ref, x: 7 + rng() * 4, y: ARENA.mid + 2.5 }; } return null; }
    if (e >= 9) {
      const units = cards.filter(c => !c.stats.spell);
      const tank = units.find(c => c.cls === 'golem') || units.find(c => c.cls === 'knight') || units[0];
      wave = [tank, ...units.filter(c => c !== tank && c.cls !== 'golem')].slice(0, 3);
      const c = wave.shift(); return { card: c.ref, x: 7 + rng() * 4, y: ARENA.mid + 1.5 };
    }
    const fb = cards.find(c => c.stats.spell);
    if (fb && e >= 8 && rng() < 0.3) return { card: fb.ref, x: BOSS.x, y: BOSS.y + 1 };
    return null;
  };
}
