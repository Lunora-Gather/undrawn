/**
 * Procedural levels: one seed → one level, validated by the same exhaustive
 * solver the hint button uses.
 *
 * The generator does not invent puzzle logic. It builds the ONE family the
 * campaign already teaches — a phase wheel: N bridges, each needing its own F
 * column gate and S row gate, split into two phases so that a phase's bridges
 * can be lit together while mixing phases builds a protected ghost voxel. It
 * varies the layout (a ring of platform, or a chain of islands), the phase
 * split, the routes and the distractors, and a candidate is only accepted when
 * the solver finds a shortest solution inside the tier's write band.
 * `minWrites` on a generated level is therefore a measured fact, exactly like
 * the hand-made ones.
 *
 * Everything here is pure and deterministic: the same seed always builds the
 * same level, which is what makes a daily puzzle the same for everybody.
 */
import type { Coord2, Coord3, LevelData, Mechanic, Resident } from './types';
import { dailyLevelId, hashKey, parseGeneratedLevelId, practiceLevelId } from './level-id';
import { solve } from './solver';
import { initialDrawings, key3 } from './voxel';

export { dailyLevelId, parseGeneratedLevelId, practiceLevelId };
export type { GeneratedSpec } from './level-id';

export type Tier = 'easy' | 'medium' | 'hard';

export interface TierSpec {
  /** Shown as the level theme. */
  readonly label: string;
  /** World width and depth; height is always 2 (floor + body space). */
  readonly grid: number;
  /** Bridges in the wheel. Each one costs one F gate and one S gate. */
  readonly bridges: number;
  readonly residents: number;
  /** Legs per resident, inclusive range. A leg is one commit's worth of walking. */
  readonly legs: readonly [min: number, max: number];
  /** Extra editable pixels that permit no voxel at all. */
  readonly distractors: number;
  /** Accepted minWrites band: below it the puzzle is trivial, above it a wall. */
  readonly writes: readonly [min: number, max: number];
  /** How often a candidate uses the ring layout instead of the island chain. */
  readonly ringShare: number;
  /** Ground plane for this variant. Raised weeks teach real vertical reading. */
  readonly baseY?: 0 | 2;
}

export const TIERS: Readonly<Record<Tier, TierSpec>> = {
  easy: { label: '入门', grid: 5, bridges: 2, residents: 1, legs: [2, 2], distractors: 0, writes: [2, 2], ringShare: 0.9 },
  medium: { label: '进阶', grid: 7, bridges: 3, residents: 1, legs: [3, 4], distractors: 1, writes: [3, 4], ringShare: 0.9 },
  hard: { label: '烧脑', grid: 7, bridges: 4, residents: 2, legs: [3, 4], distractors: 2, writes: [5, 6], ringShare: 0.9 },
};

const RESIDENT_COLORS = ['#D8B17B', '#80CFD0', '#C4BDD8'] as const;

/** Generated pages must not borrow the campaign's closing lines: a daily that
 *  ends with a chapter's sentence reads like a copy-paste, not a new page. */
const ENDINGS = [
  '今天的这一页，只为你落笔一次。',
  '同一张图纸，所有人解法各异。',
  '桥亮起的那一刻，答案已经在路上。',
  '又一天，又一页未曾落笔的世界。',
  '你把这一页画完了，明天还有下一页。',
  '相位轮转之间，藏着今天唯一的走法。',
  '没有人能替你落笔，但每个人看到的都是同一张图。',
  '一张图纸，一天的耐心。',
] as const;

/** Small, fast, seedable PRNG. Determinism is the whole point. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(items: readonly T[], rng: () => number): T => items[Math.floor(rng() * items.length)];

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

interface Layout {
  /** Every fixed voxel: the platforms the residents walk on. */
  readonly fixed: Coord3[];
  /** The gaps in walk order; gaps[i] joins anchors[i] and anchors[i+1]. */
  readonly gaps: Coord3[];
  /** One representative platform cell per segment. */
  readonly anchors: Coord3[];
  /** A ring closes on itself; a chain does not. */
  readonly cyclic: boolean;
}

