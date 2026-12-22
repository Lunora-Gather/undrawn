/**
 * World rewrite state machine.
 * Draft edits never touch the committed world until `commit()`.
 * A snapshot captures everything needed for a complete undo.
 */
import type {
  CommitCheck, Coord2, Coord3, LevelData, Progress, ResidentRuntime, ViewDraft,
  ViewKind, WorldState,
} from './types';
import { HISTORY_LIMIT, MAX_REPLAY, parseCheckpoint, type Checkpoint } from './checkpoint';
import { getLevel } from './levels';
import {
  buildWorld, draftFromDrawings, drawingsFromDraft, initialDrawings,
  key2, key3, lockedCells, voxelDiff, VIEWS,
} from './voxel';
import { advanceResident, nextTarget, previewReach, type ReachPreview } from './pathfinding';

export interface Snapshot {
  readonly draft: ViewDraft;
  readonly world: WorldState;
  readonly progress: Progress;
}

/**
 * Why a rewrite that changes the drawings can still be refused: the rebuilt
 * world would contain exactly the same voxels.
 */
export const SAME_WORLD_REASON = '这次改写不会改变世界';

export interface CommitResult {
  readonly ok: boolean;
  /** True when the draft equals the committed drawings: no rewrite happened. */
  readonly noChange: boolean;
  /** True when the drawings differ but the world they rebuild is identical. */
  readonly sameWorld: boolean;
  readonly check: CommitCheck;
  readonly movements: Readonly<Record<string, readonly Coord3[]>>;
  readonly diff: { added: string[]; removed: string[] };
}

export class GameSession {
  /** Oldest snapshots are dropped so undo cannot grow unbounded. */
  static readonly HISTORY_LIMIT = HISTORY_LIMIT;
  private readonly editables: { view: ViewKind; key: string }[];
  private readonly layout: number;
  private writes_: number[] = [];

  readonly level: LevelData;
  private draft_: ViewDraft;
  private world_: WorldState;
  private progress_: Progress;
  private history_: Snapshot[] = [];
  /** Uncommitted edits only. This is deliberately separate from world undo. */
  private draftHistory_: ViewDraft[] = [];
  /** Locked cells are a pure function of the level; compute them once. */
  private readonly locked_: Record<ViewKind, ReadonlySet<string>>;

  constructor(levelId: string) {
    const level = getLevel(levelId);
    if (!level) throw new Error(`Unknown level: ${levelId}`);
    this.level = level;
    this.editables = VIEWS.flatMap(view => level.editable[view].map(at => ({ view, key: key2(...at) })));
    // A changed puzzle (including a changed seed algorithm or cell order)
    // must never reinterpret an old mask as a different move.
    const { size, editable, initialOn, fixedOn, fixed, protectedCells, residents } = level;
    const shape = JSON.stringify([size, editable, initialOn, fixedOn, fixed, protectedCells, residents]);
    let hash = 2166136261;
    for (let i = 0; i < shape.length; i++) hash = Math.imul(hash ^ shape.charCodeAt(i), 16777619);
    this.layout = hash >>> 0;
    this.locked_ = lockedCells(level);
    const drawings = initialDrawings(level);
    this.draft_ = draftFromDrawings(drawings);
    this.world_ = buildWorld(drawings, level, this.locked_);
    this.progress_ = this.initialProgress();
  }

  private mask = (draft: ViewDraft): number => {
    let mask = 0;
    this.editables.forEach(({ view, key }, i) => { if (draft[view].has(key)) mask |= 1 << i; });
    return mask >>> 0;
  };

  checkpoint(): Checkpoint | undefined {
    if (this.isComplete() || this.progress_.writes > MAX_REPLAY || this.editables.length > 32) return;
    return {
      id: this.level.id, layout: this.layout, hints: 0, writes: [...this.writes_],
      drafts: [...this.draftHistory_.map(this.mask), this.mask(this.draft_)],
    };
  }

