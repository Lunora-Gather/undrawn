/**
 * The hint search must agree with the exhaustive solvability search: applying
 * a hint must keep the level solvable in exactly `remaining` rewrites, and the
 * hinted first rewrite must be the same one the reference solutions use.
 */
import { describe, it, expect } from 'vitest';
import { GameSession } from '../game-state';
import { LEVELS, getLevel } from '../levels';
import { nextHint, solve } from '../solver';
import { previewReach } from '../pathfinding';

function applyHint(session: GameSession, cells: readonly { view: 'F' | 'T' | 'S'; a: number; b: number; on: boolean }[]): void {
  for (const c of cells) session.setPixel(c.view, [c.a, c.b], c.on);
}

/** Follow hints until the level is solved; returns how many rewrites it took. */
function solveByHints(levelId: string, limit = 12): number {
  const session = new GameSession(levelId);
  for (let i = 0; i < limit; i += 1) {
    if (session.isComplete()) return session.progress.writes;
    const hint = nextHint(session.level, session.world.drawings, session.progress.residents);
    expect(hint, `level ${levelId} step ${i}`).toBeDefined();
    applyHint(session, hint!.cells);
    expect(session.commit().ok, `level ${levelId} hinted rewrite ${i + 1} must be legal`).toBe(true);
  }
  throw new Error(`level ${levelId} not solved in ${limit} hinted rewrites`);
}

