/**
 * Regression tests for the correctness findings in the 2026-12-03 audit.
 * Each test pins a bug that was reachable in real code (or a malformed state),
 * so a later refactor cannot silently bring it back.
 */
import { describe, it, expect } from 'vitest';
import { GameSession, SAME_WORLD_REASON } from '../game-state';
import { nextHint } from '../solver';
import { practiceLevelId } from '../level-id';
import { LEVELS, getLevel } from '../levels';
import {
  buildWorld, initialDrawings, key2, key3, parseKey2, parseKey3,
} from '../voxel';
import { advanceResidentOnVoxels, findPathOnVoxels } from '../pathfinding';
import { VIEWS } from '../voxel';
import type { LevelData, Resident, ResidentRuntime } from '../types';

describe('local checkpoints', () => {
  it('rebuilds the same residents, blocked draft and both undo stacks', () => {
    const game = new GameSession('04');
    game.toggle('F', [3, 2]);
    game.toggle('T', [3, 3]);
    expect(game.commit().ok).toBe(true);
    game.toggle('S', [3, 2]);
    const copy = GameSession.resume('04', game.checkpoint())!;
    expect(copy.progress).toEqual(game.progress);
    expect(copy.world).toEqual(game.world);
    expect(copy.draftBlockers()).toEqual(game.draftBlockers());
    expect(copy.undoDraft()).toBe(true);
    expect(copy.hasDraftChanges).toBe(false);
    expect(copy.undo()).toBe(true);
    expect(copy.checkpoint()).toEqual(new GameSession('04').checkpoint());
  });

  it('undoes one explicit clear as a single edit, including after a reload', () => {
    const game = new GameSession('04');
    game.toggle('F', [3, 2]);
    game.toggle('T', [3, 3]);
    expect(game.commit().ok).toBe(true);
    game.toggle('F', [3, 2]);
    game.toggle('S', [3, 2]);
    const before = game.checkpoint();
    expect(game.clearDraft({ undoable: true })).toBe(true);
    expect(game.clearDraft({ undoable: true })).toBe(false);
    expect(game.hasDraftChanges).toBe(false);
    const copy = GameSession.resume('04', game.checkpoint())!;
    expect(copy.undoDraft()).toBe(true);
    expect(copy.checkpoint()).toEqual(before);
    expect(copy.undoDraft()).toBe(true);
    expect(copy.draftEditCount).toBe(1);
    expect(copy.progress.writes).toBe(1);
    expect(copy.undoDraft()).toBe(true);
    expect(copy.undo()).toBe(true);
    expect(copy.progress.writes).toBe(0);
    // Multi-cell transitions are valid only TO the actual committed mask.
    expect(GameSession.resume('04', { ...before, drafts: [3, 0] })).toBeUndefined();
  });

  it('rejects a different layout, impossible history, completed run or excess work', () => {
    const initial = new GameSession('01').checkpoint()!;
    expect(GameSession.resume('02', initial)).toBeUndefined();
    expect(GameSession.resume('01', { ...initial, layout: 0 })).toBeUndefined();
    for (const writes of [[0], [1], [-1], [0.5], [65536], Array(513).fill(0)]) {
      expect(GameSession.resume('01', { ...initial, writes })).toBeUndefined();
    }
    const data = new GameSession('04').checkpoint()!;
    for (const drafts of [[], [8], [0, 3], [0, 0], [1, null], Array(66).fill(0)]) {
      expect(GameSession.resume('04', { ...data, drafts })).toBeUndefined();
    }
    expect(GameSession.resume('04', { ...data, writes: [7] })).toBeUndefined();
  });

  it('replays every intermediate rewrite on optimal campaign, daily and practice routes', () => {
    for (const id of [...LEVELS.map(l => l.id), 'd20261212', practiceLevelId(91, 'hard')]) {
      let game = new GameSession(id);
      for (let step = 0; step < game.level.minWrites; step++) {
        const hint = nextHint(game.level, game.world.drawings, game.progress.residents)!;
        for (const { view, a, b, on } of hint.cells) game.setPixel(view, [a, b], on);
        const restored = GameSession.resume(id, game.checkpoint())!;
        expect(restored.draft, id).toEqual(game.draft);
        expect(restored.progress, id).toEqual(game.progress);
        expect(restored.commit().ok, id).toBe(true);
        game = restored;
      }
      expect(game.isComplete(), id).toBe(true);
      expect(game.checkpoint(), id).toBeUndefined();
    }
  });

  it('round trips long draft histories, daily puzzles and different initial masks', () => {
    for (const id of [...LEVELS.map(l => l.id), 'd20261210']) {
      const game = new GameSession(id);
      for (let i = 0; i < 25; i++) for (const v of VIEWS) {
        for (const at of game.level.editable[v]) game.toggle(v, at);
      }
      const saved = game.checkpoint()!;
      expect(saved.drafts.length).toBeLessThanOrEqual(GameSession.HISTORY_LIMIT + 1);
      const copy = GameSession.resume(id, saved)!;
      expect(copy.checkpoint()).toEqual(saved);
      while (game.undoDraft()) {
        expect(copy.undoDraft()).toBe(true);
        expect(copy.draft).toEqual(game.draft);
      }
      expect(copy.canUndoDraft).toBe(false);
    }
  });
});

