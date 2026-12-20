/**
 * Next-write hint search: the same exhaustive search the solvability tests run,
 * lifted into core so the game can answer "what should I change next?".
 *
 * The state space is small by design (editable pixels are few: 2 for L01, 8 for
 * L05/06), so an exact search is affordable on demand. Every drawing state is
 * built ONCE as a voxel world, then a BFS over (world, resident signature)
 * finds the shortest remaining sequence of rewrites. The first transition of
 * that sequence is the hint.
 *
 * The search is grouped by WORLD, not by drawing mask: most of the 2^n masks
 * build exactly the same voxels (a pixel that no other view agrees with changes
 * nothing), and a mask that rebuilds the world a node already stands in is a
 * wasted rewrite that can never appear in a shortest solution. Collapsing both
 * cases took the L06 hint from ~250 ms to a few ms, which matters because the
 * engine worker is single-threaded and a slow hint stalls the frame.
 *
 * Nothing here mutates a session: the caller passes the committed drawings and
 * the current resident progress, and gets back the cells to toggle.
 */
import type { Coord2, LevelData, ResidentRuntime, ViewKind } from './types';
import { advanceResidentOnVoxels } from './pathfinding';
import { computeDynamic, initialDrawings, key2, key3, parseKey3, VIEWS } from './voxel';

/** One drawing cell the hint asks the player to change. */
export interface HintCell {
  readonly view: ViewKind;
  readonly a: number;
  readonly b: number;
  /** The state the cell must be in for this rewrite. */
  readonly on: boolean;
}

/**
 * What ONE rewrite of a shortest solution accomplishes, in resident terms.
 *
 * The hint tiers need this: the first tier may tell the player what a rewrite
 * is FOR ("resident A reaches checkpoint 1") without naming a single cell, and
 * only the last tier may hand over the cells themselves.
 */
export interface StepEffect {
  /** Residents that advance to their next target without arriving. */
  readonly advanced: readonly string[];
  /** Residents that reach their goal on this rewrite. */
  readonly arrived: readonly string[];
}

export interface Hint {
  /** Cells to toggle before the next rewrite. */
  readonly cells: readonly HintCell[];
  /** Rewrites still needed from here, including this one. */
  readonly remaining: number;
  /** What the hinted rewrite accomplishes. */
  readonly effect: StepEffect;
}

/** A whole shortest solution: one entry per rewrite, in order. */
export interface Solution {
  readonly steps: readonly (readonly HintCell[])[];
  readonly effects: readonly StepEffect[];
  readonly remaining: number;
}

interface World {
  readonly voxels: Set<string>;
  readonly legal: boolean;
  /** Identity of the built world: two masks with the same key are one rewrite. */
  readonly key: string;
}

/** Compare the resident runtimes before and after one rewrite. */
function effectOf(before: readonly ResidentRuntime[], after: readonly ResidentRuntime[]): StepEffect {
  const advanced: string[] = [];
  const arrived: string[] = [];
  for (const a of after) {
    const b = before.find((r) => r.id === a.id);
    if (!b) continue;
    if (a.arrived && !b.arrived) arrived.push(a.id);
    else if (!a.arrived && (a.checkpointIndex > b.checkpointIndex
      || a.position.join(',') !== b.position.join(','))) advanced.push(a.id);
  }
  return { advanced, arrived };
}

const signature = (rs: readonly ResidentRuntime[]): string =>
  rs.map((r) => `${r.id}:${r.position.join(',')}:${r.checkpointIndex}:${r.arrived ? 1 : 0}`).join('|');

const popcount = (n: number): number => {
  let v = n;
  let count = 0;
  while (v) { v &= v - 1; count += 1; }
  return count;
};

/** Every editable pixel, in a stable order; bit i of a mask is editables[i]. */
function editableCells(level: LevelData): { view: ViewKind; at: Coord2 }[] {
  const out: { view: ViewKind; at: Coord2 }[] = [];
  for (const view of VIEWS) for (const at of level.editable[view]) out.push({ view, at });
  return out;
}

