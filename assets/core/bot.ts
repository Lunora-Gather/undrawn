/**
 * Simulated players.
 *
 * Nobody has played this build by hand, so nothing about the campaign's
 * difficulty can rest on feel. These policies drive the SAME GameSession a
 * human drives — toggle a pixel, commit, watch the residents walk — so a bot
 * can never make a move the game would refuse, and every number it reports is
 * a number a real player could hit.
 *
 * The policies are deliberately dumb. A solver that always wins would only
 * restate `minWrites`; what the campaign needs to know is what happens to
 * someone who does NOT see the whole solution: how far one-step-ahead
 * reasoning gets, how often a plausible rewrite strands a resident for good,
 * and how much luck alone buys.
 */
import { GameSession } from './game-state';
import { mulberry32 } from './generator';
import { LEVELS } from './levels';
import {
  advanceResidentOnVoxels, bodyClear, findPathOnVoxels, nextTarget, WALK_NEIGHBORS,
} from './pathfinding';
import { nextHint, solve } from './solver';
import type { Coord2, Coord3, LevelData, ResidentRuntime, ViewKind } from './types';
import { key2, key3, parseKey3, VIEWS } from './voxel';

/** One pixel toggle. */
export interface Move {
  readonly view: ViewKind;
  readonly at: Coord2;
}

/**
 * One rewrite: the pixels a player toggles before pressing 改写世界.
 *
 * This is deliberately a SET and not a single pixel. Level 02's whole lesson is
 * that one commit may change two cells at once (open F, close T), and a bot
 * that can only flip one pixel at a time is stuck on a page a child solves in
 * one move.
 */
export type Rewrite = readonly Move[];

export type Policy = 'greedy' | 'random' | 'hint';

export interface BotRun {
  readonly policy: Policy;
  readonly solved: boolean;
  readonly writes: number;
  /** Greedy only: no legal rewrite improved anything, so the policy gave up. */
  readonly stuck: boolean;
}

export interface TrapReport {
  readonly legal: number;
  readonly traps: number;
  readonly trapMoves: readonly Rewrite[];
}

export interface Difficulty {
  readonly id: string;
  readonly title: string;
  readonly minWrites: number;
  /** Editable pixels: the size of the search space a player is looking at. */
  readonly editables: number;
  readonly legalFirstMoves: number;
  readonly traps: number;
  /** One step ahead, one pixel per commit: a player who commits constantly. */
  readonly greedy1: BotRun;
  /** One step ahead, two pixels per commit. */
  readonly greedy2: BotRun;
  /** One step ahead, three pixels per commit — the game's own rule is that
   *  ONE voxel needs all three drawings, so this is the move a player who has
   *  understood the intersection makes. */
  readonly greedy3: BotRun;
  readonly hint: BotRun;
  /** Share of random walks that solve the level inside the budget. */
  readonly randomSolveRate: number;
  readonly randomMeanWrites: number;
}

/** A resident that is home is worth more than any amount of walking. */
const ARRIVED = 1000;
/** Reaching a checkpoint is progress even when the goal is no nearer. */
const CHECKPOINT = 50;
/** A resident cut off from its target is worse than one merely far away. */
const CUT_OFF = 100;

function dims(level: LevelData, view: ViewKind): [number, number] {
  const [sx, sy, sz] = level.size;
  return view === 'F' ? [sx, sy] : view === 'T' ? [sx, sz] : [sz, sy];
}