describe('blocked route preview', () => {
  it('does not promise three walks through the protected core of page 04', () => {
    const game = new GameSession('04');
    for (const view of VIEWS) game.toggle(view, game.level.editable[view][0]);
    expect(game.draftBlockers().join('')).toContain('保护空间');
    expect(game.previewReach().map(r => r.path.length)).toEqual([0, 0, 0]);
    expect(game.commit().ok).toBe(false);
    game.undoDraft();
    expect(game.previewReach().some(r => r.path.length > 0)).toBe(true);
  });
});

describe('key parsing rejects malformed coordinates', () => {
  it('never returns a NaN tuple for a 2D key', () => {
    expect(() => parseKey2('1,0,0')).toThrow(/Invalid 2D key/);
    expect(() => parseKey2('1')).toThrow(/Invalid 2D key/);
    expect(() => parseKey2('1,')).toThrow(/Invalid 2D key/);
    expect(() => parseKey2('x,y')).toThrow(/Invalid 2D key/);
    expect(parseKey2('1,0')).toEqual([1, 0]);
  });

  it('never returns a NaN tuple for a 3D key', () => {
    expect(() => parseKey3('1,0')).toThrow(/Invalid 3D key/);
    expect(() => parseKey3('1,0,NaN')).toThrow(/Invalid 3D key/);
    expect(parseKey3('1,0,2')).toEqual([1, 0, 2]);
  });
});

describe('protected space covers fixed blocks too', () => {
  it('rejects a level whose authored fixed voxel sits in protected space', () => {
    const level = getLevel('01')!;
    const fixedCell = level.fixed[0];
    const bad: LevelData = { ...level, protectedCells: [fixedCell] };
    const world = buildWorld(initialDrawings(bad), bad);
    const check = new GameSession('01').validateDraft(world);
    expect(check.legal).toBe(false);
    expect(check.conflictCells).toContain(key3(...fixedCell));
    expect(check.reasons[0]).toContain('保护空间');
  });

  it('every shipped level keeps fixed blocks out of protected space', () => {
    for (const id of LEVELS.map((l) => l.id)) {
      const level = getLevel(id)!;
      const world = buildWorld(initialDrawings(level), level);
      expect(new GameSession(id).validateDraft(world).legal, `level ${id}`).toBe(true);
    }
  });
});