// Each candidate voxel has exactly three authors. Intersecting the fully
// enabled views once gives all candidates, including the always-on ones.
// A candidate exists in a mask iff all its editable authors are enabled.
const worldCache = new WeakMap<LevelData, World[]>();
function enumerateWorlds(level: LevelData, editables: ReturnType<typeof editableCells>): World[] {
  const cached = worldCache.get(level);
  if (cached) return cached;
  const initial = initialDrawings(level);
  const drawings = {
    F: { cells: new Set(initial.F.cells) }, T: { cells: new Set(initial.T.cells) }, S: { cells: new Set(initial.S.cells) },
  };
  const bits: Record<ViewKind, Map<string, number>> = { F: new Map(), T: new Map(), S: new Map() };
  editables.forEach(({ view, at }, i) => {
    const k = key2(...at);
    drawings[view].cells.add(k);
    bits[view].set(k, 1 << i);
  });
  const fixed = new Set(level.fixed.map(c => key3(...c)));
  const protectedKeys = level.protectedCells.map(c => key3(...c));
  const candidates = [...computeDynamic(drawings, level.size)].filter(k => !fixed.has(k)).map(k => {
    const [x, y, z] = parseKey3(k);
    const required = (bits.F.get(key2(x, y)) ?? 0) | (bits.T.get(key2(x, z)) ?? 0)
      | (bits.S.get(key2(z, y)) ?? 0);
    return { k, required };
  });
  const distinct = new Map<string, World>();
  const worlds: World[] = [];
  for (let mask = 0; mask < 1 << editables.length; mask += 1) {
    const dynamic: string[] = [];
    for (const { k, required } of candidates) if ((mask & required) === required) dynamic.push(k);
    const key = dynamic.join(';');
    let world = distinct.get(key);
    if (!world) {
      const voxels = new Set([...fixed, ...dynamic]);
      world = { key, voxels, legal: !protectedKeys.some(k => voxels.has(k)) };
      distinct.set(key, world);
    }
    worlds.push(world);
  }
  // Levels are immutable. Don't retain enormous tables for debug puzzles.
  if (worlds.length <= 4096) worldCache.set(level, worlds);
  return worlds;
}

/**
 * The whole shortest solution from the CURRENT position.
 *
 * `drawings` are the COMMITTED drawings (not the draft): a solution must
 * describe rewrites that are legal from the world as it stands, and the
 * player's uncommitted edits are not part of that world. Returns undefined
 * when no solution exists within `maxDepth` rewrites, which also covers the
 * case where the level is already solved.
 *
 * The generator, the minWrites assertions and the hint tiers all read this;
 * `nextHint` is its first step.
 */