/** Grow every island into a small platform, never touching a bridge or another island. */
function growPlatforms(
  rng: () => number,
  islands: readonly Coord3[],
  bridges: readonly Coord3[],
  grid: number,
): Coord3[] {
  const fixed = new Set<string>([...islands, ...bridges].map((c) => key3(...c)));
  const extra: Coord3[] = [];
  const inGrid = (x: number, z: number): boolean => x >= 0 && x < grid && z >= 0 && z < grid;
  for (const island of islands) {
    const want = Math.floor(rng() * 3); // 0..2 extra cells
    let added = 0;
    for (const [dx, dz] of shuffled(DIRS, rng)) {
      if (added >= want) break;
      const cell: Coord3 = [island[0] + dx, 0, island[2] + dz];
      if (!inGrid(cell[0], cell[2])) continue;
      const key = key3(...cell);
      if (fixed.has(key)) continue;
      // A platform cell must not become a second bridge or a second island:
      // either would change the routes the wheel was built for.
      const touchesBridge = DIRS.some(([ax, az]) => bridges.some((b) => b[0] === cell[0] + ax && b[2] === cell[2] + az));
      const touchesOtherIsland = DIRS.some(([ax, az]) => islands.some((i) => i[0] === cell[0] + ax && i[2] === cell[2] + az && i !== island));
      if (touchesBridge || touchesOtherIsland) continue;
      fixed.add(key);
      extra.push(cell);
      added += 1;
    }
  }
  return extra;
}

/**
 * A step-2 self-avoiding walk: islands land on one parity of the grid, bridges
 * on the other, so islands are never adjacent to each other and bridges never
 * touch. A bridge's two side cells must stay empty, otherwise the bridge would
 * touch a third island and open a shortcut the routes were not designed for.
 * Every bridge needs its own column and its own row: a shared gate would light
 * two bridges at once and blur the phase structure the puzzle is built on.
 */
export function chainLayout(rng: () => number, grid: number, bridges: number): Layout | undefined {
  const islands: Coord3[] = [];
  const cells: Coord3[] = [];
  const taken = new Set<string>();
  const inGrid = (x: number, z: number): boolean => x >= 0 && x < grid && z >= 0 && z < grid;
  const first: Coord3 = [Math.floor(rng() * grid), 0, Math.floor(rng() * grid)];
  islands.push(first);
  taken.add(key3(...first));
  for (let i = 0; i < bridges; i += 1) {
    const from = islands[i];
    let placed = false;
    for (const [dx, dz] of shuffled(DIRS, rng)) {
      const bridge: Coord3 = [from[0] + dx, 0, from[2] + dz];
      const island: Coord3 = [from[0] + 2 * dx, 0, from[2] + 2 * dz];
      if (!inGrid(bridge[0], bridge[2]) || !inGrid(island[0], island[2])) continue;
      if (taken.has(key3(...bridge)) || taken.has(key3(...island))) continue;
      const sides: Coord3[] = [[bridge[0] + dz, 0, bridge[2] + dx], [bridge[0] - dz, 0, bridge[2] - dx]];
      if (sides.some((s) => taken.has(key3(...s)))) continue;
      if (cells.some((b) => b[0] === bridge[0] || b[2] === bridge[2])) continue;
      islands.push(island);
      cells.push(bridge);
      taken.add(key3(...bridge));
      taken.add(key3(...island));
      placed = true;
      break;
    }
    if (!placed) return undefined;
  }
  const platform = growPlatforms(rng, islands, cells, grid);
  return { fixed: [...islands, ...platform], gaps: cells, anchors: islands, cyclic: false };
}

/**
 * A rectangular ring of platform with one gap per chosen edge — the shape the
 * hand-made phase levels use. Its interior is empty, which is exactly where
 * the cross pairs between two phases land, so the phase structure survives.
 */
