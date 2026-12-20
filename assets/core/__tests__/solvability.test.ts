/**
 * Exhaustive solvability search.
 * Enumerates all legal drawing states (editable pixels are few), then BFS over
 * commit sequences. Verifies reference solutions and minimum rewrite counts.
 * The fast search memoises every drawing world so the 8-pixel levels (256
 * states) can be checked exhaustively without replaying whole histories.
 */
import { describe, it, expect } from 'vitest';
import { GameSession } from '../game-state';
import { diagnoseStuck } from '../diagnosis';
import { solve } from '../solver';
import { LEVELS, getLevel } from '../levels';
import type { LevelData, ResidentRuntime, ViewKind } from '../types';
import { computeDynamic, draftFromDrawings, initialDrawings, key2, key3, VIEWS } from '../voxel';
import { advanceResidentOnVoxels } from '../pathfinding';

interface Action { view: ViewKind; at: readonly [number, number]; on: boolean }
type CellKey = string;

function allEditable(level: LevelData): { view: ViewKind; at: readonly [number, number]; k: CellKey }[] {
  const out: { view: ViewKind; at: readonly [number, number]; k: CellKey }[] = [];
  // Prefix the view so F(3,0) and S(3,0) are distinct keys in the state map.
  for (const view of VIEWS) for (const at of level.editable[view]) out.push({ view, at, k: `${view}:${key2(at[0], at[1])}` });
  return out;
}

/** Enumerate every possible drawing-state combination (on/off per editable pixel). */
function* allStates(level: LevelData): Generator<Record<string, boolean>> {
  const editables = allEditable(level);
  const n = editables.length;
  for (let mask = 0; mask < (1 << n); mask += 1) {
    const state: Record<string, boolean> = {};
    editables.forEach((e, i) => { state[e.k] = (mask & (1 << i)) !== 0; });
    yield state;
  }
}

function signature(session: GameSession): string {
  return session.progress.residents
    .map((r) => `${r.id}:${r.position.join(',')}:${r.checkpointIndex}:${r.arrived}`)
    .sort().join('|');
}

/**
 * BFS over action sequences. Each node stores the sequence of drawing-states
 * applied so far; replaying it from a fresh session reconstructs exact resident
 * progress (including ordered checkpoints). BFS depth = number of rewrites,
 * so the first complete replay gives the true minimum.
 */
