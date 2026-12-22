/**
 * Post-rewrite diagnosis for UNDRAWN.
 *
 * A legal submission can still leave a resident stranded: the player then sees
 * "世界已重构" and has to infer the missing bridge from the 3D scene alone.
 * This module explains WHY using only the committed world and the real BFS
 * target. It never changes game state.
 *
 * The old implementation walked a straight geometric line (ignoring support
 * and body space) and named its first gap in a definite voice. That lied
 * whenever the real BFS would have detoured. Here we grow the SAME reachable
 * set `findPathOnVoxels` uses: the neighbour order and the body-space test are
 * imported from `pathfinding.ts` rather than copied, so a future movement-rule
 * change cannot make a hint drift from the real BFS. Then we name the boundary
 * cell closest to the target: the voxel that actually holds the connected
 * component back. The wording is a suggestion, because the player may solve it
 * another way.
 */
import type { Coord3, LevelData, Progress, ResidentRuntime, WorldState } from './types';
import { bodyClear, findPath, nextTarget, WALK_NEIGHBORS } from './pathfinding';
import { key2, key3 } from './voxel';

export interface StuckReport {
  readonly residentId: string;
  readonly position: Coord3;
  readonly target: Coord3;
  readonly targetKind: 'checkpoint' | 'goal';
  readonly checkpointIndex: number;
  /** Boundary cell of the BFS reachable set that has no support voxel. */
  readonly missing: Coord3 | null;
  /** Boundary voxel above the reachable set that would occupy the body. */
  readonly blocked: Coord3 | null;
  readonly text: string;
}

const fmt = (c: Coord3): string => `(${c.join(',')})`;

interface BoundaryCell {
  readonly at: Coord3;
  readonly reason: 'support' | 'body';
  /** Manhattan distance from this boundary cell to the target. */
  readonly toward: number;
  /** BFS depth of the reachable cell that exposed it (stable tie-break). */
  readonly depth: number;
}

/**
 * Grow the reachable component with the exact movement rules of the BFS, then
 * pick the unusable neighbour nearest the target. Returns the first real gap
 * of the connected component, never a cell on an imaginary straight line.
 */
export function reachableGap(
  start: Coord3,
  target: Coord3,
  voxels: ReadonlySet<string>,
  size: readonly [number, number, number],
  world?: Pick<WorldState, 'drawings' | 'locked' | 'protectedSpace' | 'fixed'>,
): { missing: Coord3 | null; blocked: Coord3 | null } {
  const [sx, , sz] = size;
  const y = start[1];
  if (target[1] !== y) return { missing: null, blocked: null };
  const startKey = key3(...start);

  if (!voxels.has(startKey)) return { missing: [start[0], y, start[2]], blocked: null };
  if (!bodyClear(start, voxels)) {
    return { missing: null, blocked: [start[0], y + 1, start[2]] };
  }

  const depthByKey = new Map<string, number>([[startKey, 0]]);
  const queue: Coord3[] = [start];
  const boundary: BoundaryCell[] = [];
  // A hole in the ground may be a permanent void. Check the three
  // projections before recommending a stroke the editor cannot make.
  const available = (view: 'F' | 'T' | 'S', a: number, b: number) => {
    const k = key2(a, b);
    return !world?.locked[view].has(k) || world.drawings[view].cells.has(k);
  };
  let head = 0;
  while (head < queue.length) {
    const [x, , z] = queue[head++];
    const depth = depthByKey.get(key3(x, y, z))!;
    for (const [dx, dz] of WALK_NEIGHBORS) {
      const nx = x + dx, nz = z + dz;
      if (nx < 0 || nx >= sx || nz < 0 || nz >= sz) continue;
      const nk = key3(nx, y, nz);
      if (depthByKey.has(nk)) continue;
      const toward = Math.abs(nx - target[0]) + Math.abs(nz - target[2]);
      if (world?.fixed.has(key3(nx, y + 1, nz))) continue;
      if (!voxels.has(nk) && (world?.protectedSpace.has(nk)
        || !available('F', nx, y) || !available('T', nx, nz) || !available('S', nz, y))) continue;
      if (!voxels.has(nk)) {
        boundary.push({ at: [nx, y, nz], reason: 'support', toward, depth });
      } else if (!bodyClear([nx, y, nz], voxels)) {
        boundary.push({ at: [nx, y + 1, nz], reason: 'body', toward, depth });
      } else {
        depthByKey.set(nk, depth + 1);
        queue.push([nx, y, nz]);
      }
    }
  }
  if (boundary.length === 0) return { missing: null, blocked: null };
  boundary.sort((a, b) => a.toward - b.toward || a.depth - b.depth
    || key3(...a.at).localeCompare(key3(...b.at)));
  const winner = boundary[0];
  return winner.reason === 'support'
    ? { missing: winner.at, blocked: null }
    : { missing: null, blocked: winner.at };
}