export function ringLayout(rng: () => number, grid: number, gapCount: number): Layout | undefined {
  const span = 3 + Math.floor(rng() * Math.max(1, grid - 2));
  if (span > grid - 1) return undefined;
  const x0 = Math.floor(rng() * (grid - span));
  const z0 = Math.floor(rng() * (grid - span));
  const x1 = x0 + span;
  const z1 = z0 + span;
  // Two gaps must sit on adjacent edges: on opposite edges every cross pair
  // lands on the ring itself, so nothing could be protected and the phases
  // would collapse into "light everything".
  const edges = shuffled(['top', 'right', 'bottom', 'left'] as const, rng);
  const adjacent: Record<string, string> = { top: 'right', right: 'bottom', bottom: 'left', left: 'top' };
  const chosen = gapCount <= 2 ? [edges[0], adjacent[edges[0]]] : edges.slice(0, gapCount);
  const gaps: Coord3[] = [];
  for (const edge of chosen) {
    const at = 1 + Math.floor(rng() * (span - 1)); // strictly inside the edge
    if (edge === 'top') gaps.push([x0 + at, 0, z0]);
    else if (edge === 'bottom') gaps.push([x0 + at, 0, z1]);
    else if (edge === 'left') gaps.push([x0, 0, z0 + at]);
    else gaps.push([x1, 0, z0 + at]);
  }
  if (new Set(gaps.map((g) => g[0])).size !== gaps.length) return undefined;
  if (new Set(gaps.map((g) => g[2])).size !== gaps.length) return undefined;

  // Walk the perimeter once, cutting it at the gaps: what is left between two
  // consecutive gaps is one segment, and the cell after each gap is its anchor.
  const perimeter: Coord3[] = [];
  for (let x = x0; x <= x1; x += 1) perimeter.push([x, 0, z0]);
  for (let z = z0 + 1; z <= z1; z += 1) perimeter.push([x1, 0, z]);
  for (let x = x1 - 1; x >= x0; x -= 1) perimeter.push([x, 0, z1]);
  for (let z = z1 - 1; z > z0; z -= 1) perimeter.push([x0, 0, z]);
  const gapKeys = new Set(gaps.map((g) => key3(...g)));
  const fixed = perimeter.filter((c) => !gapKeys.has(key3(...c)));
  const anchors: Coord3[] = gaps.map((gap) => {
    const at = perimeter.findIndex((c) => key3(...c) === key3(...gap));
    return perimeter[(at + 1) % perimeter.length];
  });
  return { fixed, gaps, anchors, cyclic: true };
}

/** Which phase each bridge belongs to. Both phases must be used. */
export function splitPhases(rng: () => number, count: number): ('A' | 'B')[] {
  for (;;) {
    const out = Array.from({ length: count }, () => (rng() < 0.5 ? 'A' : 'B'));
    if (out.includes('A') && out.includes('B')) return out;
  }
}

/**
 * One resident's route: a walk along the segments whose every leg crosses
 * gaps of a SINGLE phase, because a resident only moves when the whole path
 * to its next target exists — with one phase lit at a time, a leg that mixes
 * phases could never be walked.
 */
export function routeAlong(
  rng: () => number,
  startIndex: number,
  segments: number,
  phases: readonly ('A' | 'B')[],
  legs: number,
  cyclic: boolean,
): { start: number; targets: number[] } | undefined {
  const targets: number[] = [];
  let at = startIndex;
  const wrap = (i: number): number => (cyclic ? ((i % segments) + segments) % segments : i);
  for (let leg = 0; leg < legs; leg += 1) {
    const options: { to: number; phase: 'A' | 'B' }[] = [];
    for (const dir of [1, -1]) {
      for (const len of [1, 2]) {
        const raw = at + dir * len;
        if (!cyclic && (raw < 0 || raw >= segments)) continue;
        const crossed: number[] = [];
        for (let i = 0; i < len; i += 1) crossed.push(wrap(dir > 0 ? at + i : at - 1 - i));
        const group = phases[crossed[0]];
        if (crossed.every((c) => phases[c] === group)) options.push({ to: wrap(raw), phase: group });
      }
    }
    if (options.length === 0) return undefined;
    at = pick(options, rng).to;
    targets.push(at);
  }
  return { start: startIndex, targets };
}