function minWrites(levelId: string, maxDepth: number): number | undefined {
  const level = getLevel(levelId)!;
  const editables = allEditable(level);
  // Replay each distinct board through the real commit path. A complete
  // target drawing replaces every editable pixel, so two masks giving the
  // same voxels have exactly the same next moves. minWritesFast below still
  // checks every mask independently.
  const board = (voxels: ReadonlySet<string>) => [...voxels].sort().join(';');
  const states = new Map<string, Record<string, boolean>>();
  for (const mask of allStates(level)) {
    const world = cloneAt(mask, levelId).previewWorld();
    if ([...world.protectedSpace].some(k => world.dynamic.has(k))) continue;
    states.set(board(world.voxels), mask);
  }

  /** Replay a list of target drawing-states; return the resulting session or undefined if illegal. */
  function replay(seq: Record<string, boolean>[]): GameSession | undefined {
    const session = new GameSession(levelId);
    for (const target of seq) {
      for (const e of editables) session.setPixel(e.view, e.at, target[e.k]);
      if (!session.commit().ok) return undefined;
    }
    return session;
  }

  const seedSession = new GameSession(levelId);
  const initial = board(seedSession.world.voxels);
  interface Node { seq: Record<string, boolean>[]; world: string }
  const seen = new Set<string>([`${initial}|${signature(seedSession)}`]);
  const queue: Node[] = [{ seq: [], world: initial }];
  let head = 0;

  while (head < queue.length) {
    const node = queue[head++];
    if (node.seq.length >= maxDepth) continue;
    for (const [world, target] of states) {
      if (world === node.world) continue;
      const session = replay([...node.seq, target]);
      if (!session) continue;
      const key = `${world}|${signature(session)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (session.isComplete()) return node.seq.length + 1;
      queue.push({ seq: [...node.seq, target], world });
    }
  }
  return undefined;
}

function cloneAt(state: Record<string, boolean>, levelId: string): GameSession {
  const s = new GameSession(levelId);
  for (const e of allEditable(s.level)) s.setPixel(e.view, e.at, state[e.k]);
  return s;
}

/**
 * Exact, memoised minimum-rewrite search. A node is (drawing mask, resident
 * signature); a transition commits any different mask whose world is legal
 * (no ghost voxel, no resident losing support or being covered). Each legal
 * world is built once, so 8 editable pixels cost 256 worlds instead of
 * replaying thousands of commit histories.
 *
 * It deliberately knows NOTHING about the solver's shortcuts: it keeps one node
 * per drawing mask instead of one per world, so a mask that rebuilds the world
 * the node already stands in is a transition here. `commit()` refuses exactly
 * those (the world is the clock), which is why this search has to drop them
 * too — and why it is the check that the game and the par badge agree.
 */
function minWritesFast(level: LevelData, maxDepth: number): number | undefined {
  const editables = allEditable(level);
  const count = 1 << editables.length;
  const worlds: { voxels: Set<string>; protectedSpace: Set<string>; dynamic: Set<string> }[] = [];
  for (let mask = 0; mask < count; mask += 1) {
    const cells: Record<ViewKind, Set<string>> = { F: new Set(), T: new Set(), S: new Set() };
    for (const view of VIEWS) {
      for (const at of level.fixedOn[view] ?? []) cells[view].add(key2(at[0], at[1]));
      for (const at of level.initialOn?.[view] ?? []) cells[view].add(key2(at[0], at[1]));
    }
    editables.forEach((e, i) => {
      const k = key2(e.at[0], e.at[1]);
      if (mask & (1 << i)) cells[e.view].add(k); else cells[e.view].delete(k);
    });
    const drawings = { F: { cells: cells.F }, T: { cells: cells.T }, S: { cells: cells.S } };
    const dynamic = computeDynamic(drawings, level.size);
    worlds.push({
      dynamic,
      voxels: new Set([...level.fixed.map((c) => key3(...c)), ...dynamic]),
      protectedSpace: new Set(level.protectedCells.map((c) => key3(...c))),
    });
  }
  const legalMasks = worlds
    .map((w, mask) => ({ w, mask }))
    .filter(({ w }) => [...w.protectedSpace].every((k) => !w.dynamic.has(k)))
    .map(({ mask }) => mask);
  // World identity: fixed voxels are constant per level, so the dynamic set
  // alone identifies the world the way `commit()` compares it.
  const worldKeys = worlds.map((w) => [...w.dynamic].sort().join(';'));

  const seed = new GameSession(level.id);
  const startMask = editables.reduce((m, e, i) =>
    seed.draft[e.view].has(key2(e.at[0], e.at[1])) ? m | (1 << i) : m, 0);
  const runtimeSig = (rs: readonly ResidentRuntime[]): string =>
    rs.map((r) => `${r.id}:${r.position.join(',')}:${r.checkpointIndex}:${r.arrived ? 1 : 0}`).join('|');

  interface Node { mask: number; rs: ResidentRuntime[]; depth: number }
  const seen = new Set<string>([`${startMask}|${runtimeSig(seed.progress.residents)}`]);
  const queue: Node[] = [{ mask: startMask, rs: [...seed.progress.residents], depth: 0 }];
  // Once a rewrite changes the world, movement depends only on the target
  // mask and residents before the walk. BFS visits the least depth first.
  const expanded = new Set<string>();
  let head = 0;
  while (head < queue.length) {
    const node = queue[head++];
    if (node.depth >= maxDepth) continue;
    const before = runtimeSig(node.rs);
    for (const target of legalMasks) {
      if (target === node.mask) continue;
      // A drawing that rebuilds the identical world is refused by commit():
      // nobody walks, so it can never shorten a solution.
      if (worldKeys[target] === worldKeys[node.mask]) continue;
      const transition = `${target}|${before}`;
      if (expanded.has(transition)) continue;
      expanded.add(transition);
      const w = worlds[target];
      const supportOk = node.rs.every((r) => {
        const [x, y, z] = r.position;
        return w.voxels.has(key3(x, y, z)) && !w.voxels.has(key3(x, y + 1, z));
      });
      if (!supportOk) continue;
      const next = level.residents.map((def) => {
        const rt = node.rs.find((r) => r.id === def.id)!;
        return advanceResidentOnVoxels(def, rt, w.voxels).runtime;
      });
      if (next.every((r) => r.arrived)) return node.depth + 1;
      const key = `${target}|${runtimeSig(next)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ mask: target, rs: next, depth: node.depth + 1 });
    }
  }
  return undefined;
}

