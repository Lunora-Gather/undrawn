/**
 * Phase quick-reference, derived from level data by a core pure function.
 *
 * A phase is one editable F column gate paired with one editable S row gate.
 * Turning both on creates exactly one voxel, because V = F AND T AND S. This
 * module lives in `core` (engine-agnostic, unit-testable) instead of inside
 * the engine pack, and it never assumes the gate row is y=0: the row is read
 * from the real F/S coordinates (#26).
 *
 * A candidate is only a real phase if the voxel it would create is:
 *   - permitted by a fixed-on T(x,z) cell,
 *   - NOT in protected space (mixing two phases must create a ghost voxel),
 *   - NOT already a fixed block (otherwise the gate changes nothing),
 *   - NOT inside any resident's body space (otherwise the bridge is unusable).
 */
import type { LevelData } from './types';
import { key2, key3 } from './voxel';

export interface Phase {
  /** F column gate: F(f, y). */
  readonly f: number;
  /** S row gate: S(s, y). */
  readonly s: number;
  /** Shared drawing row, read from level data instead of hard-coded to 0. */
  readonly y: number;
  /** The dynamic voxel "x,y,z" this phase would create. */
  readonly at: string;
}

export function levelPhases(level: LevelData): Phase[] {
  const tOn = new Set((level.fixedOn.T ?? []).map(([x, z]) => key2(x, z)));
  const protectedKeys = new Set(level.protectedCells.map(([x, y, z]) => key3(x, y, z)));
  const fixedKeys = new Set(level.fixed.map(([x, y, z]) => key3(x, y, z)));
  const bodyKeys = new Set<string>();
  for (const resident of level.residents) {
    for (const cell of [resident.start, resident.goal, ...resident.checkpoints]) {
      bodyKeys.add(key3(cell[0], cell[1] + 1, cell[2]));
    }
  }

  const out: Phase[] = [];
  for (const [x, fy] of level.editable.F) {
    for (const [z, sy] of level.editable.S) {
      // F(x,y) and S(z,y) must describe the same world row y.
      if (fy !== sy) continue;
      // A fixed-on T(x,z) is guaranteed to be available without an extra gate.
      if (!tOn.has(key2(x, z))) continue;
      const at = key3(x, fy, z);
      if (protectedKeys.has(at) || fixedKeys.has(at) || bodyKeys.has(at)) continue;
      out.push({ f: x, s: z, y: fy, at });
    }
  }
  // Deterministic order for the quick-reference and for snapshot assertions.
  return out.sort((a, b) => a.y - b.y || a.f - b.f || a.s - b.s);
}
