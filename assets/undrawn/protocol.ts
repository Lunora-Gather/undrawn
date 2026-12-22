/** Message protocol between the browser UI realm and the engine realm. */
import type { RouteGap } from '../core/diagnosis';
import type { Mechanic } from '../core/types';

import { parseCheckpoint, type Checkpoint } from '../core/checkpoint';

export const UNDRAWN_CHANNEL = 'undrawn';
/**
 * Bump whenever the shape of either message changes. Both realms verify it at
 * runtime, so a cached UI bundle talking to a rebuilt engine shows a clear
 * error instead of silently rendering a half-valid snapshot.
 */
export const UNDRAWN_PROTOCOL_VERSION = 18;

export type CameraMessage =
  | { kind: 'camera'; action: 'reset' }
  | { kind: 'camera'; action: 'rotate'; dx: number; dy: number }
  | { kind: 'camera'; action: 'zoom'; zoom: number }
  | { kind: 'camera'; action: 'pan'; dx: number; dy: number }
  /** Browser realm reports the real viewport ratio; engine keeps the projection in sync.
   *  `visible` is the share of the canvas width that is NOT covered by the UI
   *  rail (0..1]. The engine frames the level inside that strip, so a narrow
   *  window pulls the camera back instead of cropping the subject. Older
   *  callers may omit it; the engine then assumes the whole canvas is visible.
   *  `visibleY` is the same share vertically, for the stacked layout where the
   *  editor sits UNDER the 3D strip instead of beside it; without it a phone
   *  framed the level for the full canvas height and the editor cropped the
   *  near half of the field. Older callers may omit it.
   *  `dpr` is the display's devicePixelRatio. When the host renders the canvas
   *  at fewer physical pixels than that (the desktop host uses 1 per CSS
   *  pixel), the engine drops the sky's one-texel details instead of letting
   *  the browser's upscale smear them. Older callers may omit it. */
  | { kind: 'camera'; action: 'aspect'; width: number; height: number; visible?: number; visibleY?: number; dpr?: number };

export type UiMessage =
  /** `telemetry` opts into debug-only positions; `reducedMotion` asks the
   *  engine to skip rebuild/walk interpolation entirely. Both default off. */
  | { kind: 'ready'; telemetry?: boolean; reducedMotion?: boolean }
  | { kind: 'motion'; reduced: boolean }
  | { kind: 'toggle'; view: 'F' | 'T' | 'S'; a: number; b: number }
  | { kind: 'paint'; view: 'F' | 'T' | 'S'; a: number; b: number; on: boolean }
  | { kind: 'hover'; view: 'F' | 'T' | 'S' | null; a: number; b: number }
  /** Leaving a pixel no longer needs fake `view:null, a:0, b:0` coordinates. */
  | { kind: 'hoverEnd' }
  | { kind: 'commit' }
  | { kind: 'undo' }
  | { kind: 'draftUndo' }
  | { kind: 'draftClear' }
  | { kind: 'reset' }
  | { kind: 'level'; id: string; resume?: Checkpoint }
  | { kind: 'next' }
  /** Ask for the next rewrite of a shortest solution. The engine answers with a
   *  `hint` message; it never applies the hint itself. */
  | { kind: 'hint' }
  /**
   * Ask which voxel sits under a point of the 3D view. `u` / `v` are normalized
   * canvas coordinates (0..1, top-left origin) so the answer does not depend on
   * the canvas being shifted or supersampled. The engine answers with `pick`.
   *
   * `pin` marks a tap rather than a hover. A pinned pick survives the pointer
   * leaving, so the three cells can be studied on the sheets — and it is the
   * only way to read a block on a touch screen, where there is no hover at
   * all. Tapping the pinned block again, or tapping empty space, clears it.
   */
  | { kind: 'pick'; u: number; v: number; pin?: boolean }
  /** The pointer left the 3D view: drop the hover pick. A pin stays. */
  | { kind: 'pickEnd' }
  /** Drop every pick, pinned or not (level change, reset, Escape). */
  | { kind: 'pickClear' }
  /**
   * The engine adapts the scarves and their destination inlays to match
   * the accessible UI palette. Each animal keeps its distinct silhouette.
   */
  | { kind: 'palette'; cvd: boolean }
  /**
   * The browser paused or resumed the game (tab hidden, window minimised, the
   * player switched away). A paused world accepts no input and its animations
   * stop advancing, so a rewrite that was mid-walk is still mid-walk when the
   * player comes back instead of having finished behind their back.
   */
  | { kind: 'pause'; paused: boolean }
  | CameraMessage;

