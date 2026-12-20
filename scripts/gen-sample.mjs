/**
 * Generator quality report: sample seeds per tier and print how often a
 * candidate survives the solver, the minWrites spread and how long it takes.
 * Run with `./node_modules/.bin/tsx scripts/gen-sample.mjs [seeds]`.
 */
import { generateLevel, describeLevel, TIERS } from '../assets/core/generator';
import { solve } from '../assets/core/solver';
import { initialDrawings } from '../assets/core/voxel';

const seeds = Number(process.argv[2] ?? 40);
const show = Number(process.argv[3] ?? 0);

for (const tier of Object.keys(TIERS)) {
  const spec = TIERS[tier];
  const writes = {};
  let ok = 0;
  let ms = 0;
  let editables = 0;
  let relit = 0;
  for (let seed = 1; seed <= seeds; seed += 1) {
    const t0 = performance.now();
    let level;
    try {
      level = generateLevel(seed, tier);
    } catch (error) {
      console.log(`  seed ${seed}: ${error.message}`);
      continue;
    }
    ms += performance.now() - t0;
    ok += 1;
    writes[level.minWrites] = (writes[level.minWrites] ?? 0) + 1;
    editables += level.editable.F.length + level.editable.T.length + level.editable.S.length;
    if (level.mechanics.includes('time-rewrite')) relit += 1;
    if (seed <= show) {
      console.log(`\n${tier} seed ${seed} · minWrites ${level.minWrites} · ${level.mechanics.join(',')}`);
      console.log(describeLevel(level));
      const s = solve(level, initialDrawings(level), level.residents.map((r) => ({
        id: r.id, position: r.start, checkpointIndex: 0, arrived: false,
      })), spec.writes[1]);
      console.log('solution:', s?.steps.map((step) => step.map((c) => `${c.view}(${c.a},${c.b})${c.on ? '+' : '-'}`).join(' ')).join(' → '));
    }
  }
  const spread = Object.entries(writes).sort((a, b) => a[0] - b[0]).map(([w, n]) => `${w}次×${n}`).join(' ');
  console.log(`${tier}: ${ok}/${seeds} seeds ok · ${(ms / Math.max(1, ok)).toFixed(1)}ms each · `
    + `avg editables ${(editables / Math.max(1, ok)).toFixed(1)} · relit ${relit} · minWrites ${spread}`);
}
