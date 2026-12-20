/**
 * The campaign is pure data. No level-specific game logic anywhere.
 *
 * Authored pages introduce mechanics. Promoted seeds use the same solver
 * and generator as daily puzzles, with their own title and introduction.
 */
import { generateCampaignLevel, resolveGeneratedLevel, type Tier } from './generator';
import type { LevelData } from './types';

/** A generated level, framed as a campaign page. Deterministic: same seed, same page. */
function promote(
  seed: number, tier: Tier, id: string, title: string,
  theme: string, intro: string, endingLine: string,
): LevelData {
  return { ...generateCampaignLevel(seed, tier, id, title), theme, intro, endingLine };
}

/** The fourth chapter lifts the same verified pipeline onto real upper floors. */
function promoteRaised(
  seed: number, tier: Tier, id: string, title: string,
  theme: string, intro: string, endingLine: string,
): LevelData {
  return { ...generateCampaignLevel(seed, tier, id, title, 2), theme, intro, endingLine };
}

export const LEVELS: readonly LevelData[] = [
  {
    id: '01',
    title: '落笔',
    theme: '存在',
    size: [3, 1, 1],
    mechanics: ['intersection'],
    editable: { F: [[1, 0]], T: [], S: [] },
    fixedOn: { F: [], T: [[1, 0]], S: [[0, 0]] },
    fixed: [[0, 0, 0], [2, 0, 0]],
    protectedCells: [],
    residents: [
      { id: 'a', color: '#D8B17B', start: [0, 0, 0], goal: [2, 0, 0], checkpoints: [] },
    ],
    endingLine: '你落下一笔，世界便有了形状。',
    minWrites: 1,
  },
  {
    id: '02',
    title: '回响',
    theme: '关联',
    size: [3, 1, 3],
    mechanics: ['intersection', 'ghost'],
    editable: { F: [[1, 0]], T: [[1, 2]], S: [] },
    initialOn: { F: [], T: [[1, 2]], S: [] },
    fixedOn: { F: [], T: [[1, 0]], S: [[0, 0], [2, 0]] },
    fixed: [[0, 0, 0], [2, 0, 0]],
    protectedCells: [[1, 0, 2]],
    residents: [
      { id: 'a', color: '#D8B17B', start: [0, 0, 0], goal: [2, 0, 0], checkpoints: [] },
    ],
    endingLine: '每一次创造，都会在别处留下回响。',
    minWrites: 1,
  },
  {
    id: '03',
    title: '同行',
    theme: '两人',
    size: [5, 1, 5],
    mechanics: ['intersection', 'ghost', 'multi-resident'],
    // Both outer gaps share F. Lighting the empty middle lane hits protected space.
    intro: '两条路共用一张主视图。对照俯视图，看看哪两处缺口排在同一列。',
    editable: { F: [[2, 0]], T: [], S: [[0, 0], [2, 0]] },
    fixedOn: { F: [], T: [[2, 0], [2, 2], [2, 4]], S: [[4, 0]] },
    fixed: [
      [0, 0, 0], [1, 0, 0], [3, 0, 0], [4, 0, 0], // resident A
      [0, 0, 4], [1, 0, 4], [3, 0, 4], [4, 0, 4], // resident B
    ],
    protectedCells: [[2, 0, 2]],
    residents: [
      { id: 'a', color: '#D8B17B', start: [0, 0, 0], goal: [4, 0, 0], checkpoints: [] },
      { id: 'b', color: '#80CFD0', start: [0, 0, 4], goal: [4, 0, 4], checkpoints: [] },
    ],
    endingLine: '同一笔，落在两条路上。',
    minWrites: 1,
  },
  {
    id: '04',
    title: '未绘之物',
    theme: '矛盾',
    size: [5, 6, 5],
    mechanics: ['intersection', 'ghost', 'multi-resident'],
    // F builds both A's bridge and the far half of C's route. C needs F + S,
    // B needs T, and F + T + S would put a block into the protected core.
    intro: '小熊的路上有两处缺口。观察哪一格能同时帮到两位居民，再安排谁先过桥。',
    editable: { F: [[3, 2]], T: [[3, 3]], S: [[3, 2]] },
    fixedOn: {
      F: [[3, 4], [1, 2]],
      T: [[3, 0], [3, 2], [1, 3]],
      S: [[0, 2], [2, 2], [3, 4]],
    },
    fixed: [
      [0, 2, 0], [1, 2, 0], [2, 2, 0], [4, 2, 0],
      [3, 4, 2], [3, 4, 4],
      [1, 2, 4], [1, 2, 2], [2, 2, 2], [4, 2, 2],
    ],
    protectedCells: [[3, 2, 3]],
    residents: [
      { id: 'a', color: '#D8B17B', start: [0, 2, 0], goal: [4, 2, 0], checkpoints: [] },
      { id: 'b', color: '#80CFD0', start: [3, 4, 2], goal: [3, 4, 4], checkpoints: [] },
      { id: 'c', color: '#C4BDD8', start: [1, 2, 4], goal: [4, 2, 2], checkpoints: [] },
    ],
    endingLine: '有些事物，从未被绘制，却真实存在。',
    minWrites: 2,
  },
  {
    id: '05',
    title: '第四维',
    theme: '时间',
    size: [7, 2, 7],
    mechanics: ['intersection', 'ghost', 'checkpoint', 'time-rewrite'],
    editable: { F: [[3, 0]], S: [[3, 0]], T: [] },
    fixedOn: {
      F: [[5, 0]],
      T: [[3, 1], [3, 5], [3, 3], [5, 3]],
      S: [[1, 0], [5, 0]],
    },
    fixed: [
      [2, 0, 1], [4, 0, 1], [5, 0, 1], [5, 0, 2],
      [5, 0, 4], [5, 0, 5], [4, 0, 5], [2, 0, 5],
    ],
    protectedCells: [[3, 0, 3]], // ghost block D
    residents: [
      {
        id: 'a', color: '#D8B17B', start: [2, 0, 1], goal: [2, 0, 5],
        checkpoints: [[5, 0, 2], [4, 0, 5]],
      },
    ],
    endingLine: '原来，时间才是第四张图纸。',
    minWrites: 3,
  },
  {
    id: '06',
    title: '起拍',
    theme: '相位',
    size: [5, 2, 4],
    mechanics: ['intersection', 'ghost', 'checkpoint', 'phase'],
    intro: '每座桥都要配对主视图和侧视图。先看检查点在哪一边，两座桥不能同时出现。',
    editable: { F: [[3, 0], [4, 0]], T: [], S: [[0, 0], [1, 0]] },
    fixedOn: { F: [], T: [[3, 0], [4, 1], [3, 1]], S: [] },
    fixed: [
      [0, 0, 0], [1, 0, 0], [2, 0, 0], [4, 0, 0],
      [4, 0, 2], [4, 0, 3], [3, 0, 3], [2, 0, 3], [1, 0, 3],
    ],
    protectedCells: [[3, 0, 1]],
    residents: [
      { id: 'a', color: '#D8B17B', start: [0, 0, 0], goal: [1, 0, 3], checkpoints: [[4, 0, 0]] },
    ],
    endingLine: '桥只亮一瞬，走过去的人记得它的形状。',
    minWrites: 2,
  },
  promote(
    23, 'medium', '07', '回程', '相序',
    '这一页的路要走三段，每一段都要换一组光。走过的桥可以再亮一次，但两组永远不能同时亮着。',
    '走远一点，才看得清来时的路。',
  ),
  {
    id: '08',
    title: '回环',
    theme: '相序',
    size: [7, 2, 7],
    mechanics: ['intersection', 'ghost', 'multi-resident', 'checkpoint', 'time-rewrite', 'phase'],
    // The phases are no longer new here: what is new is that two people must
    // take turns through them. Name that, and leave the schedule to the player.
    intro: '这一页住着两个人，他们要走的桥分属不同的相位。同一组可以一起亮，混开就会撞出幽灵方块——先排好谁先走。',
    editable: {
      F: [[3, 0], [4, 0], [1, 0], [5, 0]],
      T: [],
      S: [[1, 0], [5, 0], [3, 0], [4, 0]],
    },
    fixedOn: {
      F: [],
      // Diagonal = the four bridges; off-diagonal = the ghost cells that
      // forbid mixing incompatible phases.
      T: [[3, 1], [4, 5], [1, 3], [5, 4], [3, 3], [3, 4], [4, 3], [4, 4]],
      S: [],
    },
    fixed: [
      [1, 0, 1], [1, 0, 2], [1, 0, 4], [1, 0, 5],
      [5, 0, 1], [5, 0, 2], [5, 0, 3], [5, 0, 5],
      [2, 0, 1], [4, 0, 1], [2, 0, 5], [3, 0, 5],
    ],
    protectedCells: [[3, 0, 3], [3, 0, 4], [4, 0, 3], [4, 0, 4]],
    residents: [
      {
        id: 'a', color: '#D8B17B', start: [2, 0, 1], goal: [1, 0, 1],
        checkpoints: [[5, 0, 1], [5, 0, 5], [3, 0, 5]],
      },
      {
        id: 'b', color: '#80CFD0', start: [5, 0, 2], goal: [1, 0, 2],
        checkpoints: [[5, 0, 5], [3, 0, 5]],
      },
    ],
    endingLine: '世界不是一次画成的，它在一次次擦写里显形。',
    minWrites: 4,
  },
  {
    id: '09',
    title: '织光',
    theme: '回返',
    size: [7, 2, 7],
    mechanics: ['intersection', 'ghost', 'multi-resident', 'checkpoint', 'time-rewrite', 'phase', 'return'],
    editable: {
      F: [[4, 0], [6, 0], [5, 0], [2, 0]],
      T: [],
      S: [[2, 0], [5, 0], [6, 0], [4, 0]],
    },
    fixedOn: {
      F: [],
      T: [[4, 2], [6, 5], [5, 6], [2, 4], [4, 5], [4, 4], [5, 5], [5, 4]],
      S: [],
    },
    fixed: [
      [2, 0, 2], [3, 0, 2], [5, 0, 2], [6, 0, 2],
      [6, 0, 3], [6, 0, 4], [6, 0, 6],
      [2, 0, 6], [3, 0, 6], [4, 0, 6],
      [2, 0, 3], [2, 0, 5],
    ],
    protectedCells: [[4, 0, 5], [4, 0, 4], [5, 0, 5], [5, 0, 4]],
    residents: [
      {
        id: 'a', color: '#D8B17B', start: [3, 0, 2], goal: [5, 0, 2],
        checkpoints: [[6, 0, 2], [6, 0, 6], [3, 0, 6], [2, 0, 3]],
      },
      {
        id: 'b', color: '#80CFD0', start: [6, 0, 3], goal: [3, 0, 2],
        checkpoints: [[6, 0, 6], [3, 0, 6], [2, 0, 3]],
      },
    ],
    endingLine: '笔迹绕回原点，路上的人却已不同。',
    minWrites: 5,
  },
  /**
   * 10-15 come from the generator, chosen by measurement rather than by feel
   * (`scripts/difficulty-report.mjs`): every candidate had to keep the two
   * residents' starts and goals apart so nobody stands inside anybody, carry no
   * opening move that strands the level for good, and answer the hint button in
   * exactly its own `minWrites`. On top of that the six were picked for a ramp
   * the simulated players can actually see:
   *
   *   10-12  a player who looks one step ahead still solves them (page 12 is
   *          where that starts to fray);
   *   13-15  the locally best rewrite is NOT the answer, and the runway before
   *          that becomes obvious shrinks: 3 writes, then 3, then 1 (measured
   *          with the bots in `bot.ts`, which obey the same rules as the game).
   *
   * The campaign used to contain no page of the second kind at all — every one
   * of the first nine could be finished by "make the next step look better".
   * That is the right shape for teaching and the wrong shape for an ending.
   */
  promote(
    12, 'hard', '10', '叠桥', '相序',
    '两位居民，一位要停三站，一位要停两站。桥仍然分属两组相位，只是这一次要排的顺序更长。',
    '桥叠起来，才够两个人走完各自的路。',
  ),
  promote(
    48, 'hard', '11', '双程', '两人',
    '一位居民要绕回原地，另一位要穿过整张图纸。两人各走三站，同一组光要先后照亮两段路。',
    '有人回家，有人远行；同一座桥，两种走法。',
  ),
  promote(
    34, 'hard', '12', '折返', '回返',
    '还是两位居民、还是三站。从这一页起，「下一步看起来更好」开始不够用了——有时要先亮一条眼下走不通的路。',
    '走不通的路，也是路。',
  ),
  promote(
    6, 'hard', '13', '留白', '伏笔',
    '走过的桥可以再亮一次。前面几步会走得很顺，难的是最后一段：它需要你提前为下一步留好位置。',
    '没有落笔的地方，才是这一页的关键。',
  ),
  promote(
    89, 'hard', '14', '借道', '布局',
    '两位居民要交换终点。这一页的难处不在走不通，而在走得太顺——顺到忘了给对面的人留门。',
    '让路，也是解题的一部分。',
  ),
  promote(
    82, 'hard', '15', '落款', '第三章 · 终章',
    '第三章的最后一页。第一步就没有「看起来更好」的落笔之处：要先算好后面三步，再动笔。',
    '画到这里，笔已经知道该往哪里落了。',
  ),
  /**
   * Chapter IV introduces a genuinely new spatial axis: upper floors. The
   * first two pages are authored teaching pages; the rest reuse the verified
   * generator at y=2 so every route, ghost and par is solver-checked.
   */
  {
    id: '16',
    title: '抬升',
    theme: '高度',
    size: [4, 4, 1],
    mechanics: ['intersection', 'height'],
    intro: '从侧面看看，居民脚下和头顶相差一格。桥面要接平，头顶也得留空。',
    editable: { F: [[1, 2], [2, 2], [1, 3]], T: [], S: [] },
    fixedOn: { F: [], T: [[1, 0], [2, 0]], S: [[0, 2], [0, 3]] },
    fixed: [[0, 2, 0], [3, 2, 0]],
    protectedCells: [],
    residents: [
      { id: 'a', color: '#D8B17B', start: [0, 2, 0], goal: [3, 2, 0], checkpoints: [] },
    ],
    endingLine: '留白的地方，刚好让人走过。',
    minWrites: 1,
  },
  {
    id: '17',
    title: '两层',
    theme: '错层',
    size: [5, 6, 5],
    mechanics: ['intersection', 'multi-resident', 'height'],
    intro: '两座桥在俯视图上交叉。转动视角，看清每位居民脚下的高度。',
    editable: { F: [[2, 1], [2, 2]], T: [[2, 2]], S: [[2, 3]] },
    fixedOn: { F: [[2, 3]], T: [], S: [[2, 1], [2, 2]] },
    fixed: [
      [0, 1, 2], [1, 1, 2], [3, 1, 2], [4, 1, 2],
      [2, 3, 0], [2, 3, 1], [2, 3, 3], [2, 3, 4],
    ],
    protectedCells: [],
    residents: [
      { id: 'a', color: '#D8B17B', start: [0, 1, 2], goal: [4, 1, 2], checkpoints: [] },
      { id: 'b', color: '#80CFD0', start: [2, 3, 0], goal: [2, 3, 4], checkpoints: [] },
    ],
    endingLine: '同一个交点，藏着两条路。',
    minWrites: 1,
  },
  {
    id: '18',
    title: '折高',
    theme: '高度 · 相位',
    size: [5, 4, 5],
    mechanics: ['intersection', 'ghost', 'height', 'checkpoint', 'phase'],
    intro: '转角处有座检查点。桥接上了却过不去时，别忘了抬头看。',
    editable: { F: [[3, 2], [1, 2], [3, 3]], T: [], S: [[1, 2], [3, 2]] },
    initialOn: { F: [[3, 3]], T: [], S: [] },
    fixedOn: { F: [], T: [[1, 1], [3, 3], [1, 3], [3, 1]], S: [[1, 3]] },
    fixed: [[4, 2, 1], [2, 2, 1], [2, 2, 2], [2, 2, 3], [0, 2, 3]],
    protectedCells: [[3, 2, 3], [1, 2, 1]],
    residents: [
      { id: 'a', color: '#D8B17B', start: [4, 2, 1], goal: [0, 2, 3], checkpoints: [[2, 2, 2]] },
    ],
    endingLine: '拐过弯去，旧桥已经让出了路。',
    minWrites: 2,
  },
  {
    id: '19',
    title: '对望',
    theme: '高度 · 交替',
    size: [5, 4, 5],
    mechanics: ['intersection', 'height', 'multi-resident', 'checkpoint', 'time-rewrite'],
    intro: '两位居民相向而行。上层的桥，正好在下层居民的头顶。怎样让他们一起走到检查点？',
    editable: { F: [[1, 1], [3, 1], [1, 2], [3, 2]], T: [], S: [] },
    fixedOn: { F: [], T: [[1, 2], [3, 2]], S: [[2, 1], [2, 2]] },
    fixed: [
      [4, 1, 2], [2, 1, 2], [0, 1, 2],
      [1, 2, 4], [1, 2, 3], [1, 2, 1], [2, 2, 1], [3, 2, 1], [3, 2, 3], [3, 2, 4],
    ],
    protectedCells: [],
    residents: [
      { id: 'a', color: '#D8B17B', start: [4, 1, 2], goal: [0, 1, 2], checkpoints: [[2, 1, 2]] },
      { id: 'b', color: '#80CFD0', start: [1, 2, 4], goal: [3, 2, 4], checkpoints: [[2, 2, 1]] },
    ],
    endingLine: '你脚下的路，也可以是我头顶的天空。',
    minWrites: 2,
  },
  promoteRaised(
    2, 'medium', '20', '悬桥', '高度 · 相序',
    '三座悬桥分布在第二层。每一段都需要换一组光，先亮哪一座会决定后面是否走得通。',
    '悬在半空的路，也要一步一步落笔。',
  ),
  promoteRaised(
    6, 'medium', '21', '天河', '高度 · 连锁',
    '这是一座由岛链托起的天河。道路不再围成环，顺序藏在了来路与去路之间。',
    '路断了，不代表没有路。',
  ),
  promoteRaised(
    2, 'hard', '22', '云阶', '高度 · 两人',
    '两位居民在云层上各自前进。把他们的检查点排成一张时间表，再决定光落在哪里。',
    '不同的脚步，可以共用同一束光。',
  ),
  promoteRaised(
    4, 'hard', '23', '叠影', '高度 · 布局',
    '上方没有地面可以偷懒，每一个支撑都必须由三张图纸共同允许。先找支撑，再找路线。',
    '越是悬空，越需要确定的形状。',
  ),
  promoteRaised(
    6, 'hard', '24', '凌霄', '高度 · 伏笔',
    '走过的桥还要再亮一次。提前留下的那一笔，会在最后一段替你托住世界。',
    '真正的留白，是提前写好的伏笔。',
  ),
  promoteRaised(
    27, 'hard', '25', '未绘之巅', '第四章 · 终章',
    '最后一页来到最高处。两组相位、两位居民、六次改写；先算清顺序，再落下第一笔。',
    '世界之上，仍有未曾落笔的地方。',
  ),
];

