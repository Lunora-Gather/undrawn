import { describe, it, expect } from 'vitest';
import { GameSession } from '../game-state';
import { findPath } from '../pathfinding';
import { LEVELS, getLevel } from '../levels';
import {
  buildWorld, computeDynamic, controlledLine, draftFromDrawings,
  drawingsFromDraft, ineffectivePixels, initialDrawings, key2, key3, voxelDiff,
} from '../voxel';
import type { Drawing, LevelData, ViewKind } from '../types';

function drawing(cells: string[]): Drawing {
  return { cells: new Set(cells) };
}

describe('三视图数学规则', () => {
  it('V(x,y,z) = F(x,y) AND T(x,z) AND S(z,y)', () => {
    const size = [4, 4, 4] as const;
    const drawings = {
      F: drawing([key2(1, 2)]),
      T: drawing([key2(1, 3)]),
      S: drawing([key2(3, 2)]), // S(z=3, y=2)
    };
    const voxels = computeDynamic(drawings, size);
    expect([...voxels]).toEqual([key3(1, 2, 3)]);
    // A single closed condition removes the voxel.
    expect(computeDynamic({
      F: drawings.F, T: drawings.T, S: drawing([]),
    }, size).size).toBe(0);
  });

  it('同一图纸状态总是产生相同的体素世界（确定性）', () => {
    const level = getLevel('04')!;
    const d = initialDrawings(level);
    const a = [...computeDynamic(d, level.size)].sort();
    const b = [...computeDynamic(d, level.size)].sort();
    expect(a).toEqual(b);
    expect(buildWorld(d, level).dynamic.size).toBe(buildWorld(d, level).dynamic.size);
  });

  it('固定方块不受图纸修改影响', () => {
    const level = getLevel('01')!;
    const session = new GameSession('01');
    const before = new Set(session.world.fixed);
    session.toggle('F', [1, 0]);
    session.commit();
    expect(session.world.fixed).toEqual(before);
    expect(before.has(key3(0, 0, 0))).toBe(true);
    expect(before.has(key3(2, 0, 0))).toBe(true);
  });

  it('幽灵方块由三视图关系自然产生，非硬编码', () => {
    // A=(3,2,5) => F(3,2); B=(3,4,3) => T(3,3); C=(5,2,3) => S(3,2).
    // D=(3,2,3) must appear when all three pixels are on.
    const size = [7, 6, 7] as const;
    const drawings = {
      F: drawing([key2(3, 2), key2(3, 4), key2(5, 2)]),
      T: drawing([key2(3, 5), key2(3, 3), key2(5, 3)]),
      S: drawing([key2(5, 2), key2(3, 4), key2(3, 2)]),
    };
    const voxels = computeDynamic(drawings, size);
    expect(voxels.has(key3(3, 2, 5))).toBe(true); // A
    expect(voxels.has(key3(3, 4, 3))).toBe(true); // B
    expect(voxels.has(key3(5, 2, 3))).toBe(true); // C
    expect(voxels.has(key3(3, 2, 3))).toBe(true); // ghost D
  });

  it('控制线段覆盖正确的空间方向', () => {
    const size = [3, 2, 4] as const;
    expect(controlledLine('F', [1, 0], size).map(key3join)).toEqual(['1,0,0', '1,0,1', '1,0,2', '1,0,3']);
    expect(controlledLine('T', [1, 2], size).map(key3join)).toEqual(['1,0,2', '1,1,2']);
    expect(controlledLine('S', [2, 1], size).map(key3join)).toEqual(['0,1,2', '1,1,2', '2,1,2']);
  });

  it('voxelDiff 精确区分新增与删除', () => {
    const d = voxelDiff(new Set(['a', 'b']), new Set(['b', 'c']));
    expect(d.added).toEqual(['c']);
    expect(d.removed).toEqual(['a']);
  });
});

function key3join(c: readonly [number, number, number]): string { return key3(...c); }

