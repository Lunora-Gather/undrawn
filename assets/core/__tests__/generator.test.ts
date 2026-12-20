/**
 * Generated levels must be indistinguishable from hand-made ones in the only
 * way that matters: the same invariants the integrity suite asserts for the
 * campaign, plus determinism (a daily puzzle is the same for everybody).
 */
import { describe, it, expect } from 'vitest';
import { GameSession } from '../game-state';
import {
  TIERS, dailyLevel, dailyLevelId, dailySeed, dailyTier, describeLevel, generateLevel, weeklyTheme,
} from '../generator';
import { getLevel, registerGeneratedLevel } from '../levels';
import { levelPhases } from '../phases';
import { nextHint, solve } from '../solver';
import type { LevelData } from '../types';
import { initialDrawings, key3 } from '../voxel';

const SEEDS = [1, 2, 3, 7, 11, 23, 42, 99, 123, 2026];
const TIERS_LIST = Object.keys(TIERS) as (keyof typeof TIERS)[];

function inBounds(level: LevelData, [x, y, z]: readonly [number, number, number]): boolean {
  const [sx, sy, sz] = level.size;
  return x >= 0 && x < sx && y >= 0 && y < sy && z >= 0 && z < sz;
}

/** Follow hints until the level is solved; returns how many rewrites it took. */
function solveByHints(level: LevelData, limit = 12): number {
  const session = new GameSession(level.id);
  for (let i = 0; i < limit; i += 1) {
    if (session.isComplete()) return session.progress.writes;
    const hint = nextHint(session.level, session.world.drawings, session.progress.residents);
    expect(hint, `level ${level.id} step ${i}`).toBeDefined();
    for (const cell of hint!.cells) session.setPixel(cell.view, [cell.a, cell.b], cell.on);
    expect(session.commit().ok, `level ${level.id} hinted rewrite ${i + 1} must be legal`).toBe(true);
  }
  throw new Error(`level ${level.id} not solved in ${limit} hinted rewrites`);
}

describe('生成器 generateLevel', { timeout: 60000 }, () => {
  it('同一种子永远生成同一关（每日一题的前提）', () => {
    for (const tier of TIERS_LIST) {
      for (const seed of SEEDS) {
        expect(generateLevel(seed, tier)).toEqual(generateLevel(seed, tier));
      }
    }
  });

  it('不同种子生成不同关卡', () => {
    const ids = new Set(SEEDS.map((seed) => JSON.stringify(generateLevel(seed, 'medium'))));
    expect(ids.size).toBe(SEEDS.length);
  });

  it('坐标、锁定、固定方块与居民配置自洽', () => {
    for (const tier of TIERS_LIST) {
      for (const seed of SEEDS) {
        const level = generateLevel(seed, tier);
        const fixed = new Set(level.fixed.map((c) => key3(...c)));
        const protectedKeys = new Set(level.protectedCells.map((c) => key3(...c)));

        for (const c of [...level.fixed, ...level.protectedCells]) {
          expect(inBounds(level, c), `${level.id} out-of-bounds ${c}`).toBe(true);
        }
        // A protected cell that is already solid could never be protected.
        for (const k of protectedKeys) expect(fixed.has(k), `${level.id} protected ${k} is fixed`).toBe(false);
        for (const resident of level.residents) {
          for (const cell of [resident.start, resident.goal, ...resident.checkpoints]) {
            expect(fixed.has(key3(...cell)), `${level.id} resident target ${cell} is not a platform`).toBe(true);
          }
        }
        for (const view of ['F', 'T', 'S'] as const) {
          for (const [a, b] of level.editable[view]) {
            const [d0, d1] = view === 'F' ? [level.size[0], level.size[1]]
              : view === 'T' ? [level.size[0], level.size[2]] : [level.size[2], level.size[1]];
            expect(a >= 0 && a < d0 && b >= 0 && b < d1, `${level.id} editable ${view}(${a},${b})`).toBe(true);
          }
        }
        expect(level.protectedCells.length, `${level.id} has no phase structure`).toBeGreaterThan(0);
        expect(levelPhases(level).length, `${level.id} exposes no phase`).toBeGreaterThan(0);
      }
    }
  });

  it('minWrites 与求解器一致，且落在档位区间内', () => {
    for (const tier of TIERS_LIST) {
      const spec = TIERS[tier];
      for (const seed of SEEDS) {
        const level = generateLevel(seed, tier);
        const solution = solve(
          level,
          initialDrawings(level),
          level.residents.map((r) => ({ id: r.id, position: r.start, checkpointIndex: 0, arrived: false })),
          spec.writes[1],
        );
        expect(solution, `${level.id} is unsolvable`).toBeDefined();
        expect(solution!.remaining, `${level.id} minWrites`).toBe(level.minWrites);
        expect(level.minWrites).toBeGreaterThanOrEqual(spec.writes[0]);
        expect(level.minWrites).toBeLessThanOrEqual(spec.writes[1]);
      }
    }
  });

  it('开局合法、无人已完成，且能靠提示通关', () => {
    for (const tier of TIERS_LIST) {
      for (const seed of SEEDS) {
        const level = generateLevel(seed, tier);
        registerGeneratedLevel(level);
        const session = new GameSession(level.id);
        expect(session.isComplete(), `${level.id} starts solved`).toBe(false);
        expect(session.validateDraft(session.previewWorld()).legal, `${level.id} opening world is illegal`).toBe(true);
        expect(solveByHints(level), `${level.id} hinted solve`).toBe(level.minWrites);
      }
    }
  });

  it('生成关卡能被关卡表解析（引擎与 UI 走同一条路）', () => {
    const level = generateLevel(7, 'medium');
    registerGeneratedLevel(level);
    expect(getLevel(level.id)).toEqual(level);
  });
});