  /** Replay atomically on a fresh session. An illegal, completed or obsolete
   * recording cannot partially change the live board or award a score. */
  static resume(id: string, value: unknown): GameSession | undefined {
    const data = parseCheckpoint(value, id);
    if (!data) return;
    const game = new GameSession(id);
    const n = game.editables.length;
    if (n > 32 || data.layout !== game.layout) return;
    const decode = (mask: number): ViewDraft => {
      const draft = draftFromDrawings(game.world_.drawings);
      game.editables.forEach(({ view, key }, i) => {
        if (mask & (1 << i)) draft[view].add(key); else draft[view].delete(key);
      });
      return draft;
    };
    for (const mask of data.writes) {
      if (mask >= 2 ** n) return;
      game.draft_ = decode(mask);
      if (!game.commit().ok || game.isComplete()) return;
    }
    // A stroke changes one cell. The only legal multi-cell edit is
    // clearing the entire draft back to this committed drawing.
    const committed = game.mask(game.draft_);
    let previous: number | undefined;
    for (const mask of data.drafts) {
      if (mask >= 2 ** n) return;
      if (previous !== undefined) {
        const delta = mask ^ previous;
        if (!delta || (mask !== committed && (delta & (delta - 1)))) return;
        game.draftHistory_.push(game.draft_);
      }
      game.draft_ = decode(mask);
      previous = mask;
    }
    return game;
  }

  get draft(): ViewDraft { return this.draft_; }
  get world(): WorldState { return this.world_; }
  get progress(): Progress { return this.progress_; }
  get canUndo(): boolean { return this.history_.length > 0; }
  get canUndoDraft(): boolean { return this.draftHistory_.length > 0; }

  /** Number of individual cell changes in the current uncommitted draft. */
  get draftEditCount(): number {
    let count = 0;
    for (const view of VIEWS) {
      const committed = this.world_.drawings[view].cells;
      const draft = this.draft_[view];
      for (const k of committed) if (!draft.has(k)) count += 1;
      for (const k of draft) if (!committed.has(k)) count += 1;
    }
    return count;
  }

  /** Whether the draft differs from the committed drawings. */
  get hasDraftChanges(): boolean {
    for (const view of VIEWS) {
      const committed = this.world_.drawings[view].cells;
      const draft = this.draft_[view];
      if (committed.size !== draft.size) return true;
      for (const k of committed) if (!draft.has(k)) return true;
    }
    return false;
  }

  /** Reject out-of-range cells so no malformed pixel can enter a draft. */
  private inBounds(view: ViewKind, cell: Coord2): boolean {
    const [sx, sy, sz] = this.level.size;
    const [d0, d1] = view === 'F' ? [sx, sy] : view === 'T' ? [sx, sz] : [sz, sy];
    const [a, b] = cell;
    return Number.isInteger(a) && Number.isInteger(b) && a >= 0 && a < d0 && b >= 0 && b < d1;
  }

  private initialProgress(): Progress {
    return {
      residents: this.level.residents.map((r) => ({
        id: r.id, position: r.start, checkpointIndex: 0, arrived: false,
      })),
      writes: 0,
    };
  }

  /** Preview world: what the committed world WOULD become if the draft were submitted. */
  previewWorld(): WorldState {
    return buildWorld(drawingsFromDraft(this.draft_), this.level, this.locked_);
  }

  /** Whether committing this draft would change at least one voxel. */
  wouldChangeWorld(preview: WorldState = this.previewWorld()): boolean {
    const diff = voxelDiff(this.world_.voxels, preview.voxels);
    return diff.added.length > 0 || diff.removed.length > 0;
  }

  /**
   * Everything that stops the current draft from being committed, in the
   * player's words. One place so the pre-commit warning and the refusal after
   * pressing the button can never disagree.
   */
  draftBlockers(preview = this.previewWorld(), check = this.validateDraft(preview)): string[] {
    const reasons = [...check.reasons];
    if (this.hasDraftChanges && !this.wouldChangeWorld(preview)) reasons.push(SAME_WORLD_REASON);
    return reasons;
  }

  /**
   * Reach preview that honours "the world is the clock": a rewrite that would
   * not change the world moves nobody, so the preview must not promise a walk
   * the commit will refuse to deliver.
   */
  previewReach(preview = this.previewWorld(), check = this.validateDraft(preview)): ReachPreview[] {
    if (check.legal && this.wouldChangeWorld(preview)) return previewReach(this.level, this.progress_, preview);
    return this.level.residents.map((def) => {
      const runtime = this.progress_.residents.find((r) => r.id === def.id);
      if (!runtime) throw new Error(`Unknown resident: ${def.id}`);
      return { id: def.id, target: nextTarget(def, runtime), path: [], arrived: runtime.arrived };
    });
  }