function manhattan(a: Coord3, b: Coord3): number {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

/** Every support cell a resident could walk to from where it stands. */
function reachableFrom(start: Coord3, voxels: ReadonlySet<string>): Set<string> {
  const seen = new Set<string>();
  if (!voxels.has(key3(...start))) return seen;
  const queue: Coord3[] = [start];
  seen.add(key3(...start));
  for (let head = 0; head < queue.length; head += 1) {
    const [x, y, z] = queue[head];
    for (const [dx, dz] of WALK_NEIGHBORS) {
      const next: Coord3 = [x + dx, y, z + dz];
      const k = key3(...next);
      if (seen.has(k) || !voxels.has(k) || !bodyClear(next, voxels)) continue;
      seen.add(k);
      queue.push(next);
    }
  }
  return seen;
}

/**
 * How good a position is, in resident terms. This is the entire "intuition" a
 * one-step-ahead player has, and it has to be what a person can SEE on the
 * board rather than what a solver knows:
 *
 * - home is best; a checkpoint already reached is worth keeping;
 * - with the path open, nearer is better;
 * - with the path closed, what counts is how close the ground the resident CAN
 *   reach comes to the target. Without this term a half-built bridge looks
 *   exactly like no bridge, and the bot gives up on levels where the player
 *   can plainly see the bridge growing towards the goal.
 */
export function scoreOf(
  level: LevelData,
  residents: readonly ResidentRuntime[],
  voxels: ReadonlySet<string>,
): number {
  let score = 0;
  for (const def of level.residents) {
    const runtime = residents.find((r) => r.id === def.id);
    if (!runtime) continue;
    if (runtime.arrived) {
      score += ARRIVED;
      continue;
    }
    score += CHECKPOINT * runtime.checkpointIndex;
    const target = nextTarget(def, runtime);
    const path = findPathOnVoxels(runtime.position, target, voxels);
    if (path) {
      score -= path.length - 1;
      continue;
    }
    let nearest = Infinity;
    for (const k of reachableFrom(runtime.position, voxels)) {
      const [x, y, z] = parseKey3(k);
      nearest = Math.min(nearest, manhattan([x, y, z], target));
    }
    score -= CUT_OFF + (Number.isFinite(nearest) ? nearest : manhattan(runtime.position, target));
  }
  return score;
}

/** Every pixel the player may still toggle from where the session stands. */
function openCells(session: GameSession): Move[] {
  const { level, world } = session;
  const cells: Move[] = [];
  for (const view of VIEWS) {
    const [d0, d1] = dims(level, view);
    for (let a = 0; a < d0; a += 1) {
      for (let b = 0; b < d1; b += 1) {
        if (!world.locked[view].has(key2(a, b))) cells.push({ view, at: [a, b] });
      }
    }
  }
  return cells;
}

/** All subsets of `cells` of size 1..maxCells, in a stable order. */
function subsets(cells: readonly Move[], maxCells: number): Rewrite[] {
  const out: Rewrite[] = [];
  const walk = (from: number, picked: Move[]): void => {
    if (picked.length > 0) out.push([...picked]);
    if (picked.length === maxCells) return;
    for (let i = from; i < cells.length; i += 1) {
      picked.push(cells[i]);
      walk(i + 1, picked);
      picked.pop();
    }
  };
  walk(0, []);
  return out;
}

/**
 * Every rewrite of at most `maxCells` pixels the game would accept from where
 * the session stands. `maxCells = 1` is a clicker; `2` is a player who can
 * hold two cells in their head, which is the most a page should ever ask of
 * someone who is not planning several moves ahead.
 */
export function legalRewrites(session: GameSession, maxCells = 2): Rewrite[] {
  const out: Rewrite[] = [];
  for (const rewrite of subsets(openCells(session), maxCells)) {
    for (const cell of rewrite) session.toggle(cell.view, cell.at);
    const preview = session.previewWorld();
    // Both halves of "the game would accept it": the constraint rules AND the
    // world-is-the-clock rule. A rewrite that rebuilds the identical voxels is
    // refused by commit(), so a bot that kept it as a candidate would burn its
    // whole budget pressing a button the game ignores.
    const legal = session.validateDraft(preview).legal && session.wouldChangeWorld(preview);
    for (const cell of rewrite) session.toggle(cell.view, cell.at);
    if (legal) out.push(rewrite);
  }
  return out;
}

/** The score the session would reach if this rewrite were committed. */
function scoreAfter(session: GameSession, rewrite: Rewrite): number {
  for (const cell of rewrite) session.toggle(cell.view, cell.at);
  const preview = session.previewWorld();
  // Mirror commit(): residents walk only because the world changed.
  const next = session.wouldChangeWorld(preview)
    ? session.level.residents.map((def) => {
      const runtime = session.progress.residents.find((r) => r.id === def.id);
      if (!runtime) throw new Error(`Unknown resident: ${def.id}`);
      return advanceResidentOnVoxels(def, runtime, preview.voxels).runtime;
    })
    : [...session.progress.residents];
  const score = scoreOf(session.level, next, preview.voxels);
  for (const cell of rewrite) session.toggle(cell.view, cell.at);
  return score;
}

function commitRewrite(session: GameSession, rewrite: Rewrite): boolean {
  for (const cell of rewrite) session.toggle(cell.view, cell.at);
  return session.commit().ok;
}

/**
 * One step ahead, always: take the rewrite that helps most right now, never
 * look further, never undo. This is the player the first pages are written
 * for, and the one a page must NOT silently require more than.
 */
export function runGreedy(levelId: string, maxCells = 2, limit = 16): BotRun {
  const session = new GameSession(levelId);
  let writes = 0;
  while (!session.isComplete() && writes < limit) {
    const current = scoreOf(session.level, session.progress.residents, session.world.voxels);
    let best: Rewrite | undefined;
    let bestScore = current;
    for (const rewrite of legalRewrites(session, maxCells)) {
      const score = scoreAfter(session, rewrite);
      if (score > bestScore) {
        bestScore = score;
        best = rewrite;
      }
    }
    if (!best) return { policy: 'greedy', solved: false, writes, stuck: true };
    // A refused commit means the bot's model of the rules diverged from the
    // game. Report it as stuck instead of pressing the same button forever.
    if (!commitRewrite(session, best)) return { policy: 'greedy', solved: false, writes, stuck: true };
    writes += 1;
  }
  return { policy: 'greedy', solved: session.isComplete(), writes, stuck: false };
}

/** Luck: any legal rewrite, chosen at random. A page this bot solves is a page
 *  a player can stumble through; a page it never solves is not unfair, only
 *  closed to guessing. */
export function runRandom(levelId: string, rng: () => number, budget: number): BotRun {
  const session = new GameSession(levelId);
  let writes = 0;
  while (!session.isComplete() && writes < budget) {
    const rewrites = legalRewrites(session, 1);
    if (rewrites.length === 0) break;
    if (!commitRewrite(session, rewrites[Math.floor(rng() * rewrites.length)])) break;
    writes += 1;
  }
  return { policy: 'random', solved: session.isComplete(), writes, stuck: false };
}

/**
 * The hint button, pressed every time. This is the strongest end-to-end
 * statement the game can make about itself: from the opening position of every
 * page, the hint the player is offered is a rewrite the game accepts, and
 * following it lands the level in exactly `minWrites`.
 */
export function runHint(levelId: string, limit = 16): BotRun {
  const session = new GameSession(levelId);
  let writes = 0;
  while (!session.isComplete() && writes < limit) {
    const hint = nextHint(session.level, session.world.drawings, session.progress.residents);
    if (!hint) break;
    for (const cell of hint.cells) session.setPixel(cell.view, [cell.a, cell.b], cell.on);
    // A refused hint is a real bug, and a stuck bot is how it surfaces.
    if (!session.commit().ok) break;
    writes += 1;
  }
  return { policy: 'hint', solved: session.isComplete(), writes, stuck: false };
}

/**
 * Rewrites from the opening position that leave NO solution at all — the
 * player must undo or reset to get out. Undo exists precisely because these
 * exist; a page with many of them is a page that punishes experimentation.
 */
export function findTraps(levelId: string, maxDepth = 8): TrapReport {
  const session = new GameSession(levelId);
  const rewrites = legalRewrites(session, 1);
  const trapMoves: Rewrite[] = [];
  for (const rewrite of rewrites) {
    commitRewrite(session, rewrite);
    const stranded = !session.isComplete()
      && solve(session.level, session.world.drawings, session.progress.residents, maxDepth) === undefined;
    session.undo();
    if (stranded) trapMoves.push(rewrite);
  }
  return { legal: rewrites.length, traps: trapMoves.length, trapMoves };
}

export interface AnalyzeOptions {
  readonly trials?: number;
  /** Rewrites a random walker may spend before it is called a failure. */
  readonly budget?: number;
  readonly seed?: number;
  readonly traps?: boolean;
}

/** The full fingerprint of one page. Deterministic: same seed, same numbers. */
export function analyze(levelId: string, options: AnalyzeOptions = {}): Difficulty {
  const { trials = 200, budget = 12, seed = 20261208, traps = true } = options;
  const session = new GameSession(levelId);
  const { level } = session;
  const first = legalRewrites(session, 1);
  const rng = mulberry32(seed);
  let solved = 0;
  let writes = 0;
  for (let i = 0; i < trials; i += 1) {
    const run = runRandom(levelId, rng, budget);
    if (run.solved) solved += 1;
    writes += run.writes;
  }
  const editables = VIEWS.reduce((n, view) => n + (level.editable[view]?.length ?? 0), 0);
  return {
    id: level.id,
    title: level.title,
    minWrites: level.minWrites,
    editables,
    legalFirstMoves: first.length,
    traps: traps ? findTraps(levelId).traps : 0,
    greedy1: runGreedy(levelId, 1),
    greedy2: runGreedy(levelId, 2),
    greedy3: runGreedy(levelId, 3),
    hint: runHint(levelId),
    randomSolveRate: solved / trials,
    randomMeanWrites: writes / trials,
  };
}

/** Every campaign page, in order: the ramp, as the bots see it. */
export function campaignDifficulty(options: AnalyzeOptions = {}): Difficulty[] {
  return LEVELS.map((level) => analyze(level.id, options));
}