export type UiToEngine = {
  channel: typeof UNDRAWN_CHANNEL;
  version: typeof UNDRAWN_PROTOCOL_VERSION;
} & UiMessage;

const KINDS = new Set([
  'ready', 'motion', 'toggle', 'paint', 'hover', 'hoverEnd', 'commit', 'undo', 'draftUndo', 'draftClear', 'reset',
  'level', 'next', 'hint', 'pick', 'pickEnd', 'pickClear', 'palette', 'pause', 'camera',
]);
const VIEW_KINDS = new Set(['F', 'T', 'S']);
const CAMERA_ACTIONS = new Set(['reset', 'rotate', 'zoom', 'pan', 'aspect']);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Runtime guard for messages crossing the UI -> Engine realm boundary.
 * `gameHost.port` is shared with other plugins, so a malformed message must be
 * ignored, never dereferenced: an unknown `view` used to throw in
 * `world.locked[view].has(...)`, and a NaN camera delta poisoned the matrix.
 */
export function parseUiMessage(data: unknown): UiToEngine | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const m = data as Record<string, unknown>;
  if (m.channel !== UNDRAWN_CHANNEL
    || m.version !== UNDRAWN_PROTOCOL_VERSION
    || typeof m.kind !== 'string' || !KINDS.has(m.kind)) {
    return undefined;
  }
  const base = { channel: UNDRAWN_CHANNEL, version: UNDRAWN_PROTOCOL_VERSION } as const;
  switch (m.kind) {
    case 'motion':
      return typeof m.reduced === 'boolean' ? { ...base, kind: 'motion', reduced: m.reduced } : undefined;
    case 'ready':
      if (m.telemetry !== undefined && typeof m.telemetry !== 'boolean') return undefined;
      if (m.reducedMotion !== undefined && typeof m.reducedMotion !== 'boolean') return undefined;
      return {
        ...base, kind: 'ready',
        ...(m.telemetry === true ? { telemetry: true } : {}),
        ...(m.reducedMotion === true ? { reducedMotion: true } : {}),
      };
    case 'hoverEnd':
    case 'pickEnd':
    case 'pickClear':
      return { ...base, kind: m.kind };
    case 'pick':
      // A point outside the canvas, or a NaN, must never reach the unprojection.
      if (!finite(m.u) || !finite(m.v) || m.u < 0 || m.u > 1 || m.v < 0 || m.v > 1) return undefined;
      if (m.pin !== undefined && typeof m.pin !== 'boolean') return undefined;
      return {
        ...base, kind: 'pick', u: m.u, v: m.v,
        ...(m.pin === true ? { pin: true } : {}),
      };
    case 'palette':
      if (typeof m.cvd !== 'boolean') return undefined;
      return { ...base, kind: 'palette', cvd: m.cvd };
    case 'pause':
      if (typeof m.paused !== 'boolean') return undefined;
      return { ...base, kind: 'pause', paused: m.paused };
    case 'commit':
    case 'undo':
    case 'draftUndo':
    case 'draftClear':
    case 'reset':
    case 'next':
    case 'hint':
      return { ...base, kind: m.kind };
    case 'toggle':
      if (typeof m.view !== 'string' || !VIEW_KINDS.has(m.view) || !finite(m.a) || !finite(m.b)) return undefined;
      return { ...base, kind: 'toggle', view: m.view as 'F' | 'T' | 'S', a: m.a, b: m.b };
    case 'paint':
      if (typeof m.view !== 'string' || !VIEW_KINDS.has(m.view) || !finite(m.a) || !finite(m.b) || typeof m.on !== 'boolean') return undefined;
      return { ...base, kind: 'paint', view: m.view as 'F' | 'T' | 'S', a: m.a, b: m.b, on: m.on };
    case 'hover': {
      if (m.view !== null && (typeof m.view !== 'string' || !VIEW_KINDS.has(m.view))) return undefined;
      if (!finite(m.a) || !finite(m.b)) return undefined;
      return { ...base, kind: 'hover', view: m.view as 'F' | 'T' | 'S' | null, a: m.a, b: m.b };
    }
    case 'level':
      if (typeof m.id !== 'string' || m.id.length === 0 || m.id.length > 16) return undefined;
      return { ...base, kind: 'level', id: m.id, resume: parseCheckpoint(m.resume, m.id) };
    case 'camera': {
      if (typeof m.action !== 'string' || !CAMERA_ACTIONS.has(m.action)) return undefined;
      const action = m.action as 'reset' | 'rotate' | 'zoom' | 'pan' | 'aspect';
      if (action === 'reset') return { ...base, kind: 'camera', action };
      if (action === 'aspect') {
        if (!finite(m.width) || !finite(m.height) || m.width <= 0 || m.height <= 0) return undefined;
        // `visible` / `visibleY` are optional, but a malformed one must not reach
        // the camera: it would either crop the level or push it to infinity.
        if (m.visible !== undefined && (!finite(m.visible) || m.visible <= 0 || m.visible > 1)) return undefined;
        if (m.visibleY !== undefined && (!finite(m.visibleY) || m.visibleY <= 0 || m.visibleY > 1)) return undefined;
        if (m.dpr !== undefined && (!finite(m.dpr) || m.dpr <= 0 || m.dpr > 8)) return undefined;
        return {
          ...base, kind: 'camera', action, width: m.width, height: m.height,
          ...(m.visible === undefined ? {} : { visible: m.visible }),
          ...(m.visibleY === undefined ? {} : { visibleY: m.visibleY }),
          ...(m.dpr === undefined ? {} : { dpr: m.dpr }),
        };
      }
      const dx = m.dx === undefined ? undefined : (finite(m.dx) ? m.dx : NaN);
      const dy = m.dy === undefined ? undefined : (finite(m.dy) ? m.dy : NaN);
      const zoom = m.zoom === undefined ? undefined : (finite(m.zoom) ? m.zoom : NaN);
      if (dx !== undefined && !Number.isFinite(dx)) return undefined;
      if (dy !== undefined && !Number.isFinite(dy)) return undefined;
      if (zoom !== undefined && !Number.isFinite(zoom)) return undefined;
      if (action === 'rotate' || action === 'pan') {
        if (dx === undefined || dy === undefined) return undefined;
        return { ...base, kind: 'camera', action, dx, dy };
      }
      if (zoom === undefined) return undefined;
      return { ...base, kind: 'camera', action: 'zoom', zoom };
    }
    default:
      return undefined;
  }
}