describe('锁定像素与保护空间', () => {
  it('锁定像素无法修改', () => {
    const session = new GameSession('01');
    // T(1,0) is fixed on and locked.
    expect(session.setPixel('T', [1, 0], false)).toBe(false);
    expect(session.draft.T.has(key2(1, 0))).toBe(true);
    // F(1,0) is editable.
    expect(session.setPixel('F', [1, 0], true)).toBe(true);
  });

  it('第二关：开启 F(1,0) 但不关 T(1,2) 会侵入保护空间，禁止提交', () => {
    const session = new GameSession('02');
    session.setPixel('F', [1, 0], true);
    const result = session.commit();
    expect(result.ok).toBe(false);
    expect(result.check.conflictCells).toContain(key3(1, 0, 2));
  });

  it('第四关：三个关键像素同时开启产生幽灵方块，禁止提交', () => {
    const session = new GameSession('04');
    session.setPixel('F', [3, 2], true);
    session.setPixel('T', [3, 3], true);
    session.setPixel('S', [3, 2], true);
    const result = session.commit();
    expect(result.ok).toBe(false);
    expect(result.check.conflictCells).toContain(key3(3, 2, 3));
  });

  it('第五关：F 与 S 同时开启产生幽灵方块，禁止提交', () => {
    const session = new GameSession('05');
    session.setPixel('F', [3, 0], true);
    session.setPixel('S', [3, 0], true);
    const result = session.commit();
    expect(result.ok).toBe(false);
    expect(result.check.conflictCells).toContain(key3(3, 0, 3));
  });
});

describe('居民寻路', () => {
  it('居民不会穿墙、悬空或进入非法位置', () => {
    const level = getLevel('01')!;
    const empty = buildWorld(initialDrawings(level), level);
    // No bridge -> no path from (0,0,0) to (2,0,0).
    expect(findPath([0, 0, 0], [2, 0, 0], empty)).toBeUndefined();
    const session = new GameSession('01');
    session.setPixel('F', [1, 0], true);
    session.commit();
    const path = findPath([0, 0, 0], [2, 0, 0], session.world);
    expect(path).toBeDefined();
    expect(path!.every((p) => p[1] === 0)).toBe(true); // same height
  });

  it('没有合法路径时居民保持原地', () => {
    const session = new GameSession('01');
    session.setPixel('F', [1, 0], true);
    // Commit with no actual changes to pixels? We change then revert via setPixel.
    session.setPixel('F', [1, 0], false);
    const result = session.commit();
    expect(Object.values(result.movements).every((m) => m.length === 0)).toBe(true);
    expect(session.progress.residents[0].position).toEqual([0, 0, 0]);
  });
});

