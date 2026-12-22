/**
 * The "why am I still stuck" feedback must name a real missing voxel, not a
 * generic hint. These tests pin the diagnosis to the exact BFS target and to
 * the first broken cell on the geometric path toward it.
 */
import { describe, it, expect } from 'vitest';
import type { LevelData, Progress } from '../types';
import { GameSession } from '../game-state';
import { getLevel } from '../levels';
import { buildWorld, initialDrawings } from '../voxel';
import { diagnoseStuck, routeFeedback } from '../diagnosis';

describe('未通关原因诊断', () => {
  it('第一关初始态：指出唯一缺口 (1,0,0)', () => {
    const s = new GameSession('01');
    const reports = diagnoseStuck(s.level, s.progress, s.world);
    expect(reports).toHaveLength(1);
    expect(reports[0].residentId).toBe('a');
    expect(reports[0].missing).toEqual([1, 0, 0]);
    expect(reports[0].text).toContain('居民 A');
    expect(reports[0].text).toContain('(1,0,0)');
    expect(reports[0].text).toContain('缺少支撑方块');
    expect(reports[0].targetKind).toBe('goal');
  });

  it('通关后不再给出任何未抵达原因', () => {
    const s = new GameSession('01');
    s.setPixel('F', [1, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(s.isComplete()).toBe(true);
    expect(diagnoseStuck(s.level, s.progress, s.world)).toEqual([]);
    expect(routeFeedback(s.level, s.progress, s.world).stuck).toEqual([]);
  });

  it('第四关首次改写：说明居民 C 仍缺 (1,2,3)', () => {
    const s = new GameSession('04');
    s.setPixel('F', [3, 2], true);
    s.setPixel('T', [3, 3], true);
    expect(s.commit().ok).toBe(true);
    const reports = diagnoseStuck(s.level, s.progress, s.world);
    expect(reports).toHaveLength(1);
    expect(reports[0].residentId).toBe('c');
    expect(reports[0].missing).toEqual([1, 2, 3]);
  });

  it('第五关抵达检查点后：说明下一个检查点的通路缺口', () => {
    const s = new GameSession('05');
    s.setPixel('F', [3, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(s.progress.residents[0].checkpointIndex).toBe(1);
    const reports = diagnoseStuck(s.level, s.progress, s.world);
    expect(reports).toHaveLength(1);
    expect(reports[0].targetKind).toBe('checkpoint');
    expect(reports[0].checkpointIndex).toBe(1);
    expect(reports[0].text).toContain('检查点 2');
    expect(reports[0].missing).not.toBeNull();
  });

  it('第八关第一相位：A 已到检查点，B 缺 (5,0,4)', () => {
    const s = new GameSession('08');
    s.setPixel('F', [3, 0], true);
    s.setPixel('S', [1, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(s.progress.residents.find((r) => r.id === 'a')!.checkpointIndex).toBe(1);
    const reports = diagnoseStuck(s.level, s.progress, s.world);
    expect(reports).toHaveLength(2);
    const b = reports.find((r) => r.residentId === 'b')!;
    expect(b.missing).toEqual([5, 0, 4]);
    expect(b.text).toContain('居民 B');
    // A is at checkpoint 1 but not yet at its goal, so its next target is
    // diagnosed too; the UI caps the visible lines at two.
    expect(reports.find((r) => r.residentId === 'a')!.targetKind).toBe('checkpoint');
    expect(routeFeedback(s.level, s.progress, s.world).stuck).toHaveLength(2);
  });

  it('第九关第一相位：B 缺 (6,0,5)，诊断不覆盖已抵达的居民', () => {
    const s = new GameSession('09');
    s.setPixel('F', [4, 0], true);
    s.setPixel('S', [2, 0], true);
    expect(s.commit().ok).toBe(true);
    const reports = diagnoseStuck(s.level, s.progress, s.world);
    expect(reports).toHaveLength(2);
    const b = reports.find((r) => r.residentId === 'b')!;
    expect(b.missing).toEqual([6, 0, 5]);
    const { stuck: capped, routeGaps } = routeFeedback(s.level, s.progress, s.world, 1);
    expect(routeGaps).toEqual([{ voxel: reports[0].missing!.join(','), missing: true }]);
    expect(capped).toHaveLength(1);
    expect(capped[0]).toContain('另有 1 位居民未抵达');
  });

  it('身体被新增方块挡住时，诊断指出身体坐标而不是支撑', () => {
    const level = getLevel('01')!;
    const s = new GameSession('01');
    // A legal world where the goal support exists but a voxel sits above the
    // intermediate cell can be built directly for the pure diagnostic function.
    const world = {
      ...s.world,
      voxels: new Set(['0,0,0', '1,0,0', '2,0,0', '1,1,0']),
    };
    const reports = diagnoseStuck(level, s.progress, world);
    expect(reports).toHaveLength(1);
    expect(reports[0].missing).toBeNull();
    expect(reports[0].blocked).toEqual([1, 1, 0]);
    expect(reports[0].text).toContain('挡住身体');
    expect(routeFeedback(level, s.progress, world).routeGaps).toEqual([{ voxel: '1,1,0', missing: false }]);
  });

  it('names the BFS reachable boundary, not a naive straight-line gap', () => {
    const level: LevelData = {
      ...getLevel('01')!,
      id: 'detour',
      size: [5, 1, 3],
      fixed: [[0, 0, 0], [0, 0, 1], [1, 0, 1], [3, 0, 1], [4, 0, 1]],
      editable: { F: [[1, 0], [2, 0]], T: [], S: [] },
      fixedOn: { F: [], T: [[1, 0], [2, 1]], S: [[0, 0], [1, 0]] },
      residents: [{
        id: 'a', color: '#D8B17B', start: [0, 0, 0], goal: [4, 0, 1], checkpoints: [],
      }],
    };
    const progress: Progress = {
      residents: [{ id: 'a', position: [0, 0, 0], checkpointIndex: 0, arrived: false }],
      writes: 1,
    };
    // The straight line 0 -> 1 -> 2 -> 3 -> 4 at z=0 is broken at (1,0,0),
    // but BFS has already detoured through (0,0,1) and (1,0,1). The cell
    // that really holds the component back is (2,0,1), closest to the goal.
    const world = buildWorld(initialDrawings(level), level);
    const reports = diagnoseStuck(level, progress, world);
    expect(reports).toHaveLength(1);
    expect(reports[0].missing).toEqual([2, 0, 1]);
    expect(reports[0].text).not.toContain('(1,0,0)');
    expect(reports[0].text).toContain('缺少支撑方块');
    expect(reports[0].text).toContain('可尝试');
  });

  it('never tells the player to press a disabled commit button', () => {
    const s = new GameSession('01');
    const world = { ...s.world, voxels: new Set(['0,0,0', '1,0,0', '2,0,0']) };
    const reports = diagnoseStuck(s.level, s.progress, world);
    expect(reports).toHaveLength(1);
    expect(reports[0].missing).toBeNull();
    expect(reports[0].text).toContain('通路已连上');
    expect(reports[0].text).not.toContain('提交一次改写');
    expect(reports[0].text).toContain('每次改写只走一站');
    expect(routeFeedback(s.level, s.progress, world).routeGaps).toEqual([]);
  });

  it('counts the residents hidden by the two-line limit', () => {
    const s = new GameSession('04');
    const lines = routeFeedback(s.level, s.progress, s.world).stuck;
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('另有 1 位居民未抵达');
  });
});