export interface ResidentView {
  id: string;
  color: string;
  position: [number, number, number];
  arrived: boolean;
}

/**
 * Transient visual-animation phase. Sent when a world rewrite starts, while
 * residents walk, and once the scene settles. It carries NO game state: the
 * snapshot below remains the single source of truth.
 *
 * `telemetry` is DEBUG ONLY. The browser realm opts in on `ready` (driven by
 * `?telemetry=1`), so production frames never carry a test-only world
 * position and never write it into the DOM.
 */
export interface AnimationPhase {
  kind: 'anim';
  version: typeof UNDRAWN_PROTOCOL_VERSION;
  phase: 'rebuild' | 'walking' | 'settled';
  /** Number of voxels currently materialising or dissolving. */
  voxels: number;
  /** IDs of residents currently walking a path. */
  moving: string[];
  telemetry?: { id: string; x: number; z: number } | null;
}

/**
 * Level-authored facts that CANNOT change while a level is loaded. The engine
 * sends them exactly once on entering a level (`kind:'static'`); every later
 * snapshot carries only the fields that actually vary. The UI caches this and
 * merges it back into each snapshot, so its render code keeps one coherent
 * view of the world without re-shipping ~7 sheets of immutable data per click.
 * `viewShape` is deliberately separate from the dynamic `views.cells`.
 */
export interface LevelStatic {
  levelId: string;
  levelTitle: string;
  levelTheme: string;
  endingLine: string;
  size: [number, number, number];
  /** Explicit level mechanics: the rule plate is generated from THESE, never
   *  from a guessed numeric threshold. */
  mechanics: Mechanic[];
  /** One-time tutorial line for a level that introduces a new mechanic. */
  intro: string;
  fixedVoxels: string[];
  protectedVoxels: string[];
  checkpointCount: number;
  minWrites: number;
  /** The real level index, so the tab row can never drift from LEVELS. */
  levelTabs: { id: string; label: string }[];
  /** Legal phase pairs, derived by the core `levelPhases()` pure function. */
  phases: { f: number; s: number; y: number; at: string }[];
  viewShape: Record<'F' | 'T' | 'S', {
    editable: string[];        // editable cells
    locked: string[];          // locked cells
    fixedOn: string[];         // locked-on cells (visual)
  }>;
}

export interface StaticMessage {
  kind: 'static';
  version: typeof UNDRAWN_PROTOCOL_VERSION;
  static: LevelStatic;
}