describe('撤销与重置', () => {
  it('撤销恢复图纸、体素、居民位置、检查点与改写次数', () => {
    const session = new GameSession('01');
    const snapWorld = session.world.voxels;
    const snapPos = session.progress.residents[0].position;
    session.setPixel('F', [1, 0], true);
    session.commit();
    expect(session.progress.writes).toBe(1);
    expect(session.isComplete()).toBe(true);
    expect(session.undo()).toBe(true);
    expect(session.progress.writes).toBe(0);
    expect(session.world.voxels).toEqual(snapWorld);
    expect(session.progress.residents[0].position).toEqual(snapPos);
    expect(session.isComplete()).toBe(false);
  });

  it('重置恢复初始状态并清空历史', () => {
    const session = new GameSession('02');
    session.setPixel('F', [1, 0], true);
    session.setPixel('T', [1, 2], false);
    session.commit();
    expect(session.progress.writes).toBe(1);
    session.reset();
    expect(session.progress.writes).toBe(0);
    expect(session.canUndo).toBe(false);
    expect(session.draft.T.has(key2(1, 2))).toBe(true); // initialOn restored
  });

  it('空改写与快速重复提交都不会多算改写次数', () => {
    const session = new GameSession('01');
    const empty = session.commit();
    expect(empty.ok).toBe(false);
    expect(empty.noChange).toBe(true);
    expect(session.progress.writes).toBe(0);
    expect(session.canUndo).toBe(false);

    session.setPixel('F', [1, 0], true);
    expect(session.commit().ok).toBe(true);
    const rapid = session.commit(); // a second click before any animation
    expect(rapid.ok).toBe(false);
    expect(rapid.noChange).toBe(true);
    expect(session.progress.writes).toBe(1);
    expect(session.isComplete()).toBe(true);
  });

  it('hasDraftChanges 精确反映草稿与正式世界的差异', () => {
    const session = new GameSession('01');
    expect(session.hasDraftChanges).toBe(false);
    session.setPixel('F', [1, 0], true);
    expect(session.hasDraftChanges).toBe(true);
    session.setPixel('F', [1, 0], false);
    expect(session.hasDraftChanges).toBe(false);
  });

  it('越界像素被拒绝，不会污染草稿', () => {
    const session = new GameSession('01');
    expect(session.setPixel('F', [99, 0], true)).toBe(false);
    expect(session.setPixel('F', [0, -1], true)).toBe(false);
    expect(session.setPixel('F', [1.5, 0], true)).toBe(false);
    // Level 01 has no fixed-on F cells; T(1,0) and S(0,0) are the locked ones.
    expect(session.draft.F.size).toBe(0);
    expect(session.draft.T.has(key2(1, 0))).toBe(true);
    expect(session.draft.S.has(key2(0, 0))).toBe(true);
    expect(session.hasDraftChanges).toBe(false);
  });

  it('撤销恢复完整状态，包含第五关的检查点进度', () => {
    const session = new GameSession('05');
    session.setPixel('F', [3, 0], true);
    expect(session.commit().ok).toBe(true);
    expect(session.progress.residents[0].checkpointIndex).toBe(1);
    expect(session.progress.writes).toBe(1);
    expect(session.undo()).toBe(true);
    expect(session.progress.writes).toBe(0);
    expect(session.progress.residents[0].checkpointIndex).toBe(0);
    expect(session.progress.residents[0].position).toEqual([2, 0, 1]);
    expect(session.draft.F.has(key2(3, 0))).toBe(false);
    expect(session.canUndo).toBe(false);
    expect(session.undo()).toBe(false);
  });

  it('居民身体与脚下支撑受合法性校验保护', () => {
    const session = new GameSession('02');
    session.setPixel('F', [1, 0], true);
    session.setPixel('T', [1, 2], false);
    expect(session.commit().ok).toBe(true);
    // A legal world never contains a voxel inside protected space.
    for (const k of session.world.protectedSpace) {
      expect(session.world.dynamic.has(k)).toBe(false);
    }
    // Residents always stand on a real voxel with clear body space.
    for (const r of session.progress.residents) {
      expect(session.world.voxels.has(key3(...r.position))).toBe(true);
      expect(session.world.voxels.has(key3(r.position[0], r.position[1] + 1, r.position[2]))).toBe(false);
    }
  });

  it('ineffectivePixels 识别开启但未产生任何体素的像素', () => {
    const level = getLevel('01')!;
    const drawings = initialDrawings(level);
    // F(1,0) is off: T and S cannot be flagged (they are on but produce voxels
    // only if F agrees, so they ARE ineffective at this point).
    const ineffective = ineffectivePixels(drawings, level.size);
    expect(ineffective).toContain('T:1,0');
    expect(ineffective).toContain('S:0,0');

    const session = new GameSession('01');
    session.setPixel('F', [1, 0], true);
    const after = ineffectivePixels(drawingsFromDraft(session.draft), level.size);
    expect(after).not.toContain('F:1,0');
    expect(after).not.toContain('T:1,0');
  });
});

describe('关卡数据完整性', () => {
  it('战役每一页都有数据且尺寸在约定范围内', () => {
    // The campaign may grow: what must never happen is a gap, a duplicate id or
    // a page that is not two-digit numbered from 01.
    expect(LEVELS.map((l) => l.id))
      .toEqual(LEVELS.map((_, i) => String(i + 1).padStart(2, '0')));
    expect(LEVELS.length).toBeGreaterThanOrEqual(9);
    for (const level of LEVELS) {
      // Explicit bounds: the old `d > 0 && d <= 7 || ...` expression was
      // always true because && binds tighter than ||, so it asserted nothing.
      const [sx, sy, sz] = level.size;
      expect(sx).toBeGreaterThan(0);
      expect(sx).toBeLessThanOrEqual(9);
      expect(sy).toBeGreaterThan(0);
      expect(sy).toBeLessThanOrEqual(9);
      expect(sz).toBeGreaterThan(0);
      expect(sz).toBeLessThanOrEqual(9);
      expect([1, 2, 4, 6]).toContain(sy); // flat, standard, upper-floor, and tall worlds
      expect(level.residents.length).toBeGreaterThan(0);
      expect(level.fixed.length).toBeGreaterThan(0);
    }
  });
});
