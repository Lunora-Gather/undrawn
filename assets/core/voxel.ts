/**
 * The mathematical heart of UNDRAWN.
 * V(x,y,z) = F(x,y) AND T(x,z) AND S(z,y)
 *
 * Drawings are world-generation constraints, not projections of real objects.
 * Turning on a pixel only permits matter in the corresponding line of space;
 * a voxel exists only when all three drawings agree.
 */
import type {
  Coord2, Coord3, Drawing, LevelData, ViewDraft, ViewKind, WorldState,
} from './types';

export const VIEWS: readonly ViewKind[] = ['F', 'T', 'S'];

export function key2(a: number, b: number): string {
  return `${a},${b}`;
}

export function key3(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

/** Parse a key without letting malformed data leak NaN into world coordinates. */
function parseCoords(key: string, count: number, label: string): number[] {
  const parts = key.split(',');
  if (parts.length !== count || parts.some((p) => !/^-?\d+$/.test(p.trim()))) {
    throw new Error(`Invalid ${label} key: "${key}"`);
  }
  const values = parts.map(Number);
  if (values.some((v) => !Number.isSafeInteger(v))) {
    throw new Error(`Invalid ${label} key: "${key}"`);
  }
  return values;
}

export function parseKey2(key: string): Coord2 {
  const [a, b] = parseCoords(key, 2, '2D');
  return [a, b];
}

export function parseKey3(key: string): Coord3 {
  const [x, y, z] = parseCoords(key, 3, '3D');
  return [x, y, z];
}

function drawingOf(
  coords: readonly Coord2[] | undefined,
  fixedOn: readonly Coord2[] | undefined,
): Drawing {
  const cells = new Set<string>();
  for (const [a, b] of coords ?? []) cells.add(key2(a, b));
  for (const [a, b] of fixedOn ?? []) cells.add(key2(a, b));
  return { cells };
}

/** Build the initial drawings of a level.
 * Editable cells start off unless listed in initialOn; locked-on cells start on.
 * All other cells are permanently off. */
export function initialDrawings(level: LevelData): Record<ViewKind, Drawing> {
  return {
    F: drawingOf(level.initialOn?.F, level.fixedOn.F),
    T: drawingOf(level.initialOn?.T, level.fixedOn.T),
    S: drawingOf(level.initialOn?.S, level.fixedOn.S),
  };
}

/** Locked cells cannot be toggled by the player. */
export function lockedCells(level: LevelData): Record<ViewKind, ReadonlySet<string>> {
  const out = {} as Record<ViewKind, Set<string>>;
  for (const view of VIEWS) {
    const set = new Set<string>();
    for (const [a, b] of level.fixedOn[view] ?? []) set.add(key2(a, b));
    // Every non-editable cell is also locked (fixed off).
    const editables = new Set((level.editable[view] ?? []).map(([a, b]) => key2(a, b)));
    const { size } = level;
    const [d0, d1] = view === 'F' ? [size[0], size[1]]
      : view === 'T' ? [size[0], size[2]] : [size[2], size[1]];
    for (let a = 0; a < d0; a += 1) {
      for (let b = 0; b < d1; b += 1) {
        const k = key2(a, b);
        if (!editables.has(k)) set.add(k);
      }
    }
    out[view] = set;
  }
  return out;
}

export function draftFromDrawings(drawings: Readonly<Record<ViewKind, Drawing>>): ViewDraft {
  return {
    F: new Set(drawings.F.cells),
    T: new Set(drawings.T.cells),
    S: new Set(drawings.S.cells),
  };
}

export function drawingsFromDraft(draft: ViewDraft): Record<ViewKind, Drawing> {
  return {
    F: { cells: new Set(draft.F) },
    T: { cells: new Set(draft.T) },
    S: { cells: new Set(draft.S) },
  };
}

/**
 * Recompute all dynamic voxels. Called only when drawings change, never per frame.
 * Returns a deterministic set regardless of iteration order.
 */
export function computeDynamic(
  drawings: Readonly<Record<ViewKind, Drawing>>,
  size: readonly [number, number, number],
): Set<string> {
  const result = new Set<string>();
  const [sx, sy, sz] = size;
  const { F, T, S } = drawings;
  for (let x = 0; x < sx; x += 1) {
    for (let y = 0; y < sy; y += 1) {
      if (!F.cells.has(key2(x, y))) continue;
      for (let z = 0; z < sz; z += 1) {
        if (!T.cells.has(key2(x, z))) continue;
        if (!S.cells.has(key2(z, y))) continue;
        result.add(key3(x, y, z));
      }
    }
  }
  return result;
}

/**
 * The final world is the union of fixed blocks and dynamic voxels.
 * `locked` depends only on the level, so a long-lived session may pass its
 * cached copy instead of re-scanning all three drawing matrices on every
 * preview (hover alone can call buildWorld several times per frame).
 */
export function buildWorld(
  drawings: Readonly<Record<ViewKind, Drawing>>,
  level: LevelData,
  locked?: Readonly<Record<ViewKind, ReadonlySet<string>>>,
): WorldState {
  const dynamic = computeDynamic(drawings, level.size);
  const fixed = new Set(level.fixed.map(([x, y, z]) => key3(x, y, z)));
  const voxels = new Set([...fixed, ...dynamic]);
  return {
    drawings,
    dynamic,
    fixed,
    voxels,
    locked: locked ?? lockedCells(level),
    protectedSpace: new Set(level.protectedCells.map(([x, y, z]) => key3(x, y, z))),
  };
}

/**
 * Find the cells a drawing pixel controls: the full line of space it permits.
 * Hovering F(x,y) highlights every (x,y,z) for z in [0,sz);
 * T(x,z) highlights every (x,y,z) for y in [0,sy);
 * S(z,y) highlights every (x,y,z) for x in [0,sx).
 */
export function controlledLine(
  view: ViewKind, cell: Coord2, size: readonly [number, number, number],
): Coord3[] {
  const [a, b] = cell;
  const [sx, sy, sz] = size;
  const out: Coord3[] = [];
  if (view === 'F') for (let z = 0; z < sz; z += 1) out.push([a, b, z]);
  if (view === 'T') for (let y = 0; y < sy; y += 1) out.push([a, y, b]);
  if (view === 'S') for (let x = 0; x < sx; x += 1) out.push([x, b, a]);
  return out;
}

/**
 * Drawing cells that are ON but permit no voxel anywhere along their line,
 * because the other two views never agree there. Used to tell the player
 * "this pixel is open, but the other views have not met its conditions yet"
 * instead of letting them think their click did nothing.
 * Keys are "F:a,b" / "T:a,b" / "S:a,b".
 */
export function ineffectivePixels(
  drawings: Readonly<Record<ViewKind, Drawing>>,
  size: readonly [number, number, number],
): string[] {
  const [sx, sy, sz] = size;
  const { F, T, S } = drawings;
  const out: string[] = [];
  const coords = (d: Drawing): Coord2[] => [...d.cells].map(parseKey2);

  for (const [x, y] of coords(F)) {
    let any = false;
    for (let z = 0; z < sz; z += 1) {
      if (T.cells.has(key2(x, z)) && S.cells.has(key2(z, y))) { any = true; break; }
    }
    if (!any) out.push(`F:${key2(x, y)}`);
  }
  for (const [x, z] of coords(T)) {
    let any = false;
    for (let y = 0; y < sy; y += 1) {
      if (F.cells.has(key2(x, y)) && S.cells.has(key2(z, y))) { any = true; break; }
    }
    if (!any) out.push(`T:${key2(x, z)}`);
  }
  for (const [z, y] of coords(S)) {
    let any = false;
    for (let x = 0; x < sx; x += 1) {
      if (F.cells.has(key2(x, y)) && T.cells.has(key2(x, z))) { any = true; break; }
    }
    if (!any) out.push(`S:${key2(z, y)}`);
  }
  return out;
}

/** Difference preview between two voxel sets. */
export function voxelDiff(before: ReadonlySet<string>, after: ReadonlySet<string>): {
  added: string[];
  removed: string[];
} {
  const added: string[] = [];
  const removed: string[] = [];
  for (const k of after) if (!before.has(k)) added.push(k);
  for (const k of before) if (!after.has(k)) removed.push(k);
  return { added, removed };
}