export function solve(
  level: LevelData,
  drawings: Readonly<Record<ViewKind, { readonly cells: ReadonlySet<string> }>>,
  residents: readonly ResidentRuntime[],
  maxDepth = 6,
): Solution | undefined {
  if (residents.every((r) => r.arrived)) return undefined;
  const editables = editableCells(level);
  if (editables.length === 0 || editables.length > 20) return undefined;
  const worlds = enumerateWorlds(level, editables);

  const startMask = editables.reduce(
    (m, e, i) => (drawings[e.view].cells.has(key2(e.at[0], e.at[1])) ? m | (1 << i) : m),
    0,
  );

  // One representative mask per distinct world. Rule 1 of validateDraft (no
  // voxel in protected space) is a property of the world, so an illegal world
  // is dropped here and can never be a transition. Among masks that build the
  // same world the solution asks for the fewest cell changes from where the
  // player stands, because every one of them costs the same single rewrite.
  const byWorld = new Map<string, number>();
  for (let mask = 0; mask < worlds.length; mask += 1) {
    const w = worlds[mask];
    if (!w.legal) continue;
    const prev = byWorld.get(w.key);
    if (prev === undefined || popcount(mask ^ startMask) < popcount(prev ^ startMask)) byWorld.set(w.key, mask);
  }
  const transitions = [...byWorld.values()];

  // Advancing a resident depends only on (world, resident state), and the BFS
  // revisits the same pairs from different nodes; the memo keeps each BFS to
  // one run per pair instead of one per node.
  const advanceMemo = new Map<string, ResidentRuntime>();
  const advance = (def: LevelData['residents'][number], rt: ResidentRuntime, worldKey: string, voxels: Set<string>) => {
    const memoKey = `${worldKey}|${rt.id}|${rt.position.join(',')}|${rt.checkpointIndex}`;
    let next = advanceMemo.get(memoKey);
    if (!next) {
      next = advanceResidentOnVoxels(def, rt, voxels).runtime;
      advanceMemo.set(memoKey, next);
    }
    return next;
  };

  interface Node { world: string; rs: ResidentRuntime[]; depth: number; mask: number | undefined; parent: number }
  const startWorld = worlds[startMask].key;
  const seen = new Set<string>([`${startWorld}|${signature(residents)}`]);
  const queue: Node[] = [{ world: startWorld, rs: [...residents], depth: 0, mask: undefined, parent: -1 }];
  let head = 0;
  while (head < queue.length) {
    const node = queue[head++];
    if (node.depth >= maxDepth) continue;
    for (const target of transitions) {
      const w = worlds[target];
      // A rewrite that rebuilds the world the node already stands in changes
      // nothing: it costs a write and moves nobody, so no shortest solution
      // contains it.
      if (w.key === node.world) continue;
      // Rules 2 and 3: nobody may lose the block under their feet or be
      // covered by a new one.
      const supported = node.rs.every((r) => {
        const [x, y, z] = r.position;
        return w.voxels.has(key3(x, y, z)) && !w.voxels.has(key3(x, y + 1, z));
      });
      if (!supported) continue;
      const next = level.residents.map((def) => {
        const rt = node.rs.find((r) => r.id === def.id);
        if (!rt) throw new Error(`Unknown resident: ${def.id}`);
        return advance(def, rt, w.key, w.voxels);
      });
      if (next.every((r) => r.arrived)) {
        // Walk the parent chain back to the root: the candidate plus every
        // ancestor that changed the world contributes one rewrite.
        const chain: Node[] = [];
        for (let at = head - 1; at >= 0; at = queue[at].parent) {
          if (queue[at].mask !== undefined) chain.push(queue[at]);
        }
        chain.reverse();
        const masks = [...chain.map((n) => n.mask!), target];
        // Each node stores the residents AFTER the rewrite that reached it, so
        // the effect of step i is the difference between two neighbours.
        const effects: StepEffect[] = [];
        let before = residents;
        for (let i = 0; i < masks.length; i += 1) {
          const after = i < chain.length ? chain[i].rs : next;
          effects.push(effectOf(before, after));
          before = after;
        }
        return {
          steps: stepsFromMasks(editables, startMask, masks),
          effects,
          remaining: masks.length,
        };
      }
      const key = `${w.key}|${signature(next)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ world: w.key, rs: next, depth: node.depth + 1, mask: target, parent: head - 1 });
    }
  }
  return undefined;
}

/** The cells each rewrite toggles, from the mask sequence the BFS found. */
function stepsFromMasks(
  editables: readonly { view: ViewKind; at: Coord2 }[],
  startMask: number,
  masks: readonly number[],
): HintCell[][] {
  const steps: HintCell[][] = [];
  let from = startMask;
  for (const to of masks) {
    steps.push(editables
      .map((e, i) => ({ e, i }))
      .filter(({ i }) => ((to >> i) & 1) !== ((from >> i) & 1))
      .map(({ e, i }) => ({
        view: e.view, a: e.at[0], b: e.at[1], on: ((to >> i) & 1) === 1,
      })));
    from = to;
  }
  return steps;
}

/**
 * The first rewrite of a shortest solution from the CURRENT position.
 * Kept as its own export because the hint button and the tests speak in
 * "cells + remaining", not in whole solutions.
 */
export function nextHint(
  level: LevelData,
  drawings: Readonly<Record<ViewKind, { readonly cells: ReadonlySet<string> }>>,
  residents: readonly ResidentRuntime[],
  maxDepth = 6,
): Hint | undefined {
  const solution = solve(level, drawings, residents, maxDepth);
  if (!solution) return undefined;
  return {
    cells: solution.steps[0],
    remaining: solution.remaining,
    effect: solution.effects[0],
  };
}