  private rememberDraft(): void {
    this.draftHistory_.push({
      F: new Set(this.draft_.F), T: new Set(this.draft_.T), S: new Set(this.draft_.S),
    });
    if (this.draftHistory_.length > GameSession.HISTORY_LIMIT) this.draftHistory_.shift();
  }

  /** Toggle a pixel in the draft only. Locked or out-of-range cells are refused. */
  toggle(view: ViewKind, cell: Coord2): boolean {
    if (!this.inBounds(view, cell)) return false;
    const k = key2(...cell);
    if (this.world.locked[view].has(k)) return false;
    this.rememberDraft();
    const set = this.draft_[view];
    if (set.has(k)) set.delete(k); else set.add(k);
    return true;
  }

  setPixel(view: ViewKind, cell: Coord2, on: boolean): boolean {
    if (!this.inBounds(view, cell)) return false;
    const k = key2(...cell);
    if (this.world.locked[view].has(k)) return false;
    const set = this.draft_[view];
    if (set.has(k) === on) return true;
    this.rememberDraft();
    if (on) set.add(k); else set.delete(k);
    return true;
  }

  /** Undo one uncommitted cell edit without touching the committed world. */
  undoDraft(): boolean {
    const draft = this.draftHistory_.pop();
    if (!draft) return false;
    this.draft_ = draft;
    return true;
  }

  /** A user-initiated clear is one undoable operation, even after a reload.
   * Internal history disposal still discards the undo stack. */
  clearDraft(options: { undoable?: boolean } = {}): boolean {
    if (!this.hasDraftChanges && (options.undoable || !this.draftHistory_.length)) return false;
    if (options.undoable) this.rememberDraft();
    else this.draftHistory_ = [];
    this.draft_ = draftFromDrawings(this.world_.drawings);
    return true;
  }

  /**
   * Validate the world the CURRENT DRAFT would produce if submitted.
   *
   * Naming is deliberate: this is not a pure `validate(world)` of an arbitrary
   * world. Rules 2/3 read `this.progress_` (resident support/body), rule 4
   * compares `this.world_.drawings` with `this.draft_` (locked pixels). Only
   * rule 1 reads the argument. Callers must pass `previewWorld()` or the
   * equivalent draft-derived world, never a historical snapshot.
   */
  validateDraft(preview: WorldState): CommitCheck {
    const reasons: string[] = [];
    const conflicts: string[] = [];
    const lockedPixels: string[] = [];

    // 1. NO voxel (dynamic or fixed) may sit in protected space. Fixed blocks
    //    are authored data, but a bad level must still fail loudly here.
    for (const k of preview.protectedSpace) {
      if (preview.voxels.has(k)) { conflicts.push(k); reasons.push(`幽灵方块侵入世界核心保护空间 ${k}`); }
    }

    // 2. Residents' support voxels may not be deleted.
    for (const r of this.progress_.residents) {
      const support = key3(...r.position);
      if (!preview.voxels.has(support)) {
        conflicts.push(support);
        reasons.push(`不能删除居民 ${r.id} 脚下的支撑方块 ${support}`);
      }
    }

    // 3. Residents' bodies may not be covered by new voxels.
    for (const r of this.progress_.residents) {
      const body = key3(r.position[0], r.position[1] + 1, r.position[2]);
      if (preview.voxels.has(body)) {
        conflicts.push(body);
        reasons.push(`新增方块覆盖居民 ${r.id} 身体 ${body}`);
      }
    }

    // 4. Locked pixels may not be modified (draft already enforces; assert here too).
    //    These are 2D keys: keep them OUT of conflictCells, which feeds worldPos().
    for (const view of VIEWS) {
      const before = this.world_.drawings[view].cells;
      const after = this.draft_[view];
      for (const k of this.world_.locked[view]) {
        if (before.has(k) !== after.has(k)) {
          lockedPixels.push(`${view}:${k}`);
          reasons.push(`锁定像素 ${view}:${k} 不可修改`);
        }
      }
    }

    return { legal: reasons.length === 0, reasons, conflictCells: conflicts, lockedPixels };
  }