describe('BFS contract', () => {
  it('a blocked START body is not a valid path', () => {
    const voxels = new Set([key3(0, 0, 0), key3(0, 1, 0), key3(1, 0, 0)]);
    expect(findPathOnVoxels([0, 0, 0], [1, 0, 0], voxels)).toBeUndefined();
  });

  it('start === goal with a pending checkpoint advances the checkpoint, not arrival', () => {
    const resident: Resident = {
      id: 'a', color: '#fff', start: [0, 0, 0], goal: [0, 0, 0], checkpoints: [[0, 0, 0]],
    };
    const runtime: ResidentRuntime = {
      id: 'a', position: [0, 0, 0], checkpointIndex: 0, arrived: false,
    };
    const result = advanceResidentOnVoxels(resident, runtime, new Set([key3(0, 0, 0)]));
    expect(result.runtime.checkpointIndex).toBe(1);
    expect(result.runtime.arrived).toBe(false);
    expect(result.path).toEqual([]);
  });
});

describe('commit / undo / history', () => {
  it('a no-op commit counts nothing and creates no undo snapshot', () => {
    const s = new GameSession('01');
    const result = s.commit();
    expect(result.noChange).toBe(true);
    expect(result.ok).toBe(false);
    expect(s.progress.writes).toBe(0);
    expect(s.canUndo).toBe(false);
  });

  it('a rejected rewrite reports an EMPTY voxel diff', () => {
    const s = new GameSession('04');
    s.setPixel('F', [3, 2], true);
    s.setPixel('T', [3, 3], true);
    s.setPixel('S', [3, 2], true); // ghost voxel in protected space
    const result = s.commit();
    expect(result.ok).toBe(false);
    expect(result.check.legal).toBe(false);
    expect(result.diff.added).toEqual([]);
    expect(result.diff.removed).toEqual([]);
    expect(s.progress.writes).toBe(0);
  });

  it('a locked-pixel violation never leaks a 2D key into conflictCells', () => {
    const s = new GameSession('04');
    // Forge an impossible draft directly: toggle() would refuse locked cells.
    s.draft.S.add(key2(0, 0));
    const check = s.validateDraft(s.previewWorld());
    expect(check.legal).toBe(false);
    expect(check.lockedPixels.some((k) => k.startsWith('S:'))).toBe(true);
    expect(check.conflictCells.every((k) => /^-?\d+,-?\d+,-?\d+$/.test(k))).toBe(true);
  });

  it('undo keeps the uncommitted draft the player drew after the commit', () => {
    const s = new GameSession('04');
    s.setPixel('F', [3, 2], true);
    s.setPixel('T', [3, 3], true);
    expect(s.commit().ok).toBe(true);
    expect(s.setPixel('S', [3, 2], true)).toBe(true); // pending, not committed
    expect(s.undo()).toBe(true);
    expect(s.progress.writes).toBe(0);
    expect(s.draft.S.has(key2(3, 2))).toBe(true);
    expect(s.hasDraftChanges).toBe(true);
    expect(s.world.voxels.size).toBe(new GameSession('04').world.voxels.size);
  });

  it('draft undo and clear never change the committed world', () => {
    const s = new GameSession('03');
    const before = s.world.voxels.size;
    s.setPixel('F', [2, 0], true);
    s.setPixel('S', [0, 0], true);
    expect(s.draftEditCount).toBe(2);
    expect(s.canUndoDraft).toBe(true);
    expect(s.undoDraft()).toBe(true);
    expect(s.draftEditCount).toBe(1);
    expect(s.world.voxels.size).toBe(before);
    expect(s.progress.writes).toBe(0);
    expect(s.clearDraft()).toBe(true);
    expect(s.hasDraftChanges).toBe(false);
    expect(s.canUndoDraft).toBe(false);
    expect(s.world.voxels.size).toBe(before);
  });

  it('the third page has a legal one-rewrite opening and does not punish the first attempt', () => {
    const s = new GameSession('03');
    expect(s.setPixel('F', [2, 0], true)).toBe(true);
    expect(s.setPixel('S', [0, 0], true)).toBe(true);
    expect(s.draftEditCount).toBe(2);
    expect(s.commit().ok).toBe(true);
    expect(s.isComplete()).toBe(true);
  });

  it('the upper-floor chapter really changes the editable height plane', () => {
    expect(new GameSession('16').level.size[1]).toBeGreaterThan(2);
    expect(new GameSession('16').level.residents[0].start[1]).toBe(2);
    expect(new GameSession('17').level.residents.map((r) => r.start[1]).sort()).toEqual([1, 3]);
    expect(new GameSession('25').level.mechanics).toContain('height');
  });

  it('history is capped so a long session cannot grow without bound', () => {
    const s = new GameSession('01');
    for (let i = 0; i < 70; i += 1) {
      s.setPixel('F', [1, 0], i % 2 === 0);
      expect(s.commit().ok).toBe(true);
    }
    let undos = 0;
    while (s.undo()) undos += 1;
    expect(undos).toBe(GameSession.HISTORY_LIMIT);
    expect(undos).toBeLessThan(70);
  });

  it('switching levels starts a fresh session with no leaked progress', () => {
    const first = new GameSession('01');
    first.setPixel('F', [1, 0], true);
    expect(first.commit().ok).toBe(true);
    const second = new GameSession('09');
    expect(second.level.id).toBe('09');
    expect(second.progress.writes).toBe(0);
    expect(second.canUndo).toBe(false);
    expect(second.isComplete()).toBe(false);
    expect(first.progress.writes).toBe(1); // original session untouched
  });
});

