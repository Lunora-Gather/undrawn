/**
 * Difficulty report: what the simulated players make of the campaign.
 *
 * Run with `./node_modules/.bin/tsx scripts/difficulty-report.mjs [trials]`.
 * `minWrites` is the solver's answer; everything else is what a player who
 * does NOT see the solution runs into.
 */
import { campaignDifficulty } from '../assets/core/bot';

const trials = Number(process.argv[2] ?? 200);
const rows = campaignDifficulty({ trials });

const pad = (value, width) => String(value).padEnd(width);
const pct = (value) => `${Math.round(value * 100)}%`.padStart(4);

const cell = (run) => (run.solved ? `${run.writes} writes`
  : run.stuck ? `stuck@${run.writes}` : `limit@${run.writes}`);

console.log(pad('id', 4), pad('title', 10), pad('edit', 5), pad('par', 4), pad('moves', 6),
  pad('traps', 6), pad('greedy1', 11), pad('greedy2', 11), pad('greedy3', 11), pad('hint', 5),
  pad('random', 7), 'meanW');
for (const row of rows) {
  console.log(
    pad(row.id, 4), pad(row.title, 10), pad(row.editables, 5), pad(row.minWrites, 4),
    pad(row.legalFirstMoves, 6), pad(row.traps, 6), pad(cell(row.greedy1), 11),
    pad(cell(row.greedy2), 11), pad(cell(row.greedy3), 11),
    pad(row.hint.solved ? row.hint.writes : 'FAIL', 5),
    pad(pct(row.randomSolveRate), 7), row.randomMeanWrites.toFixed(1),
  );
}
