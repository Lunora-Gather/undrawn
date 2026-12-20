/**
 * Level-data integrity and exhaustive state-space invariants.
 * Guards against accidental level-data holes (the spec requires fixing DATA,
 * never the shared maths) and against any legal world violating the rules.
 */
import { describe, it, expect } from 'vitest';
import { LEVELS } from '../levels';
import { GameSession } from '../game-state';
import {
  buildWorld, computeDynamic, initialDrawings, key2, key3, VIEWS,
} from '../voxel';
import type { Coord3, LevelData, ViewKind } from '../types';

function viewDims(level: LevelData, view: ViewKind): [number, number] {
  const [sx, sy, sz] = level.size;
  return view === 'F' ? [sx, sy] : view === 'T' ? [sx, sz] : [sz, sy];
}

function inBounds3([x, y, z]: readonly [number, number, number], level: LevelData): boolean {
  const [sx, sy, sz] = level.size;
  return x >= 0 && x < sx && y >= 0 && y < sy && z >= 0 && z < sz;
}

/** Every on/off combination of a level's editable pixels. */
function* allStates(level: LevelData): Generator<{ view: ViewKind; at: readonly [number, number]; on: boolean }[]> {
  const cells: { view: ViewKind; at: readonly [number, number] }[] = [];
  for (const view of VIEWS) for (const at of level.editable[view]) cells.push({ view, at });
  for (let mask = 0; mask < (1 << cells.length); mask += 1) {
    yield cells.map((c, i) => ({ ...c, on: (mask & (1 << i)) !== 0 }));
  }
}

describe('关卡数据一致性', () => {
  for (const level of LEVELS) {
    it(`${level.id} ${level.title}：坐标、锁定、固定方块与居民配置自洽`, () => {
      const fixed = new Set(level.fixed.map(([x, y, z]) => key3(x, y, z)));
      const protectedKeys = new Set(level.protectedCells.map(([x, y, z]) => key3(x, y, z)));

      for (const c of [...level.fixed, ...level.protectedCells]) {
        expect(inBounds3(c, level), `out-of-bounds cell ${c}`).toBe(true);
      }
      // A fixed block must never sit inside the world core it is meant to protect.
      for (const k of protectedKeys) expect(fixed.has(k)).toBe(false);

      // Residents (including ordered checkpoints) must stand on fixed support.
      for (const r of level.residents) {
        for (const c of [r.start, r.goal, ...r.checkpoints]) {
          expect(inBounds3(c, level)).toBe(true);
          expect(fixed.has(key3(...c)), `missing fixed support at ${c}`).toBe(true);
        }
      }

      for (const view of VIEWS) {
        const [d0, d1] = viewDims(level, view);
        const editable = new Set(level.editable[view].map(([a, b]) => key2(a, b)));
        const fixedOn = new Set(level.fixedOn[view].map(([a, b]) => key2(a, b)));
        for (const [a, b] of [...level.editable[view], ...level.fixedOn[view], ...(level.initialOn?.[view] ?? [])]) {
          expect(a >= 0 && a < d0 && b >= 0 && b < d1, `${view}(${a},${b}) out of bounds`).toBe(true);
        }
        // A cell cannot be both editable and locked-on.
        for (const k of fixedOn) expect(editable.has(k)).toBe(false);
        // initialOn must refer to editable cells only.
        for (const [a, b] of level.initialOn?.[view] ?? []) {
          expect(editable.has(key2(a, b))).toBe(true);
        }
      }

      // The initial world is always legal (no ghost voxel at t=0).
      const initial = buildWorld(initialDrawings(level), level);
      for (const k of initial.protectedSpace) expect(initial.dynamic.has(k)).toBe(false);
    });
  }
});