/** One candidate level, before the solver has judged it. */
export function buildCandidate(rng: () => number, spec: TierSpec, id: string, title: string): LevelData | undefined {
  const layout = rng() < spec.ringShare
    ? ringLayout(rng, spec.grid, spec.bridges)
    : chainLayout(rng, spec.grid, spec.bridges);
  if (!layout) return undefined;
  const baseY = spec.baseY ?? 0;
  const lift = (cells: readonly Coord3[]): Coord3[] => cells.map(([x, , z]): Coord3 => [x, baseY, z]);
  const { fixed, gaps: bridges, anchors, cyclic } = {
    fixed: lift(layout.fixed), gaps: lift(layout.gaps), anchors: lift(layout.anchors), cyclic: layout.cyclic,
  };
  const phases = splitPhases(rng, bridges.length);

  // Gate cells: every bridge, plus every cross pair between the two phases
  // that lands on empty space. A cross pair that lands on a platform or on
  // another bridge cannot be protected — the cell is already solid — so it
  // gets no gate at all, exactly like the hand-made phase levels, which only
  // materialise the direction that falls inside the ring.
  const occupied = new Set(fixed.map((c) => key3(...c)));
  for (const b of bridges) occupied.add(key3(...b));
  const gateT: Coord2[] = bridges.map((b) => [b[0], b[2]]);
  const protectedCells: Coord3[] = [];
  for (const [i, a] of bridges.entries()) {
    for (const [j, b] of bridges.entries()) {
      if (phases[i] === phases[j]) continue;
      const cross: Coord3 = [a[0], baseY, b[2]];
      if (occupied.has(key3(...cross))) continue;
      occupied.add(key3(...cross));
      gateT.push([a[0], b[2]]);
      protectedCells.push(cross);
    }
  }
  // Without a single protected cell there is no phase structure left: the
  // player could light both phases and the puzzle would collapse.
  if (protectedCells.length === 0) return undefined;
  const editableF: Coord2[] = bridges.map((b) => [b[0], baseY]);
  const editableS: Coord2[] = bridges.map((b) => [b[2], baseY]);

  // Distractors: a column or row with no gate at all. Toggling one costs a
  // rewrite and moves nobody, which is exactly the trap worth reading for.
  const usedX = new Set(bridges.map((b) => b[0]));
  const usedZ = new Set(bridges.map((b) => b[2]));
  const freeX = shuffled([...Array(spec.grid).keys()].filter((x) => !usedX.has(x)), rng);
  const freeZ = shuffled([...Array(spec.grid).keys()].filter((z) => !usedZ.has(z)), rng);
  for (let i = 0; i < spec.distractors; i += 1) {
    if (i % 2 === 0 && freeX.length > 0) editableF.push([freeX.shift()!, baseY]);
    else if (freeZ.length > 0) editableS.push([freeZ.shift()!, baseY]);
  }

  // One bridge may start lit: the first rewrite is then "take it away", which
  // is a different opening than "light the first one".
  const initialOn: { F: Coord2[]; T: Coord2[]; S: Coord2[] } = { F: [], T: [], S: [] };
  if (rng() < 0.4) {
    const lit = pick(bridges, rng);
    initialOn.F.push([lit[0], baseY]);
    initialOn.S.push([lit[2], baseY]);
  }

  const residents: Resident[] = [];
  const starts = shuffled([...anchors.keys()], rng);
  for (let r = 0; r < spec.residents; r += 1) {
    const legs = spec.legs[0] + Math.floor(rng() * (spec.legs[1] - spec.legs[0] + 1));
    const route = routeAlong(rng, starts[r % starts.length], anchors.length, phases, legs, cyclic);
    if (!route) return undefined;
    residents.push({
      id: 'abc'[r] ?? `r${r}`,
      color: RESIDENT_COLORS[r % RESIDENT_COLORS.length],
      start: anchors[route.start],
      goal: anchors[route.targets[route.targets.length - 1]],
      checkpoints: route.targets.slice(0, -1).map((t) => anchors[t]),
    });
  }

  return {
    id,
    title,
    theme: spec.label,
    size: [spec.grid, baseY + 2, spec.grid],
    mechanics: ['intersection'],
    editable: { F: editableF, T: [], S: editableS },
    ...(initialOn.F.length || initialOn.S.length ? { initialOn } : {}),
    fixedOn: { F: [], T: gateT, S: [] },
    fixed,
    protectedCells,
    residents,
    endingLine: pick(ENDINGS, rng),
    minWrites: 0,
  };
}