/**
 * Levels that are not part of the campaign (the daily puzzle, practice seeds)
 * are generated on demand from their id and cached here, so every consumer —
 * the engine `level` message, the save file, the playthrough — resolves ids
 * through one function. Generation is deterministic, so the browser realm and
 * the engine realm rebuild the same level without shipping it over the port.
 * The campaign list above stays the single source for tabs and order.
 */
const GENERATED = new Map<string, LevelData>();
const REGISTERED = new Map<string, LevelData>();
const GENERATED_LIMIT = 32;

export function getLevel(id: string): LevelData | undefined {
  const campaign = LEVELS.find((l) => l.id === id);
  if (campaign) return campaign;
  const cached = REGISTERED.get(id) ?? GENERATED.get(id);
  if (cached) return cached;
  const generated = resolveGeneratedLevel(id);
  if (!generated) return undefined;
  // Seeds are reproducible. Bound long practice sessions, including the
  // solver tables weakly associated with those levels.
  if (GENERATED.size >= GENERATED_LIMIT) GENERATED.delete(GENERATED.keys().next().value!);
  GENERATED.set(id, generated);
  return generated;
}

export function registerGeneratedLevel(level: LevelData): LevelData {
  REGISTERED.set(level.id, level);
  return level;
}

export function isCampaignLevel(id: string): boolean {
  return LEVELS.some((l) => l.id === id);
}

/** Test/debug helper: forget every generated level. */
export function clearGeneratedLevels(): void {
  GENERATED.clear();
  REGISTERED.clear();
}