/**
 * Live camera heading, sent whenever the camera rig moves. This is a tiny,
 * dedicated channel rather than a field on `state`: rotation is a continuous
 * high-frequency gesture that deliberately does NOT refresh the world snapshot,
 * so the compass needs its own lightweight update path.
 * `yaw` / `pitch` are the engine's spherical rig angles in radians.
 */
export interface CameraHeading {
  kind: 'heading';
  version: typeof UNDRAWN_PROTOCOL_VERSION;
  yaw: number;
  pitch: number;
  /** Live framing telemetry; camera-only updates must not resend world state. */
  distance: number;
  aspect: number;
}

/**
 * Answer to a `pick` request: the voxel under the pointer as "x,y,z", or null
 * when the ray misses every block. The UI turns it into the three drawing
 * cells that authorise that voxel — the 3D -> drawing half of the linkage,
 * which is what lets a player read a block back to the sheets that made it.
 */
export interface PickMessage {
  kind: 'pick';
  version: typeof UNDRAWN_PROTOCOL_VERSION;
  /** The voxel to show: the pinned one while a pin is held, else the hover. */
  voxel: string | null;
  /** True when `voxel` is held by a tap instead of the pointer. */
  pinned: boolean;
}

/** Everything the engine realm may send to the browser realm. */
export type EngineMessage = EngineToUi | AnimationPhase | StaticMessage | CameraHeading | HintMessage | PickMessage;

/** One drawing cell a hint asks the player to change. */
export interface HintCell {
  view: 'F' | 'T' | 'S';
  a: number;
  b: number;
  /** The state the cell must be in for this rewrite. */
  on: boolean;
}

/**
 * Answer to a `hint` request: the first rewrite of a shortest solution from the
 * committed world. It is advice, never an applied change — the player still
 * toggles the cells and presses 改写世界.
 */
export interface HintMessage {
  kind: 'hint';
  version: typeof UNDRAWN_PROTOCOL_VERSION;
  /** Empty when no solution exists within the search depth, or the level is solved. */
  cells: HintCell[];
  /** Rewrites still needed from here, including the hinted one; 0 when there is none. */
  remaining: number;
  /**
   * What the hinted rewrite accomplishes, in resident ids. The UI's first hint
   * tier may say this out loud ("resident A advances") without naming a cell,
   * so a hint can teach the idea before it gives away the answer.
   */
  effect?: { advanced: string[]; arrived: string[] };
}

/** Engine -> UI snapshot after every change. Static level facts live in the
 *  once-per-level `static` message; only `levelId` is repeated so a snapshot
 *  can be paired with the cached static data even after a reload. */
export interface EngineToUi {
  kind: 'state';
  version: typeof UNDRAWN_PROTOCOL_VERSION;
  levelId: string;
  /** Live camera distance / aspect: read-only projection telemetry. */
  cameraDistance: number;
  cameraAspect: number;
  /** Why a legal world still leaves residents short of their goals. */
  stuck: string[];
  routeGaps: RouteGap[];
  views: Record<'F' | 'T' | 'S', {
    cells: string[];           // enabled draft cells "a,b"
  }>;
  voxels: string[];            // committed world voxels "x,y,z"
  dynamic: string[];           // dynamic voxels
  previewAdded: string[];      // draft-added voxels (cyan)
  previewRemoved: string[];    // draft-removed voxels (red outline)
  conflicts: string[];         // 3D voxels that would violate constraints
  conflictReasons: string[];   // human-readable reasons, shown before commit
  ineffective: string[];       // editable "F:a,b" pixels on but permitting no voxel
  ineffectiveLocked: string[]; // locked-on pixels already lit but not yet met
  hasChanges: boolean;         // draft differs from committed drawings
  checkpoint?: Checkpoint;
  resumedHints?: number;
  draftCells: HintCell[];
  draftEditCount: number;      // individual uncommitted cell changes
  canUndoDraft: boolean;       // at least one uncommitted edit can be undone
  residents: ResidentView[];
  /**
   * Where each resident would walk if the draft were committed right now.
   * `steps` is 0 when it could not move (or has already arrived), so the rail
   * can show "this rewrite moves nobody" BEFORE the player spends a write.
   */
  reach: { id: string; steps: number; arrived: boolean }[];
  writes: number;
  complete: boolean;
  message: string;
  /** Bumped only when `message` changes; drives the one-shot toast. */
  messageSeq: number;
  canUndo: boolean;
}