describe('每日一题 dailyLevel', () => {
  it('同一日期永远同一关，不同日期不同关', () => {
    expect(dailyLevel('2026-12-07')).toEqual(dailyLevel('2026-12-07'));
    expect(dailyLevelId('2026-12-07')).toBe('d20261207');
    expect(dailySeed('2026-12-07')).not.toBe(dailySeed('2026-12-08'));
    expect(JSON.stringify(dailyLevel('2026-12-07'))).not.toBe(JSON.stringify(dailyLevel('2026-12-08')));
  });

  it('难度按星期轮换：周一周二入门，周末烧脑', () => {
    expect(dailyTier('2026-12-07')).toBe('easy'); // Monday
    expect(dailyTier('2026-12-09')).toBe('medium'); // Wednesday
    expect(dailyTier('2026-12-12')).toBe('hard'); // Saturday
    expect(dailyTier('2026-12-13')).toBe('hard'); // Sunday
  });

  it('周一换主题，同时保留改动前日期对应的题目高度', () => {
    expect(weeklyTheme('2026-12-09').baseY).toBe(0);
    expect(weeklyTheme('2026-12-13').baseY).toBe(2);
    expect(weeklyTheme('2026-12-14').baseY).toBe(0);
    expect(weeklyTheme('2026-12-17')).toEqual(weeklyTheme('2026-12-14'));
    expect(weeklyTheme('2026-12-20')).toEqual(weeklyTheme('2026-12-14'));
    expect(weeklyTheme('2026-12-21').baseY).toBe(2);
    expect(weeklyTheme('2027-01-03')).toEqual(weeklyTheme('2026-12-28'));
  });

  it('一整年每天都有可解的关卡', () => {
    const start = Date.UTC(2026, 0, 1);
    for (let day = 0; day < 365; day += 1) {
      const date = new Date(start + day * 86_400_000).toISOString().slice(0, 10);
      const level = dailyLevel(date);
      expect(level.minWrites, date).toBeGreaterThanOrEqual(2);
      expect(level.id).toBe(dailyLevelId(date));
      expect(describeLevel(level).split('\n').length).toBe(level.size[2]);
    }
  }, 120_000);
});