/** Mechanics the generated level really uses, derived from the solution. */
function mechanicsFor(level: LevelData, relit: boolean): Mechanic[] {
  const out: Mechanic[] = ['intersection', 'ghost'];
  if (level.size[1] > 2 || level.residents.some((r) => r.start[1] > 0)) out.push('height');
  if (level.residents.length > 1) out.push('multi-resident');
  if (level.residents.some((r) => r.checkpoints.length > 0)) out.push('checkpoint');
  if (relit) out.push('time-rewrite');
  out.push('phase');
  return out;
}

/** A level is only usable when the solver can solve it inside the tier band. */
export function judge(level: LevelData, spec: TierSpec): { score: number; minWrites: number; relit: boolean } | undefined {
  const drawings = initialDrawings(level);
  const residents = level.residents.map((r) => ({
    id: r.id, position: r.start, checkpointIndex: 0, arrived: false,
  }));
  const solution = solve(level, drawings, residents, spec.writes[1]);
  if (!solution) return undefined;
  const minWrites = solution.remaining;
  if (minWrites < spec.writes[0] || minWrites > spec.writes[1]) return undefined;

  // A step that exactly undoes the previous one is a wasted rewrite the player
  // would read as a mistake in the hint. It happens when a resident can already
  // walk its first leg in the opening world: the solver still needs SOME
  // rewrite to make the commit happen, and it picks the cheapest toggle.
  for (let i = 1; i < solution.steps.length; i += 1) {
    const previous = solution.steps[i - 1];
    const current = solution.steps[i];
    if (current.length !== previous.length) continue;
    const undone = current.every((cell) => previous.some((p) => p.view === cell.view && p.a === cell.a && p.b === cell.b && p.on !== cell.on));
    if (undone) return undefined;
  }

  // Replay the solution as gate states: a solution that keeps flipping the
  // same two states is a chore, not a puzzle, so distinct states are rewarded
  // and repeats are punished.
  const states: string[] = [];
  const state = new Map<string, boolean>();
  for (const [view, cells] of Object.entries(level.editable)) {
    for (const [a, b] of cells as Coord2[]) {
      const on = (level.initialOn?.[view as 'F' | 'S'] ?? []).some(([x, y]) => x === a && y === b);
      state.set(`${view}:${a},${b}`, on);
    }
  }
  for (const step of solution.steps) {
    for (const cell of step) state.set(`${cell.view}:${cell.a},${cell.b}`, cell.on);
    states.push([...state.entries()].filter(([, on]) => on).map(([k]) => k).sort().join('|'));
  }
  const distinctStates = new Set(states).size;
  const repeats = states.length - distinctStates;
  const relit = repeats > 0;
  // A ring reads as a place; a chain of single cells reads as a diagram.
  const ringBonus = level.fixed.length >= 12 ? 10 : 0;
  const score = minWrites * 4 + distinctStates * 8 + level.residents.length * 4 + (relit ? 4 : 0) + ringBonus - repeats * 6;
  return { score, minWrites, relit };
}

const CANDIDATES = 96;

/**
 * Build the level for one seed. Deterministic: the same (seed, tier) always
 * returns the same level. A rare crowded seed is retried with the next seed
 * BEFORE falling back to another tier, so the label the player sees always
 * matches the puzzle's measured write band.
 */
export function generateLevel(
  seed: number, tier: Tier, id = `g${seed}`, title = '生成关卡', baseY: 0 | 2 = 0, retry = 0, campaign = false,
): LevelData {
  // The published campaign is immutable content: tightening daily tiers must
  // not silently replace its hand-picked seeds or invalidate recorded solutions.
  const campaignWrites: Record<Tier, readonly [number, number]> = {
    easy: [2, 3], medium: [3, 5], hard: [4, 6],
  };
  const spec: TierSpec = { ...TIERS[tier], baseY, writes: campaign ? campaignWrites[tier] : TIERS[tier].writes };
  let best: { level: LevelData; score: number; minWrites: number; relit: boolean } | undefined;
  for (let attempt = 0; attempt < (campaign ? 48 : CANDIDATES); attempt += 1) {
    const rng = mulberry32(seed * 1000003 + attempt * 7919 + tier.length);
    const candidate = buildCandidate(rng, spec, id, title);
    if (!candidate) continue;
    const verdict = judge(candidate, spec);
    if (!verdict) continue;
    if (!best || verdict.score > best.score) {
      best = { level: candidate, score: verdict.score, minWrites: verdict.minWrites, relit: verdict.relit };
    }
  }
  if (!best) {
    if (retry < 4) return generateLevel(seed + 1, tier, id, title, baseY, retry + 1, campaign);
    if (tier !== 'easy') return generateLevel(seed, 'easy', id, title, baseY, retry, campaign);
    throw new Error(`generator found no level for seed ${seed}`);
  }
  return {
    ...best.level,
    mechanics: mechanicsFor(best.level, best.relit),
    minWrites: best.minWrites,
  };
}

