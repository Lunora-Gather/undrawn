/**
 * Deterministic BFS on a 4-neighbour, same-height grid.
 * A resident stands ON a support voxel: its body occupies (x, y+1, z).
 * A move to a neighbour is legal only if:
 *   - the neighbour voxel exists (solid support, no floating),
 *   - the resident's body at the neighbour is not blocked by a voxel,
 *   - the move is planar (no jump/climb/diagonal).
 */
import type { Coord3, Resident, ResidentRuntime, WorldState } from './types';
import { key3, parseKey3 } from './voxel';

/** Deterministic planar step order: -x, +x, -z, +z. Diagnosis grows the same
 *  reachable set, so it imports this instead of keeping a hand-copied list. */
export const WALK_NEIGHBORS: readonly (readonly [number, number])[] =
  [[-1, 0], [1, 0], [0, -1], [0, 1]];

/** A resident's body occupies the cell directly above its support voxel. */
export function bodyClear(at: Coord3, voxels: ReadonlySet<string>): boolean {
  return !voxels.has(key3(at[0], at[1] + 1, at[2]));
}

/**
 * BFS over a plain voxel set. `findPath` and off-line solvability searches
 * share this signature, so no test has to forge a WorldState with a cast.
 */
export function findPathOnVoxels(
  start: Coord3,
  goal: Coord3,
  voxels: ReadonlySet<string>,
): Coord3[] | undefined {
  const startKey = key3(...start);
  const goalKey = key3(...goal);
  if (startKey === goalKey) return bodyClear(start, voxels) ? [start] : undefined;
  if (!voxels.has(startKey)) return undefined;
  if (!voxels.has(goalKey)) return undefined;
  if (!bodyClear(start, voxels)) return undefined;
  if (!bodyClear(goal, voxels)) return undefined;

  const queue: Coord3[] = [start];
  const cameFrom = new Map<string, string | null>([[startKey, null]]);
  let head = 0;

  while (head < queue.length) {
    const [x, y, z] = queue[head++];
    for (const [dx, dz] of WALK_NEIGHBORS) {
      const next: Coord3 = [x + dx, y, z + dz];
      const k = key3(...next);
      if (cameFrom.has(k)) continue;
      if (!voxels.has(k)) continue; // no support -> no move
      if (!bodyClear(next, voxels)) continue; // wall in body space
      cameFrom.set(k, key3(x, y, z));
      if (k === goalKey) return reconstruct(cameFrom, goalKey);
      queue.push(next);
    }
  }
  return undefined;
}

/** World-level convenience wrapper; the BFS itself only needs the voxel set. */
export function findPath(
  start: Coord3,
  goal: Coord3,
  world: WorldState,
): Coord3[] | undefined {
  return findPathOnVoxels(start, goal, world.voxels);
}

function reconstruct(cameFrom: Map<string, string | null>, end: string): Coord3[] {
  const path: Coord3[] = [];
  let cursor: string | null = end;
  while (cursor !== null) {
    path.push(parseKey3(cursor));
    cursor = cameFrom.get(cursor) ?? null;
  }
  return path.reverse();
}

/** Next target for a resident: next checkpoint in order, else final goal. */
export function nextTarget(resident: Resident, runtime: ResidentRuntime): Coord3 {
  return resident.checkpoints[runtime.checkpointIndex] ?? resident.goal;
}

/**
 * Advance one resident as far as its current target.
 * Returns the updated runtime and the traversed path (excluding the starting cell).
 * If no path exists, the resident stays put.
 */
export function advanceResidentOnVoxels(
  resident: Resident,
  runtime: ResidentRuntime,
  voxels: ReadonlySet<string>,
): { runtime: ResidentRuntime; path: Coord3[] } {
  if (runtime.arrived) return { runtime, path: [] };
  const target = nextTarget(resident, runtime);
  const path = findPathOnVoxels(runtime.position, target, voxels);
  if (!path) return { runtime, path: [] };
  const final = path[path.length - 1];
  const isCheckpoint = runtime.checkpointIndex < resident.checkpoints.length;
  const arrived = !isCheckpoint && key3(...final) === key3(...resident.goal);
  return {
    runtime: {
      id: runtime.id,
      position: final,
      checkpointIndex: isCheckpoint ? runtime.checkpointIndex + 1 : runtime.checkpointIndex,
      arrived,
    },
    path: path.slice(1),
  };
}

export function advanceResident(
  resident: Resident,
  runtime: ResidentRuntime,
  world: WorldState,
): { runtime: ResidentRuntime; path: Coord3[] } {
  return advanceResidentOnVoxels(resident, runtime, world.voxels);
}

/** One resident's answer to "if the draft were committed, where would I walk?" */
export interface ReachPreview {
  readonly id: string;
  /** The cell it would walk to next: its next checkpoint, else its goal. */
  readonly target: Coord3;
  /** Cells it would traverse, excluding the one it stands on; empty = it cannot move. */
  readonly path: Coord3[];
  /** Already home: there is nothing left to walk. */
  readonly arrived: boolean;
}

/**
 * The commit's own BFS, evaluated one step early against a throwaway world.
 *
 * `world` is normally `session.previewWorld()`, so this is a pure read: it
 * never mutates progress and never commits. It exists because the alternative
 * for the player is "commit and watch": a rewrite that turns out to move
 * nobody costs a write against par and an animation, when the answer was
 * already knowable from the draft.
 */
export function previewReach(
  level: { readonly residents: readonly Resident[] },
  progress: { readonly residents: readonly ResidentRuntime[] },
  world: { readonly voxels: ReadonlySet<string> },
): ReachPreview[] {
  return level.residents.map((def) => {
    const runtime = progress.residents.find((r) => r.id === def.id);
    if (!runtime) throw new Error(`Unknown resident: ${def.id}`);
    const target = nextTarget(def, runtime);
    if (runtime.arrived) return { id: def.id, target, path: [], arrived: true };
    const path = findPathOnVoxels(runtime.position, target, world.voxels);
    return { id: def.id, target, path: path ? path.slice(1) : [], arrived: false };
  });
}