/** Turn every editable F/S gate off except the one phase pair (x,z). */
function setPhase(session: GameSession, x: number, z: number): void {
  for (const view of ['F', 'S'] as const) {
    for (const at of session.level.editable[view]) session.setPixel(view, at, false);
  }
  session.setPixel('F', [x, 0], true);
  session.setPixel('S', [z, 0], true);
}

describe('关卡可解性枚举搜索', () => {
  it('第一关：至少需要 1 次改写，参考解法可行', () => {
    const s = new GameSession('01');
    s.setPixel('F', [1, 0], true);
    const r = s.commit();
    expect(r.ok).toBe(true);
    expect(s.isComplete()).toBe(true);
    expect(minWrites('01', 3)).toBe(1);
  });

  it('第二关：至少需要 1 次改写，参考解法（开F关T）可行', () => {
    const s = new GameSession('02');
    s.setPixel('F', [1, 0], true);
    s.setPixel('T', [1, 2], false);
    const r = s.commit();
    expect(r.ok).toBe(true);
    expect(s.isComplete()).toBe(true);
    expect(minWrites('02', 3)).toBe(1);
  });

  it('第三关：两位居民共用一套图纸，1 次改写同时架好两座桥', () => {
    const s = new GameSession('03');
    expect(s.isComplete()).toBe(false);
    // The two outer lanes share F. Leave the middle lane closed.
    expect(s.setPixel('F', [2, 0], true)).toBe(true);
    expect(s.setPixel('S', [0, 0], true)).toBe(true);
    expect(s.commit().ok).toBe(true);
    expect(s.isComplete()).toBe(true);
    expect(s.progress.writes).toBe(1);
    expect(s.progress.residents.every((r) => r.arrived)).toBe(true);
    expect(minWrites('03', 3)).toBe(1);
  });

  it('第六关（相位入门）：先过弯再去终点，2 次改写', () => {
    const s = new GameSession('06');
    // 1: cross the first gap to the checkpoint at the turn.
    s.setPixel('F', [3, 0], true);
    s.setPixel('S', [0, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(s.progress.residents[0].checkpointIndex).toBe(1);
    expect(s.isComplete()).toBe(false);
    // 2: switch phase for the exit. Mixing both would hit the ghost cell.
    s.setPixel('F', [3, 0], false);
    s.setPixel('F', [4, 0], true);
    s.setPixel('S', [1, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(s.isComplete()).toBe(true);
    expect(minWrites('06', 4)).toBe(2);
  });

  it('第七关（相位三段）：三次改写，每段换一组光', () => {
    const s = new GameSession('07');
    const steps: [ViewKind, [number, number], boolean][][] = [
      [['F', [4, 0], true], ['S', [6, 0], true]],
      [['F', [5, 0], false], ['F', [4, 0], false], ['F', [0, 0], true], ['S', [6, 0], false], ['S', [2, 0], true]],
      [['F', [5, 0], true], ['S', [2, 0], false]],
    ];
    for (let i = 0; i < steps.length; i += 1) {
      for (const [view, at, on] of steps[i]) s.setPixel(view, at, on);
      expect(s.commit().ok, `rewrite ${i + 1} must be legal`).toBe(true);
      // Two checkpoints plus the goal: the third rewrite arrives rather than
      // ticking a third checkpoint.
      expect(s.progress.residents[0].checkpointIndex).toBe(Math.min(i + 1, 2));
      if (i < steps.length - 1) expect(s.isComplete()).toBe(false);
    }
    expect(s.isComplete()).toBe(true);
    expect(minWrites('07', 5)).toBe(3);
  });

  it('第四关：至少需要 2 次改写，参考解法可行，且无法通过一次改写全员抵达', () => {
    const s = new GameSession('04');
    // First rewrite: F(3,2) + T(3,3) -> A and B arrive.
    s.setPixel('F', [3, 2], true);
    s.setPixel('T', [3, 3], true);
    const r1 = s.commit();
    expect(r1.ok).toBe(true);
    const arrived = s.progress.residents.filter((x) => x.arrived).map((x) => x.id).sort();
    expect(arrived).toEqual(['a', 'b']);

    // Keep F for C's far gap, close T to avoid the protected intersection.
    s.setPixel('T', [3, 3], false);
    s.setPixel('S', [3, 2], true);
    const r2 = s.commit();
    expect(r2.ok).toBe(true);
    expect(s.isComplete()).toBe(true);

    // No single legal rewrite can complete all three residents.
    let oneWriteSolution = false;
    for (const state of allStates(getLevel('04')!)) {
      const trial = cloneAt(state, '04');
      if (!trial.commit().ok) continue;
      if (trial.isComplete()) { oneWriteSolution = true; break; }
    }
    expect(oneWriteSolution).toBe(false);
    expect(minWrites('04', 4)).toBe(2);
  });

  it('第五关：至少需要 3 次改写，参考解法 A→C→A 可行', () => {
    const s = new GameSession('05');
    // 1: F on, S off -> checkpoint 1
    s.setPixel('F', [3, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(s.progress.residents[0].checkpointIndex).toBe(1);
    // 2: F off, S on -> checkpoint 2
    s.setPixel('F', [3, 0], false);
    s.setPixel('S', [3, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(s.progress.residents[0].checkpointIndex).toBe(2);
    // 3: S off, F on -> goal
    s.setPixel('S', [3, 0], false);
    s.setPixel('F', [3, 0], true);
    expect(s.commit().ok).toBe(true);
    expect(s.isComplete()).toBe(true);
    expect(minWrites('05', 5)).toBe(3);
  });

  it('第八关：四个相位依次切换，4 次改写让两位居民绕完回环', () => {
    const s = new GameSession('08');
    const phases: [number, number][] = [[3, 1], [5, 4], [4, 5], [1, 3]];
    for (let i = 0; i < phases.length; i += 1) {
      const [x, z] = phases[i];
      setPhase(s, x, z);
      expect(s.commit().ok, `phase ${i + 1} must be legal`).toBe(true);
      if (i < phases.length - 1) expect(s.isComplete()).toBe(false);
    }
    expect(s.isComplete()).toBe(true);
    expect(s.progress.writes).toBe(4);
    expect(s.progress.residents.every((r) => r.arrived)).toBe(true);
  });

  it('第九关：五次改写且最后一个相位绕回起点', () => {
    const s = new GameSession('09');
    const phases: [number, number][] = [[4, 2], [6, 5], [5, 6], [2, 4], [4, 2]];
    for (let i = 0; i < phases.length; i += 1) {
      const [x, z] = phases[i];
      setPhase(s, x, z);
      expect(s.commit().ok, `phase ${i + 1} must be legal`).toBe(true);
      if (i < phases.length - 1) expect(s.isComplete()).toBe(false);
    }
    expect(s.isComplete()).toBe(true);
    expect(s.progress.writes).toBe(5);
  });

  it('不兼容的相位混开必然撞出幽灵方块，提交被拒绝', () => {
    const s = new GameSession('08');
    s.setPixel('F', [3, 0], true);
    s.setPixel('S', [1, 0], true);
    s.setPixel('F', [1, 0], true);
    s.setPixel('S', [3, 0], true);
    const result = s.commit();
    expect(result.ok).toBe(false);
    expect(result.check.reasons.join('；')).toContain('保护空间');
    expect(s.progress.writes).toBe(0);
  });

  it('每关的 minWrites 与穷举最短解一致（通关板的「最优」不能撒谎）', () => {
    for (const level of LEVELS) {
      expect(minWritesFast(level, level.minWrites + 1), level.id).toBe(level.minWrites);
    }
  // All 25 pages, including the large phase-mask searches: far past the default 5s.
  }, 600000);

  it('相位关的解空间远大于前几关，且不存在 1 次改写通关', () => {
    for (const id of ['06', '07', '08', '09']) {
      const level = getLevel(id)!;
      const editables = VIEWS.reduce((n, v) => n + level.editable[v].length, 0);
      // The gentle first phase page keeps two bridges (four gates); every later
      // one is at least a 64-state search.
      expect(editables, id).toBeGreaterThanOrEqual(id === '06' ? 4 : 6);
      expect(1 << editables).toBeGreaterThanOrEqual(id === '06' ? 16 : 64);
      let oneWrite = false;
      for (const state of allStates(level)) {
        const trial = cloneAt(state, id);
        if (trial.commit().ok && trial.isComplete()) { oneWrite = true; break; }
      }
      expect(oneWrite, `${id} must not be solvable in one rewrite`).toBe(false);
    }
  });
});

describe('教学关的决策与容错', () => {
  // A mask belongs to its exact board. Old drafts on changed boards must not
  // be interpreted as different clicks, even when the number of gates matches.
  const previousLayouts = {
    '03': 3151329251, '04': 3640099211, '06': 2027322706, '16': 492195874,
    '17': 1051826480, '18': 585825140, '19': 1805693249,
  };
  for (const [id, layout] of Object.entries(previousLayouts)) {
    it(`${id}：旧草稿不会误用，全亮解不开，每个合法开局都有补救路线`, () => {
      const level = getLevel(id)!;
      const base = new GameSession(id);
      expect(GameSession.resume(id, { ...base.checkpoint(), layout })).toBeUndefined();
      for (const { view, at } of allEditable(level)) base.setPixel(view, at, true);
      base.commit();
      expect(base.isComplete()).toBe(false);

      const openings = new Set<string>();
      const optimal = new Set<string>();
      for (const mask of allStates(level)) {
        const game = cloneAt(mask, id);
        if (!game.commit().ok) continue;
        const key = [...game.world.dynamic].sort().join(';');
        openings.add(key);
        if (game.isComplete()) {
          optimal.add(key);
          continue;
        }
        const solution = solve(level, game.world.drawings, game.progress.residents);
        expect(solution, key).toBeDefined();
        if (solution!.remaining + 1 === level.minWrites) optimal.add(key);
        for (const step of solution!.steps) {
          for (const cell of step) game.setPixel(cell.view, [cell.a, cell.b], cell.on);
          expect(game.commit().ok).toBe(true);
        }
        expect(game.isComplete()).toBe(true);
      }
      expect(optimal.size).toBeGreaterThan(0);
      expect(optimal.size).toBeLessThan(openings.size);
    });
  }

  it('第六关先搭出口要多花一次改写，但不用重置', () => {
    const game = new GameSession('06');
    game.toggle('F', [4, 0]);
    game.toggle('S', [1, 0]);
    expect(game.commit().ok).toBe(true);
    expect(game.progress.residents[0].checkpointIndex).toBe(0);
    expect(solve(game.level, game.world.drawings, game.progress.residents)?.remaining).toBe(2);
  });

  it('第十七关交叉处多亮一层会挡住下层居民，诊断指出头顶的格子', () => {
    const game = new GameSession('17');
    for (const { view, at } of allEditable(game.level)) game.setPixel(view, at, true);
    expect(game.commit().ok).toBe(true);
    expect(game.progress.residents.map(r => r.arrived)).toEqual([false, true]);
    expect(diagnoseStuck(game.level, game.progress, game.world)[0].blocked).toEqual([2, 2, 2]);
    game.toggle('F', [2, 2]);
    expect(game.commit().ok).toBe(true);
    expect(game.isComplete()).toBe(true);
  });

  it('弯道上的缺口诊断必须指向真实可生成的桥面', () => {
    for (const id of ['04', '05', '06', '07', '16', '17', '18', '19']) {
      const level = getLevel(id)!;
      const possible = new Set<string>();
      const missing = new Set<string>();
      for (const mask of allStates(level)) {
        const game = cloneAt(mask, id);
        if (game.hasDraftChanges && !game.commit().ok) continue;
        for (const k of game.world.dynamic) possible.add(k);
        for (const report of diagnoseStuck(level, game.progress, game.world)) {
          if (report.missing) missing.add(key3(...report.missing));
        }
      }
      expect(missing.size, id).toBeGreaterThan(0);
      for (const k of missing) expect(possible.has(k), id + ' ' + k).toBe(true);
    }
  });
});