/** Stable published campaign seeds keep their original measured write bands. */
export function generateCampaignLevel(seed: number, tier: Tier, id: string, title: string, baseY: 0 | 2 = 0): LevelData {
  return generateLevel(seed, tier, id, title, baseY, 0, true);
}

/** Tier by weekday: Monday is the gentle one, Sunday the long one. */
export function dailyTier(dateKey: string): Tier {
  const day = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  if (day === 1 || day === 2) return 'easy';
  if (day === 3 || day === 4 || day === 5) return 'medium';
  return 'hard';
}

/** A stable 32-bit seed from a YYYY-MM-DD key. */
export function dailySeed(dateKey: string): number {
  return hashKey(dateKey);
}

/** Alternate a real spatial variant every week, not just a cosmetic label. */
export function weeklyTheme(dateKey: string): { label: string; note: string; baseY: 0 | 2 } {
  // Keep the geometry of archived challenge links. From the next complete
  // week, use Monday boundaries like the progress calendar. Epoch day zero
  // was a Thursday, three days after the preceding Monday.
  const mondayOffset = dateKey >= '2026-12-14' ? 3 * 86_400_000 : 0;
  const week = Math.floor((Date.parse(`${dateKey}T00:00:00Z`) + mondayOffset) / 604_800_000);
  return week % 2 === 0
    ? { label: '相位回响', note: '本周练习两组光的顺序', baseY: 0 }
    : { label: '高低之间', note: '本周把道路抬到另一层', baseY: 2 };
}

/** The level everybody gets on one date. */
export function dailyLevel(dateKey: string): LevelData {
  const tier = dailyTier(dateKey);
  const [, month, day] = dateKey.split('-');
  return generateLevel(dailySeed(dateKey), tier, dailyLevelId(dateKey), `${Number(month)}月${Number(day)}日`, weeklyTheme(dateKey).baseY);
}

/** Free practice: any seed, any tier; every fifth page uses the raised family. */
export function practiceLevel(seed: number, tier: Tier): LevelData {
  return generateLevel(seed, tier, practiceLevelId(seed, tier), `练习 ${seed}`, seed % 5 === 0 ? 2 : 0);
}

/** Build the level an id names, or undefined when the id is not a generated one. */
export function resolveGeneratedLevel(id: string): LevelData | undefined {
  const spec = parseGeneratedLevelId(id);
  if (!spec) return undefined;
  return spec.kind === 'daily' ? dailyLevel(spec.dateKey) : practiceLevel(spec.seed, spec.tier);
}



/** ASCII dump for eyeballing a candidate in a terminal or a test failure. */
export function describeLevel(level: LevelData): string {
  const [sx, , sz] = level.size;
  const rows: string[] = [];
  const fixed = new Set(level.fixed.map((c) => key3(...c)));
  const prot = new Set(level.protectedCells.map((c) => key3(...c)));
  const starts = new Set(level.residents.map((r) => key3(...r.start)));
  const goals = new Set(level.residents.map((r) => key3(...r.goal)));
  const checkpoints = new Set(level.residents.flatMap((r) => r.checkpoints).map((c) => key3(...c)));
  for (let z = 0; z < sz; z += 1) {
    let row = '';
    for (let x = 0; x < sx; x += 1) {
      const k = key3(x, 0, z);
      row += starts.has(k) ? 'S' : goals.has(k) ? 'G' : checkpoints.has(k) ? 'c' : fixed.has(k) ? '#' : prot.has(k) ? 'x' : '.';
    }
    rows.push(row);
  }
  return rows.join('\n');
}