/**
 * The world is the clock. A drawing that rebuilds the identical voxel set used
 * to be a legal rewrite that still advanced every resident one leg — a free
 * "wait a beat" the solver does not model, so page 10 cleared in 4 while its
 * par badge said 5. The game now refuses it, and every reader of the draft
 * (commit, the pre-commit warning, the reach preview) has to agree.
 */
describe('图纸变了但世界没变：改写被拒绝', () => {
  /** A single pixel whose toggle rebuilds exactly the same voxels. */
  function findInertPixel(levelId: string): { view: 'F' | 'T' | 'S'; at: readonly [number, number] } {
    const probe = new GameSession(levelId);
    for (const view of VIEWS) {
      for (const at of probe.level.editable[view]) {
        const trial = new GameSession(levelId);
        trial.setPixel(view, at, !trial.draft[view].has(key2(at[0], at[1])));
        if (!trial.wouldChangeWorld()) return { view, at };
      }
    }
    throw new Error(`${levelId} has no inert pixel; pick another page for this test`);
  }

  it('不计改写次数、居民不动、不进撤销历史，预览也不承诺移动', () => {
    const levelId = '10';
    const { view, at } = findInertPixel(levelId);
    const s = new GameSession(levelId);
    const residentsBefore = JSON.stringify(s.progress.residents);

    expect(s.setPixel(view, at, !s.draft[view].has(key2(at[0], at[1])))).toBe(true);
    expect(s.hasDraftChanges).toBe(true);
    expect(s.wouldChangeWorld()).toBe(false);
    expect(s.draftBlockers()).toContain(SAME_WORLD_REASON);
    // The reach preview must not promise a walk the commit will refuse.
    expect(s.previewReach().every((r) => r.path.length === 0)).toBe(true);

    const result = s.commit();
    expect(result.ok).toBe(false);
    expect(result.sameWorld).toBe(true);
    expect(result.noChange).toBe(false);
    expect(result.check.reasons).toContain(SAME_WORLD_REASON);
    expect(result.diff).toEqual({ added: [], removed: [] });
    expect(s.progress.writes).toBe(0);
    expect(JSON.stringify(s.progress.residents)).toBe(residentsBefore);
    expect(s.canUndo).toBe(false);
    // The refused draft survives so the player can fix it instead of redoing it.
    expect(s.hasDraftChanges).toBe(true);
  });

  it('一旦世界真的会变，改写照常生效', () => {
    const s = new GameSession('01');
    s.setPixel('F', [1, 0], true);
    expect(s.wouldChangeWorld()).toBe(true);
    expect(s.draftBlockers()).toEqual([]);
    expect(s.commit().ok).toBe(true);
    expect(s.progress.writes).toBe(1);
  });
});