  /**
   * Commit the current draft: validate, update voxels, play animation (external),
   * then advance every resident along its legal path.
   */
  commit(): CommitResult {
    // A no-op rewrite must not count as a world rewrite. This also makes rapid
    // double-clicks harmless: the second commit sees an unchanged draft.
    if (!this.hasDraftChanges) {
      return {
        ok: false, noChange: true, sameWorld: false,
        check: { legal: false, reasons: ['图纸没有变化'], conflictCells: [], lockedPixels: [] },
        movements: {}, diff: { added: [], removed: [] },
      };
    }
    const preview = this.previewWorld();
    const check = this.validateDraft(preview);
    // A rejected rewrite has NO voxel diff; callers must not animate it.
    if (!check.legal) {
      return {
        ok: false, noChange: false, sameWorld: false, check, movements: {},
        diff: { added: [], removed: [] },
      };
    }
    const diff = voxelDiff(this.world_.voxels, preview.voxels);
    // THE WORLD IS THE CLOCK. Residents walk because the world under them
    // changed, so a drawing that rebuilds the very same voxels moves nobody.
    // Counting it as a rewrite anyway would hand the player a free "wait a
    // beat" move that `solve()` does not model — par, the hint and the
    // generator would all quietly disagree with the game (page 10 cleared in 4
    // while its badge said 5). Refuse it: no write, no walk, no animation.
    if (diff.added.length === 0 && diff.removed.length === 0) {
      return {
        ok: false, noChange: false, sameWorld: true,
        check: { legal: false, reasons: [SAME_WORLD_REASON], conflictCells: [], lockedPixels: [] },
        movements: {}, diff: { added: [], removed: [] },
      };
    }

    // Take snapshot BEFORE mutating, for complete undo. Bound the history so a
    // long free-play session cannot grow without limit (five Sets per snapshot).
    this.history_.push({
      draft: draftFromDrawings(this.world_.drawings),
      world: this.world_,
      progress: this.progress_,
    });
    if (this.history_.length > GameSession.HISTORY_LIMIT) this.history_.shift();

    if (this.progress_.writes < MAX_REPLAY) this.writes_.push(this.mask(this.draft_));
    this.world_ = preview;
    this.draftHistory_ = [];

    // Advance residents against the NEW world, in deterministic id order.
    const movements: Record<string, readonly Coord3[]> = {};
    const nextResidents: ResidentRuntime[] = [];
    for (const def of this.level.residents) {
      const runtime = this.progress_.residents.find((r) => r.id === def.id)!;
      const advanced = advanceResident(def, runtime, this.world_);
      movements[def.id] = advanced.path;
      nextResidents.push(advanced.runtime);
    }
    this.progress_ = { residents: nextResidents, writes: this.progress_.writes + 1 };
    return { ok: true, noChange: false, sameWorld: false, check, movements, diff };
  }

  /**
   * Undo a complete world rewrite. The player's UNCOMMITTED edits since the
   * last commit survive: restoring them onto the previous drawings is the
   * least surprising behaviour for "commit -> click two more pixels -> undo".
   */
  undo(): boolean {
    const snap = this.history_.pop();
    if (!snap) return false;
    // Pending edits are exactly the cells whose draft state differs from the
    // currently committed drawings (the draft equals them right after commit).
    const pending: { view: ViewKind; key: string; on: boolean }[] = [];
    for (const view of VIEWS) {
      const committed = this.world_.drawings[view].cells;
      const draft = this.draft_[view];
      for (const k of committed) if (!draft.has(k)) pending.push({ view, key: k, on: false });
      for (const k of draft) if (!committed.has(k)) pending.push({ view, key: k, on: true });
    }
    const restored: ViewDraft = {
      F: new Set(snap.draft.F), T: new Set(snap.draft.T), S: new Set(snap.draft.S),
    };
    for (const { view, key, on } of pending) {
      if (snap.world.locked[view].has(key)) continue;
      if (on) restored[view].add(key); else restored[view].delete(key);
    }
    this.draft_ = restored;
    this.draftHistory_ = [];
    this.world_ = snap.world;
    this.progress_ = snap.progress;
    if (this.writes_.length > snap.progress.writes) this.writes_.pop();
    return true;
  }

  /** Reset to the level's initial state, clearing history. */
  reset(): void {
    const drawings = initialDrawings(this.level);
    this.draft_ = draftFromDrawings(drawings);
    this.world_ = buildWorld(drawings, this.level, this.locked_);
    this.progress_ = this.initialProgress();
    this.history_ = [];
    this.writes_ = [];
    this.draftHistory_ = [];
  }

  /** All residents reached their goals. */
  isComplete(): boolean {
    return this.progress_.residents.every((r) => r.arrived);
  }
}
