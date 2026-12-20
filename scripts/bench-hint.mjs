/**
 * Hint-search micro-benchmark. Not a test: run it by hand when the solver or
 * the level set changes.
 *
 *   node_modules/.bin/tsx scripts/bench-hint.mjs
 *
 * It reports the first and repeated cost of `nextHint` per level (the search itself, with no
 * engine-side memo in the way) and the number of worlds the search has to
 * consider, so a regression in the search shows up as a number, not as a
 * sluggish 提示 button.
 */
import { LEVELS } from '../assets/core/levels';
import { GameSession } from '../assets/core/game-state';
import { nextHint } from '../assets/core/solver';

const RUNS = 20;
const rows = [];
for (const level of LEVELS) {
  const session = new GameSession(level.id);
  const drawings = session.world.drawings;
  const residents = session.progress.residents;
  const samples = [];
  for (let i = 0; i < RUNS; i += 1) {
    const t0 = performance.now();
    nextHint(level, drawings, residents);
    samples.push(performance.now() - t0);
  }
  const first = +samples.shift().toFixed(2);
  samples.sort((a, b) => a - b);
  rows.push({
    level: level.id,
    editable: level.editable.F.length + level.editable.T.length + level.editable.S.length,
    minWrites: level.minWrites,
    first,
    p50: +samples[Math.floor(samples.length / 2)].toFixed(2),
    max: +samples[samples.length - 1].toFixed(2),
  });
}
console.table(rows);