/** One report per resident that has NOT arrived, in level definition order. */
export function diagnoseStuck(
  level: LevelData,
  progress: Progress,
  world: WorldState,
): StuckReport[] {
  const out: StuckReport[] = [];
  for (const def of level.residents) {
    const runtime: ResidentRuntime | undefined =
      progress.residents.find((r) => r.id === def.id);
    if (!runtime || runtime.arrived) continue;
    const target = nextTarget(def, runtime);
    const isCheckpoint = runtime.checkpointIndex < def.checkpoints.length;
    const targetKind = isCheckpoint ? 'checkpoint' : 'goal';
    const label = isCheckpoint ? `检查点 ${runtime.checkpointIndex + 1}` : '终点';
    const name = `居民 ${def.id.toUpperCase()}`;
    const base = `${name} 去${label} ${fmt(target)}`;

    let missing: Coord3 | null = null;
    let blocked: Coord3 | null = null;
    let text: string;
    if (findPath(runtime.position, target, world)) {
      // A rewrite advances at most one stop. The next leg may already
      // be clear when a resident reaches a checkpoint.
      text = `${base}：通路已连上 · 每次改写只走一站，下次记得留住这段路`;
    } else {
      const gap = reachableGap(runtime.position, target, world.voxels, level.size, world);
      missing = gap.missing;
      blocked = gap.blocked;
      if (gap.missing) {
        text = `${base}：${fmt(gap.missing)} 缺少支撑方块 · 可尝试让该处亮起`;
      } else if (gap.blocked) {
        text = `${base}：${fmt(gap.blocked)} 的方块挡住身体 · 可尝试移开它`;
      } else {
        text = `${base}：当前世界没有连通的路径 · 可尝试补一段桥`;
      }
    }
    out.push({
      residentId: def.id, position: runtime.position, target, targetKind,
      checkpointIndex: runtime.checkpointIndex, missing, blocked, text,
    });
  }
  return out;
}

export interface RouteGap {
  voxel: string;
  missing: boolean;
}

/**
 * UI-ready lines. Two is enough: more would cover the blocks with text. The
 * hidden residents are still counted so the player is never misled into
 * thinking only the two named ones are stranded.
 */
export function routeFeedback(
  level: LevelData,
  progress: Progress,
  world: WorldState,
  limit = 2,
): { stuck: string[]; routeGaps: RouteGap[] } {
  const all = diagnoseStuck(level, progress, world);
  const visible = all.slice(0, limit);
  const lines = visible.map((r) => r.text);
  // Offer navigation only for coordinates the player can already read.
  const routeGaps: RouteGap[] = [];
  for (const { missing, blocked } of visible) {
    const at = missing ?? blocked;
    if (at) routeGaps.push({ voxel: key3(...at), missing: !!missing });
  }
  const hidden = all.length - lines.length;
  if (hidden > 0 && lines.length > 0) {
    lines[lines.length - 1] += ` …另有 ${hidden} 位居民未抵达`;
  }
  return { stuck: lines, routeGaps };
}