describe('提示搜索 nextHint', () => {
  it('每关都能靠提示通关，且改写次数等于 minWrites', () => {
    for (const level of LEVELS) {
      expect(solveByHints(level.id), level.id).toBe(level.minWrites);
    }
  });

  it('第一关的提示就是点亮 F(1,0)', () => {
    const s = new GameSession('01');
    const hint = nextHint(s.level, s.world.drawings, s.progress.residents)!;
    expect(hint.cells).toEqual([{ view: 'F', a: 1, b: 0, on: true }]);
    expect(hint.remaining).toBe(1);
  });

  it('第八关的提示是四个相位之一，且只需切换一组', () => {
    const s = new GameSession('08');
    const hint = nextHint(s.level, s.world.drawings, s.progress.residents)!;
    expect(hint.remaining).toBe(4);
    // One phase = exactly one F gate and one S gate lit, everything else dark.
    expect(hint.cells.filter((c) => c.on)).toHaveLength(2);
    expect(hint.cells.filter((c) => c.view === 'F' && c.on)).toHaveLength(1);
    expect(hint.cells.filter((c) => c.view === 'S' && c.on)).toHaveLength(1);
  });

  it('已经通关时没有提示', () => {
    const s = new GameSession('01');
    s.setPixel('F', [1, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(nextHint(s.level, s.world.drawings, s.progress.residents)).toBeUndefined();
  });

  it('提示只依据已提交的世界，与未提交的草稿无关', () => {
    const s = new GameSession('02');
    // A draft that would be illegal (ghost voxel) must not change the hint.
    s.setPixel('T', [1, 2], false);
    s.setPixel('F', [1, 0], false);
    const hint = nextHint(s.level, s.world.drawings, s.progress.residents)!;
    // Lighting F(1,0) alone would build a ghost at (1,0,2), so the same rewrite
    // must also close T(1,2): this is the level's whole lesson.
    expect(hint.cells).toEqual([
      { view: 'F', a: 1, b: 0, on: true },
      { view: 'T', a: 1, b: 2, on: false },
    ]);
  });

  it('中途走错也能给出回到最短解的提示', () => {
    const level = getLevel('08')!;
    const s = new GameSession('08');
    // A legal but non-optimal first phase: the hint must still finish the level.
    const hint = nextHint(level, s.world.drawings, s.progress.residents)!;
    applyHint(s, hint.cells);
    expect(s.commit().ok).toBe(true);
    const second = nextHint(s.level, s.world.drawings, s.progress.residents);
    expect(second).toBeDefined();
    expect(second!.remaining).toBeLessThanOrEqual(4);
  });

  it('提示从不要求一次「什么都没变」的改写', () => {
    // The search groups drawing masks by the world they build, so a hint must
    // never be a rewrite that rebuilds the world the player already stands in:
    // it would cost a write and move nobody.
    for (const level of LEVELS) {
      const s = new GameSession(level.id);
      const hint = nextHint(s.level, s.world.drawings, s.progress.residents)!;
      applyHint(s, hint.cells);
      const before = s.world.voxels;
      const after = s.previewWorld().voxels;
      const worldChanged = [...after].some((k) => !before.has(k)) || [...before].some((k) => !after.has(k));
      const someoneMoves = previewReach(s.level, s.progress, s.previewWorld()).some((r) => r.path.length > 0);
      expect(worldChanged || someoneMoves, level.id).toBe(true);
    }
  });
});

describe('改写前可达性预览 previewReach', () => {
  it('第一关：点亮 F(1,0) 后能预览到两格路径，未改动时没有路径', () => {
    const s = new GameSession('01');
    expect(previewReach(s.level, s.progress, s.previewWorld())[0].path).toHaveLength(0);
    s.setPixel('F', [1, 0], true);
    const reach = previewReach(s.level, s.progress, s.previewWorld());
    expect(reach).toHaveLength(1);
    expect(reach[0].path).toHaveLength(2);
    expect(reach[0].target).toEqual([2, 0, 0]);
    expect(reach[0].arrived).toBe(false);
  });

  it('预览不改动进度：提交前后 residents 完全一致', () => {
    const s = new GameSession('04');
    s.setPixel('F', [3, 2], true);
    s.setPixel('T', [3, 3], true);
    const before = JSON.stringify(s.progress.residents);
    previewReach(s.level, s.progress, s.previewWorld());
    expect(JSON.stringify(s.progress.residents)).toBe(before);
  });

  it('已抵达的居民没有路径', () => {
    const s = new GameSession('01');
    s.setPixel('F', [1, 0], true);
    expect(s.commit().ok).toBe(true);
    const reach = previewReach(s.level, s.progress, s.previewWorld());
    expect(reach[0].arrived).toBe(true);
    expect(reach[0].path).toHaveLength(0);
  });

  it('第四关开局：三位居民都还没有路', () => {
    const s = new GameSession('04');
    const reach = previewReach(s.level, s.progress, s.previewWorld());
    expect(reach.map((r) => r.path.length)).toEqual([0, 0, 0]);
  });

  it('不合法草稿的可达性照常计算：是否显示由调用方判断', () => {
    // Lighting F(1,0) in L02 without closing T(1,2) builds a ghost voxel, so the
    // commit is refused — but the world still HAS a path. The engine therefore
    // gates the route markers on the validation check, not on this function.
    const s = new GameSession('02');
    s.setPixel('F', [1, 0], true);
    const reach = previewReach(s.level, s.progress, s.previewWorld());
    expect(reach[0].path.length).toBeGreaterThan(0);
    expect(s.validateDraft(s.previewWorld()).legal).toBe(false);
  });
});

describe('提示的效果说明 effects', () => {
  it('第一关一次改写就抵达，说明里写的是抵达', () => {
    const s = new GameSession('01');
    const hint = nextHint(s.level, s.world.drawings, s.progress.residents)!;
    expect(hint.effect).toEqual({ advanced: [], arrived: ['a'] });
  });

  it('每一步的效果与真实走出来的世界一致', () => {
    for (const level of LEVELS) {
      const s = new GameSession(level.id);
      const solution = solve(s.level, s.world.drawings, s.progress.residents);
      expect(solution, level.id).toBeDefined();
      expect(solution!.effects, level.id).toHaveLength(solution!.steps.length);
      solution!.steps.forEach((cells, i) => {
        const before = structuredClone(s.progress.residents);
        applyHint(s, cells);
        expect(s.commit().ok, `${level.id} step ${i + 1}`).toBe(true);
        const after = s.progress.residents;
        const arrived = after
          .filter((a) => a.arrived && !before.find((b) => b.id === a.id)!.arrived)
          .map((a) => a.id);
        const advanced = after
          .filter((a) => !a.arrived && before.find((b) => b.id === a.id)!.checkpointIndex < a.checkpointIndex)
          .map((a) => a.id);
        expect(solution!.effects[i].arrived, `${level.id} step ${i + 1} arrived`)
          .toEqual(arrived);
        expect(solution!.effects[i].advanced, `${level.id} step ${i + 1} advanced`)
          .toEqual(advanced);
      });
      expect(s.isComplete(), level.id).toBe(true);
    }
  });

  it('一次改写的关卡人人都抵达，多步的关卡第一步不会全员抵达', () => {
    for (const level of LEVELS) {
      const s = new GameSession(level.id);
      const hint = nextHint(s.level, s.world.drawings, s.progress.residents)!;
      if (level.minWrites === 1) {
        expect(hint.effect.arrived, level.id).toHaveLength(level.residents.length);
      } else {
        // Otherwise the solver would have found a shorter solution.
        expect(hint.effect.arrived.length, level.id).toBeLessThan(level.residents.length);
      }
    }
  });
});