describe('全状态空间不变量', () => {
  for (const level of LEVELS) {
    it(`${level.id}：枚举全部图纸状态，合法世界永不违反核心约束`, () => {
      const fixedKeys = new Set(level.fixed.map(([x, y, z]) => key3(x, y, z)));
      let legalStates = 0;

      for (const state of allStates(level)) {
        const session = new GameSession(level.id);
        for (const s of state) session.setPixel(s.view, s.at, s.on);
        const result = session.commit();
        if (!result.ok) continue;
        legalStates += 1;

        const w = session.world;
        // 1. World core protection is never breached by a legal submission.
        for (const k of w.protectedSpace) expect(w.dynamic.has(k)).toBe(false);
        // 2. Fixed blocks are untouched by any drawing change.
        expect([...w.fixed].sort()).toEqual([...fixedKeys].sort());
        // 3. Every dynamic voxel satisfies V = F AND T AND S.
        for (const k of w.dynamic) {
          const [x, y, z] = k.split(',').map(Number);
          expect(w.drawings.F.cells.has(key2(x, y))).toBe(true);
          expect(w.drawings.T.cells.has(key2(x, z))).toBe(true);
          expect(w.drawings.S.cells.has(key2(z, y))).toBe(true);
        }
        // 4. The world is a deterministic function of the drawings alone.
        expect([...computeDynamic(w.drawings, level.size)].sort()).toEqual([...w.dynamic].sort());
        // 5. Residents never float and never stand inside a block.
        for (const r of session.progress.residents) {
          expect(w.voxels.has(key3(...r.position))).toBe(true);
          expect(w.voxels.has(key3(r.position[0], r.position[1] + 1, r.position[2]))).toBe(false);
        }
      }
      expect(legalStates).toBeGreaterThan(0);
    });
  }
});

describe('居民移动动画的数据契约', () => {
  // The engine replays CommitResult.movements as per-cell interpolation. If a
  // path ever skipped a cell, changed height or crossed empty space, the sphere
  // would visibly float or teleport. Guard that data here, in pure logic.
  for (const level of LEVELS) {
    it(`${level.id} ${level.title}：每次合法改写的路径连续、同高、有支撑且落在终点`, () => {
      for (const state of allStates(level)) {
        const session = new GameSession(level.id);
        for (const c of state) session.setPixel(c.view, c.at, c.on);
        const before = new Map<string, Coord3>(
          session.progress.residents.map((r) => [r.id, [...r.position] as Coord3]),
        );
        const result = session.commit();
        if (!result.ok) continue;
        const world = session.world;
        for (const def of level.residents) {
          const start = before.get(def.id)!;
          const path: Coord3[] = [start, ...(result.movements[def.id] ?? [])];
          const runtime = session.progress.residents.find((r) => r.id === def.id)!;
          expect(key3(...path[path.length - 1])).toBe(key3(...runtime.position));
          for (let i = 0; i < path.length; i += 1) {
            const [x, y, z] = path[i];
            expect(y, `resident ${def.id} changed height at step ${i}`).toBe(start[1]);
            expect(world.voxels.has(key3(x, y, z)), `step ${i} has no support`).toBe(true);
            expect(world.voxels.has(key3(x, y + 1, z)), `step ${i} blocks the body`).toBe(false);
            if (i > 0) {
              const [px, , pz] = path[i - 1];
              expect(Math.abs(x - px) + Math.abs(z - pz),
                `step ${i} is not a planar 4-neighbour move`).toBe(1);
            }
          }
        }
      }
    });
  }
});

describe('幽灵方块的数学必然性', () => {
  it('第四关：任何同时产生 A/B/C 的图纸状态都必然产生 D', () => {
    const level = LEVELS.find((l) => l.id === '04')!;
    for (const state of allStates(level)) {
      const session = new GameSession('04');
      for (const s of state) session.setPixel(s.view, s.at, s.on);
      const world = session.previewWorld();
      const hasA = world.dynamic.has(key3(3, 2, 0));
      const hasB = world.dynamic.has(key3(3, 4, 3));
      const hasC = world.dynamic.has(key3(1, 2, 3));
      if (hasA && hasB && hasC) {
        expect(world.dynamic.has(key3(3, 2, 3)), 'ghost D must emerge').toBe(true);
      }
    }
  });
});
