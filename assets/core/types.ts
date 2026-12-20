/** UNDRAWN core domain types. Engine-agnostic: no ForgeAX imports here. */

export type Coord3 = readonly [x: number, y: number, z: number];
export type Coord2 = readonly [a: number, b: number];

export type ViewKind = 'F' | 'T' | 'S';

/** A boolean matrix stored as a set of enabled cell keys ("a,b"). */
export interface Drawing {
  readonly cells: ReadonlySet<string>;
}

export interface Resident {
  readonly id: string;
  readonly color: string;
  /** Foot-support voxel coordinate (the resident stands above it). */
  readonly start: Coord3;
  readonly goal: Coord3;
  readonly checkpoints: readonly Coord3[];
}

/**
 * Explicit mechanic tags. The rule plate is generated from these tags, never
 * from a numeric threshold such as "protectedCount > 1": a future level with
 * two protected cells but no phase puzzle must not silently inherit a wrong
 * rule. `intersection` is the invariant every level shares.
 */
export type Mechanic =
  | 'intersection'
  | 'ghost'
  | 'multi-resident'
  | 'checkpoint'
  | 'time-rewrite'
  | 'phase'
  | 'return'
  | 'height';

export interface LevelData {
  readonly id: string;
  readonly title: string;
  readonly theme: string;
  readonly size: readonly [width: number, height: number, depth: number];
  /** Mechanics this level teaches. Pure data: one rule-plate point per tag. */
  readonly mechanics: readonly Mechanic[];
  /** Optional one-time tutorial line shown while the player has not committed. */
  readonly intro?: string;
  /** Editable drawing cells (player may toggle). */
  readonly editable: Readonly<Record<ViewKind, readonly Coord2[]>>;
  /** Editable cells that start enabled (e.g. level 2's T(1,2)). */
  readonly initialOn?: Readonly<Record<ViewKind, readonly Coord2[]>>;
  /** Locked-on drawing cells (fixed on, cannot be edited). */
  readonly fixedOn: Readonly<Record<ViewKind, readonly Coord2[]>>;
  /** All other cells are fixed off. */
  readonly fixed: readonly Coord3[];
  readonly protectedCells: readonly Coord3[];
  readonly residents: readonly Resident[];
  readonly endingLine: string;
  readonly minWrites: number;
}

export interface WorldState {
  readonly drawings: Readonly<Record<ViewKind, Drawing>>;
  readonly dynamic: ReadonlySet<string>;
  readonly fixed: ReadonlySet<string>;
  /** Union of dynamic and fixed voxels. */
  readonly voxels: ReadonlySet<string>;
  readonly locked: Readonly<Record<ViewKind, ReadonlySet<string>>>;
  readonly protectedSpace: ReadonlySet<string>;
}

export interface ResidentRuntime {
  readonly id: string;
  readonly position: Coord3;
  readonly checkpointIndex: number;
  readonly arrived: boolean;
}

export interface Progress {
  readonly residents: readonly ResidentRuntime[];
  readonly writes: number;
}

export interface CommitCheck {
  readonly legal: boolean;
  readonly reasons: readonly string[];
  /** 3D voxel keys only ("x,y,z"); safe to feed straight into the renderer. */
  readonly conflictCells: readonly string[];
  /** 2D drawing keys ("a,b") for locked-pixel violations; never mixed with voxels. */
  readonly lockedPixels: readonly string[];
}

export type ViewDraft = Record<ViewKind, Set<string>>;
