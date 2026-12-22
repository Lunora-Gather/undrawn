/**
 * Browser-realm save layer. Deliberately engine-independent and injectable:
 * the UI realm owns persistence, while core/ stays pure and level-agnostic.
 * Every read is defensive because localStorage can be disabled (private mode),
 * full, or contain data written by an older build.
 *
 * Version 2 adds the long-term hooks: a daily streak with its own log, and a
 * practice tally. Version 3 follows the campaign's renumbering, version 4 the
 * flawless record (par AND no hint). Older saves are migrated in place rather
 * than discarded, because a returning player must not lose their progress.
 */
import {
  dateKeyFromLevelId, isCampaignLevelId, isDailyLevelId, isDateKey as validDateKey, isPracticeLevelId,
  parseGeneratedLevelId, practiceTrioIds, shiftDateKey, weekDateKeys,
} from '../core/level-id';

import { parseCheckpoint, sameCheckpoint, type Checkpoint } from '../core/checkpoint';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Unchanged on purpose: a version bump must not orphan an existing save. */
export const SAVE_KEY = 'undrawn.save.v1';
export const SAVE_VERSION = 4;

/**
 * The campaign grew from six pages to nine and the old chapters moved. A save
 * written before that must follow its pages, so v1/v2 ids are remapped on read
 * instead of being dropped: losing a player's progress to a level renumber is
 * the one bug a save migration must never have.
 */
const LEGACY_LEVEL_IDS: Readonly<Record<string, string>> = {
  '03': '04', '04': '05', '05': '08', '06': '09',
};
const remapId = (id: string): string => LEGACY_LEVEL_IDS[id] ?? id;

export interface DailyProgress {
  /** YYYY-MM-DD of the last cleared daily; '' when the player never cleared one. */
  lastDate: string;
  /** Consecutive days cleared, counted up to `lastDate`. */
  streak: number;
  bestStreak: number;
  /** dateKey -> writes, for the most recent days only. */
  log: Record<string, number>;
  /** Monday keys of the weeks covered 7/7 (a mended day counts as covered). */
  fullWeeks: string[];
  /** Days bridged with a mend card, oldest first. */
  mended: string[];
}

export interface PracticeProgress {
  /** Distinct practice levels solved (a replay of the same seed does not count twice). */
  solved: number;
  /** How many of those were solved in the optimal number of rewrites. */
  optimal: number;
  /** Bounded display history, oldest first. Exact dedupe lives in `seen`. */
  recent: string[];
  /** Base64 bitset of every practice page ever solved (9999 seeds × 3 tiers). */
  seen?: string;
  /** The pages that `optimal` counts, oldest first and bounded like `recent`. */
  par: string[];
  /** Base64 bitset of every practice page ever solved at par. */
  parSeen?: string;
  /** The day `trioDone` belongs to; '' before the first trio page. */
  trioDate: string;
  /** Today's three fixed pages -> the best write count on each. */
  trioDone: Record<string, number>;
}

/** Practice pages a day asks for: the three fixed pages of the day, one per
 *  tier. Small enough to finish in ten minutes, big enough to be a habit. */
export const PRACTICE_DAILY_GOAL = 3;

export interface SaveData {
  version: typeof SAVE_VERSION;
  /** Last level the player was on; "01" for a fresh save. */
  levelId: string;
  resume?: Checkpoint;
  /** Other unfinished pages, oldest first. Active progress lives in resume. */
  shelved?: Checkpoint[];
  /** Best (lowest) write count per cleared CAMPAIGN level id. */
  best: Record<string, number>;
  /** Campaign level ids cleared at least once. */
  cleared: string[];
  /**
   * Campaign level ids cleared at par with NO hint at all. This is the mastery
   * record: `best` says how few rewrites a page took, this says the player
   * found that solution themselves, and it is what makes a cleared page worth
   * coming back to.
   */
  flawless: string[];
  muted: boolean;
  /** Readability preference; old saves read as the compact default. */
  largeText: boolean;
  /**
   * Colour-vision assistance: a safe palette plus silhouettes for what colour
   * used to be the only cue for. Additive on v4 — a save written before it
   * simply reads as off, so no migration and no version bump.
   */
  cvd: boolean;
  /**
   * The opening guide has been finished or dismissed. Additive on v4 like
   * `cvd`: a save written before it reads as "not seen yet", which is exactly
   * what an older save means.
   */
  coach: boolean;
  /** True once the player has left the opening menu at least once. */
  started: boolean;
  daily: DailyProgress;
  practice: PracticeProgress;
  /**
   * When this record was last written (epoch ms). Additive on v4 like `cvd`
   * and `coach`: a save written before it reads as "unknown", which only ever
   * matters when two devices disagree about a SETTING — progress is merged as a
   * union and never needs a clock.
   */
  at?: number;
}

const PRACTICE_RECENT_LIMIT = 50;
const PRACTICE_BIT_COUNT = 9999 * 3;
const PRACTICE_BYTE_COUNT = Math.ceil(PRACTICE_BIT_COUNT / 8);
const PRACTICE_BITS_LENGTH = Math.ceil(PRACTICE_BYTE_COUNT / 3) * 4;
const DAILY_LOG_LIMIT = 120;
const FULL_WEEKS_LIMIT = 52;
const MENDED_LIMIT = 120;

function practiceBit(levelId: string): number {
  const spec = parseGeneratedLevelId(levelId);
  if (!spec || spec.kind !== 'practice') return -1;
  const tier = spec.tier === 'easy' ? 0 : spec.tier === 'medium' ? 1 : 2;
  return (spec.seed - 1) * 3 + tier;
}

function decodePracticeBits(value: unknown): Uint8Array {
  const bytes = new Uint8Array(PRACTICE_BYTE_COUNT);
  if (typeof value !== 'string' || value.length > PRACTICE_BITS_LENGTH || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return bytes;
  try {
    const raw = atob(value);
    for (let i = 0; i < Math.min(raw.length, bytes.length); i += 1) bytes[i] = raw.charCodeAt(i);
  } catch { /* malformed bitset is an empty history, never a broken save */ }
  return bytes;
}

function encodePracticeBits(bytes: Uint8Array): string {
  let raw = '';
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw);
}

function bitHas(bytes: Uint8Array, bit: number): boolean {
  return bit >= 0 && (bytes[bit >>> 3]! & (1 << (bit & 7))) !== 0;
}

function bitSet(bytes: Uint8Array, bit: number): void {
  if (bit < 0 || bit >= PRACTICE_BIT_COUNT) return;
  bytes[bit >>> 3]! |= 1 << (bit & 7);
}

function bitCount(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) {
    let value = byte;
    while (value) { value &= value - 1; count += 1; }
  }
  return count;
}

function unionPracticeBits(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(PRACTICE_BYTE_COUNT);
  for (let i = 0; i < out.length; i += 1) out[i] = first[i]! | second[i]!;
  return out;
}

export function emptySave(): SaveData {
  return {
    version: SAVE_VERSION,
    levelId: '01',
    best: {},
    cleared: [],
    flawless: [],
    muted: false,
    largeText: false,
    cvd: false,
    coach: false,
    started: false,
    daily: { lastDate: '', streak: 0, bestStreak: 0, log: {}, fullWeeks: [], mended: [] },
    practice: { solved: 0, optimal: 0, recent: [], par: [], trioDate: '', trioDone: {} },
  };
}

function isFinitePositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10000;
}

function isDateKey(v: unknown): v is string {
  return typeof v === 'string' && validDateKey(v);
}

function isLevelId(v: unknown): v is string {
  return typeof v === 'string' && (isCampaignLevelId(v) || isDailyLevelId(v) || isPracticeLevelId(v));
}

function dayNumber(dateKey: string): number {
  return Math.round(Date.parse(`${dateKey}T00:00:00Z`) / 86_400_000);
}

/** A plausible write time: a finite epoch ms that is not in the far future. */
function isStamp(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 4_102_444_800_000;
}

/** True when `dateKey` is exactly one day after `previous`. */
function isNextDay(previous: string, dateKey: string): boolean {
  if (!isDateKey(previous) || !isDateKey(dateKey)) return false;
  return dayNumber(dateKey) - dayNumber(previous) === 1;
}

function readDaily(raw: unknown): DailyProgress {
  const fallback = emptySave().daily;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
  const d = raw as Record<string, unknown>;
  const log: Record<string, number> = {};
  if (d.log && typeof d.log === 'object' && !Array.isArray(d.log)) {
    for (const [key, writes] of Object.entries(d.log as Record<string, unknown>)) {
      if (isDateKey(key) && isFinitePositiveInt(writes)) log[key] = writes;
    }
  }
  const days = Object.keys(log).sort();
  for (const day of days.slice(0, -DAILY_LOG_LIMIT)) delete log[day];
  const lastDate = isDateKey(d.lastDate) ? d.lastDate : '';
  const streak = isFinitePositiveInt(d.streak) && d.streak <= 10000 ? d.streak : 0;
  const bestStreak = isFinitePositiveInt(d.bestStreak) && d.bestStreak <= 10000 ? d.bestStreak : 0;
  // A "full week" is only meaningful as a Monday key: anything else is dropped
  // rather than trusted, because a forged entry would show up as a medal.
  const fullWeeks = Array.isArray(d.fullWeeks)
    ? [...new Set(d.fullWeeks.filter((v): v is string => isDateKey(v) && weekDateKeys(v)[0] === v))]
      .slice(-FULL_WEEKS_LIMIT)
    : [];
  const mended = Array.isArray(d.mended)
    ? [...new Set(d.mended.filter((v): v is string => isDateKey(v)))].slice(-MENDED_LIMIT)
    : [];
  return { lastDate, streak, bestStreak, log, fullWeeks, mended };
}

function readPractice(raw: unknown): PracticeProgress {
  const fallback = emptySave().practice;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
  const p = raw as Record<string, unknown>;
  const recent = Array.isArray(p.recent)
    ? [...new Set(p.recent.filter((v): v is string => typeof v === 'string' && isPracticeLevelId(v)))].slice(-PRACTICE_RECENT_LIMIT)
    : [];
  const par = Array.isArray(p.par)
    ? [...new Set(p.par.filter((v): v is string => typeof v === 'string' && isPracticeLevelId(v)))].slice(-PRACTICE_RECENT_LIMIT)
    : [];
  const seen = decodePracticeBits(p.seen);
  const parSeen = decodePracticeBits(p.parSeen);
  for (const id of recent) bitSet(seen, practiceBit(id));
  for (const id of par) bitSet(parSeen, practiceBit(id));
  const hasSeen = typeof p.seen === 'string' || recent.length > 0;
  const hasParSeen = typeof p.parSeen === 'string' || par.length > 0;
  // Progress belongs to a day and to that day's three pages. A date that is not
  // a real day, or a page that is not one of that day's three, is dropped: an
  // older save simply starts today at zero instead of inheriting a stale mark.
  const trioDate = isDateKey(p.trioDate) ? p.trioDate : '';
  const trioDone: Record<string, number> = {};
  if (trioDate && p.trioDone && typeof p.trioDone === 'object' && !Array.isArray(p.trioDone)) {
    const ids = practiceTrioIds(trioDate);
    for (const [id, writes] of Object.entries(p.trioDone as Record<string, unknown>)) {
      if (ids.includes(id) && isFinitePositiveInt(writes)) trioDone[id] = writes;
    }
  }
  return {
    solved: Math.max(isFinitePositiveInt(p.solved) ? p.solved : 0, bitCount(seen)),
    optimal: Math.max(isFinitePositiveInt(p.optimal) ? p.optimal : 0, bitCount(parSeen)),
    recent,
    ...(hasSeen ? { seen: encodePracticeBits(seen) } : {}),
    par,
    ...(hasParSeen ? { parSeen: encodePracticeBits(parSeen) } : {}),
    trioDate,
    trioDone,
  };
}

// A long daily streak should never evict a campaign draft. Keep one
// checkpoint per authored page and the 16 most recent generated puzzles.
function shelf(entries: readonly Checkpoint[], active: string): { shelved?: Checkpoint[] } {
  const unique = new Map<string, Checkpoint>();
  for (const entry of entries) {
    if (entry.id === active) continue;
    unique.delete(entry.id);
    unique.set(entry.id, entry);
  }
  const all = [...unique.values()];
  const shelved = [
    ...all.filter(entry => isCampaignLevelId(entry.id)),
    ...all.filter(entry => !isCampaignLevelId(entry.id)).slice(-16),
  ];
  return shelved.length ? { shelved } : {};
}

function readShelf(raw: unknown, active: string): { shelved?: Checkpoint[] } {
  if (!Array.isArray(raw)) return {};
  const entries: Checkpoint[] = [];
  for (const item of raw.slice(-116)) {
    if (!isLevelId(item?.id)) continue;
    const parsed = parseCheckpoint(item, item.id);
    if (parsed) entries.push(parsed);
  }
  return shelf(entries, active);
}

export function attemptFor(save: SaveData, id: string): Checkpoint | undefined {
  return id === save.levelId ? save.resume : save.shelved?.find(entry => entry.id === id);
}

/** Cold-start Continue chooses the next unsolved chapter page after a clear.
 * A replay in progress, a generated puzzle and a completed book stay put. */
export function continueLevel(save: SaveData, ids: readonly string[]): string {
  const id = save.levelId;
  const index = ids.indexOf(id);
  if (index < 0 || save.resume || !save.cleared.includes(id)) return id;
  const pending = (candidate: string) => !save.cleared.includes(candidate);
  return ids.slice(index + 1).find(pending) ?? ids.find(pending) ?? id;
}

export function changePage(save: SaveData, levelId: string): SaveData {
  if (save.levelId === levelId) return save;
  const { shelved = [], resume, ...rest } = save;
  return {
    ...rest, levelId, resume: attemptFor(save, levelId),
    ...shelf(resume ? [...shelved, resume] : shelved, levelId),
  };
}

/** Starting the campaign again should leave other modes alone. */
export function outsideCampaign(save: SaveData): Pick<SaveData, 'shelved'> {
  const pending = [...(save.shelved ?? []), ...(save.resume ? [save.resume] : [])];
  return shelf(pending.filter(entry => !isCampaignLevelId(entry.id)), '');
}

/** Only consume complete writes. A malformed or unavailable record must
 * never be mistaken for another tab deliberately clearing its progress. */
function parseStored(raw: string | null): SaveData | undefined {
  if (raw === null) return emptySave();
  try { return decodeSave(JSON.parse(raw)); } catch { return; }
}

export function readSave(storage: StorageLike | undefined): SaveData {
  return observeSave(storage).initial;
}

/** Track what this tab has actually seen. Background tabs may wake with a
 * queue of obsolete storage events, so always consult the current value. */
export function observeSave(storage: StorageLike | undefined) {
  let seen: string | null | undefined;
  function readChange(): SaveData | undefined {
    if (!storage) return;
    try {
      const raw = storage.getItem(SAVE_KEY);
      if (raw === seen) return;
      seen = raw;
      return parseStored(raw);
    } catch { return; }
  }
  function write(data: SaveData): boolean {
    const raw = storeRecord(storage, data);
    if (raw === undefined) return false;
    seen = raw;
    return true;
  }
  return { initial: readChange() ?? emptySave(), readChange, write };
}

/** Keep the open board while taking scores, settings and other drafts from
 * disk. If this very board changed, an old engine snapshot must not win. */
export function reconcileBoard(local: SaveData, incoming: SaveData): SaveData | undefined {
  if (!incoming.started) return;
  const here = changePage(incoming, local.levelId);
  if (!sameCheckpoint(here.resume, local.resume)) return;
  if (isCampaignLevelId(local.levelId)
    && (here.cleared.includes(local.levelId) !== local.cleared.includes(local.levelId)
      || local.cleared.some(id => !here.cleared.includes(id)))) return;
  return here;
}

/** Validate and migrate both locally stored data and user-selected backups. */
export function decodeSave(data: unknown): SaveData | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const d = data as Record<string, unknown>;
  if (d.version !== 1 && d.version !== 2 && d.version !== 3 && d.version !== SAVE_VERSION) return undefined;
  // Only v1/v2 predate the nine-page campaign; v3 already speaks its ids, so
  // remapping it would move a player onto the wrong page.
  const legacy = d.version === 1 || d.version === 2;
  const best: Record<string, number> = {};
  if (d.best && typeof d.best === 'object' && !Array.isArray(d.best)) {
    for (const [id, n] of Object.entries(d.best as Record<string, unknown>)) {
      const key = legacy ? remapId(id) : id;
      if (isCampaignLevelId(key) && isFinitePositiveInt(n)) best[key] = n;
    }
  }
  const cleared = Array.isArray(d.cleared)
    ? [...new Set(d.cleared
      .filter((v): v is string => typeof v === 'string' && isCampaignLevelId(v))
      .map((v) => (legacy ? remapId(v) : v)))]
    : [];
  const flawless = Array.isArray(d.flawless)
    ? [...new Set(d.flawless
      .filter((v): v is string => typeof v === 'string' && isCampaignLevelId(v))
      .map((v) => (legacy ? remapId(v) : v)))]
    : [];
  const levelId = isLevelId(d.levelId) ? d.levelId : emptySave().levelId;
  return {
    version: SAVE_VERSION,
    ...(!legacy && d.started === true ? readShelf(d.shelved, levelId) : {}),
    resume: !legacy && d.started === true ? parseCheckpoint(d.resume, levelId) : undefined,
    levelId: legacy && isCampaignLevelId(levelId) ? remapId(levelId) : levelId,
    best,
    cleared,
    flawless,
    muted: d.muted === true,
    largeText: d.largeText === true,
    cvd: d.cvd === true,
    coach: d.coach === true,
    started: d.started === true,
    daily: readDaily(d.daily),
    practice: readPractice(d.practice),
    // An absent or absurd stamp is simply dropped: "unknown" is a real answer,
    // and a forged far-future one must not win every settings tie forever.
    ...(isStamp(d.at) ? { at: d.at } : {}),
  };
}

function storeRecord(storage: StorageLike | undefined, data: SaveData): string | undefined {
  if (!storage) return;
  try {
    const raw = JSON.stringify(data);
    storage.setItem(SAVE_KEY, raw);
    return raw;
  } catch { return; }
}

/** Returns false when the browser refuses to persist (private mode / quota). */
export function writeSave(storage: StorageLike | undefined, data: SaveData): boolean {
  return storeRecord(storage, data) !== undefined;
}

export function clearSave(storage: StorageLike | undefined): void {
  try { storage?.removeItem(SAVE_KEY); } catch { /* storage disabled */ }
}

/**
 * The week's mend is free until it is spent on a day inside the same week. One
 * card per week, never banked: a simple rule a player can hold in their head,
 * and enough to stop a single slip from ending a run.
 */
export function mendAvailable(save: SaveData, dateKey: string): boolean {
  const week = weekDateKeys(dateKey);
  // A card is spent by the clear that FOLLOWS the gap, so both the bridged day
  // and the day that bridged it count against the week — otherwise a Sunday
  // bridge would leave Monday's fresh card free to be spent again.
  return week.length === 7 && !save.daily.mended.some((day) => (
    week.includes(day) || week.includes(shiftDateKey(day, 1))
  ));
}

/** True when the clear of `dateKey` is the one that spent a mend card. */
export function mendedToday(save: SaveData, dateKey: string): boolean {
  return save.daily.mended.includes(shiftDateKey(dateKey, -1));
}

/** A day counts as covered when it was cleared, or bridged with a mend card. */
export function dailyCovered(save: SaveData, dateKey: string): boolean {
  return dailyCleared(save, dateKey) || save.daily.mended.includes(dateKey);
}

/** How much of `dateKey`'s week is covered, and how many days are still open. */
export function weekProgress(save: SaveData, dateKey: string): {
  keys: string[]; covered: number; total: number; missing: number; full: boolean; monday: string;
  goal: number; goalMet: boolean;
} {
  const keys = weekDateKeys(dateKey);
  const covered = keys.filter((day) => dailyCovered(save, day)).length;
  const goal = 5;
  return {
    keys,
    covered,
    total: keys.length,
    missing: keys.length - covered,
    full: keys.length === 7 && covered === keys.length,
    monday: keys[0] ?? '',
    goal,
    goalMet: covered >= goal,
  };
}

function coversDay(daily: DailyProgress, dateKey: string): boolean {
  return daily.lastDate === dateKey || daily.log[dateKey] !== undefined || daily.mended.includes(dateKey);
}

/** Record a clear of the daily puzzle, keeping the streak and the best day. */
export function recordDailyClear(save: SaveData, dateKey: string, writes: number): SaveData {
  if (!isDateKey(dateKey)) return save;
  const previous = save.daily.lastDate;
  let streak = save.daily.streak;
  let mended = save.daily.mended;
  let mendedDay = '';
  if (previous >= dateKey) {
    // Archive clears improve the log and can finish an old week. They never
    // move the active streak backwards or spend another mend.
  } else if (previous && isNextDay(previous, dateKey)) {
    streak += 1;
  } else if (previous && isNextDay(shiftDateKey(previous, 1), dateKey) && mendAvailable(save, dateKey)) {
    // Exactly one day was missed and this week's mend is still free: bridge it,
    // so one slip costs a card instead of the whole run.
    mendedDay = shiftDateKey(previous, 1);
    mended = [...mended, mendedDay].slice(-MENDED_LIMIT);
    streak += 2;
  } else {
    streak = 1;
  }
  const log = { ...save.daily.log };
  if (isFinitePositiveInt(writes) && (log[dateKey] === undefined || writes < log[dateKey])) {
    log[dateKey] = writes;
  }
  const keys = Object.keys(log).sort();
  while (keys.length > DAILY_LOG_LIMIT) {
    const oldest = keys.shift();
    if (oldest !== undefined) delete log[oldest];
  }
  const daily: DailyProgress = {
    lastDate: previous > dateKey ? previous : dateKey,
    streak,
    bestStreak: Math.max(save.daily.bestStreak, streak),
    log,
    fullWeeks: save.daily.fullWeeks,
    mended,
  };
  // A week is complete the moment its seventh day is covered — including the
  // week that only became complete because the mend just bridged its last gap.
  daily.fullWeeks = completedWeeks(daily, mendedDay ? [dateKey, mendedDay] : [dateKey]);
  return { ...save, daily };
}

function completedWeeks(daily: DailyProgress, days: Iterable<string>): string[] {
  const weeks = new Set(daily.fullWeeks);
  for (const key of days) {
    const week = weekDateKeys(key);
    if (week.length === 7 && week.every(day => coversDay(daily, day))) weeks.add(week[0]);
  }
  return [...weeks].sort().slice(-FULL_WEEKS_LIMIT);
}

/**
 * The streak the player should SEE today: it stays alive while yesterday was
 * cleared, so an unfinished today never looks like a broken streak.
 */
export function visibleStreak(save: SaveData, todayKey: string): number {
  const { lastDate, streak } = save.daily;
  if (!lastDate || streak === 0) return 0;
  if (lastDate === todayKey || isNextDay(lastDate, todayKey)) return streak;
  return 0;
}

export function dailyCleared(save: SaveData, dateKey: string): boolean {
  return save.daily.lastDate === dateKey || save.daily.log[dateKey] !== undefined;
}

/**
 * Record a clear of any level, keeping the BEST result. Campaign levels keep a
 * per-level best; the daily feeds the streak; practice feeds a tally. Returns a
 * new object (no mutation).
 */
export function recordClear(save: SaveData, levelId: string, writes: number): SaveData {
  if (isDailyLevelId(levelId)) {
    return recordDailyClear(save, dateKeyFromLevelId(levelId), writes);
  }
  if (isPracticeLevelId(levelId)) {
    const seen = decodePracticeBits(save.practice.seen);
    for (const id of save.practice.recent) bitSet(seen, practiceBit(id));
    const bit = practiceBit(levelId);
    if (bitHas(seen, bit)) return save;
    bitSet(seen, bit);
    return {
      ...save,
      practice: {
        ...save.practice,
        solved: save.practice.solved + 1,
        recent: [...save.practice.recent, levelId].slice(-PRACTICE_RECENT_LIMIT),
        seen: encodePracticeBits(seen),
      },
    };
  }
  const best = { ...save.best };
  if (isFinitePositiveInt(writes) && (best[levelId] === undefined || writes < best[levelId])) {
    best[levelId] = writes;
  }
  return {
    ...save,
    best,
    cleared: save.cleared.includes(levelId) ? save.cleared : [...save.cleared, levelId],
  };
}

/**
 * Same as `recordClear`, but the caller knows whether the run matched par and
 * whether the player used a hint. Neither is derivable here (the save layer
 * never loads a level), so the UI passes both in: `atPar` feeds the practice
 * tally, and par-without-hints is what earns a campaign page its flawless mark.
 * `todayKey` is the player's local day, which decides which three practice
 * pages the run belongs to; an empty key records no trio progress at all.
 */
export function recordClearWithPar(
  save: SaveData, levelId: string, writes: number, atPar: boolean, noHints = false, todayKey = '',
): SaveData {
  const next = recordClear(save, levelId, writes);
  if (isPracticeLevelId(levelId)) {
    // A replay is not new progress, but a later par replay IS a new optimal
    // result. Exact bitsets keep both tallies correct beyond the 50-item UI log.
    const parSeen = decodePracticeBits(next.practice.parSeen);
    for (const id of next.practice.par) bitSet(parSeen, practiceBit(id));
    const parBit = practiceBit(levelId);
    const freshOptimal = atPar && !bitHas(parSeen, parBit);
    if (freshOptimal) bitSet(parSeen, parBit);
    const practice = {
      ...next.practice,
      par: freshOptimal ? [...next.practice.par, levelId].slice(-PRACTICE_RECENT_LIMIT) : next.practice.par,
      ...(freshOptimal || next.practice.parSeen !== undefined || next.practice.par.length > 0
        ? { parSeen: encodePracticeBits(parSeen) } : {}),
      optimal: next.practice.optimal + (freshOptimal ? 1 : 0),
    };
    if (isDateKey(todayKey) && isFinitePositiveInt(writes)) {
      const ids = practiceTrioIds(todayKey);
      if (ids.includes(levelId)) {
        const before = save.practice.trioDate === todayKey ? save.practice.trioDone : {};
        const best = before[levelId];
        practice.trioDate = todayKey;
        practice.trioDone = {
          ...before,
          [levelId]: Number.isInteger(best) ? Math.min(best, writes) : writes,
        };
      }
    }
    return { ...next, practice };
  }
  if (!isCampaignLevelId(levelId) || !atPar || !noHints || next.flawless.includes(levelId)) return next;
  return { ...next, flawless: [...next.flawless, levelId] };
}

/**
 * Today's three fixed practice pages and how far the player is into them.
 * The same three for everybody, so the day's session has a shape and an end.
 */
export function practiceTrio(save: SaveData, todayKey: string): {
  ids: string[]; done: Record<string, number>; count: number; goal: number; next: string; complete: boolean;
} {
  const ids = practiceTrioIds(todayKey);
  const done: Record<string, number> = {};
  if (save.practice.trioDate === todayKey) {
    for (const id of ids) {
      const writes = save.practice.trioDone[id];
      if (isFinitePositiveInt(writes)) done[id] = writes;
    }
  }
  const count = Object.keys(done).length;
  return {
    ids: [...ids],
    done,
    count,
    goal: PRACTICE_DAILY_GOAL,
    next: ids.find((id) => done[id] === undefined) ?? '',
    complete: count === ids.length,
  };
}

/** A level id is unlocked for "continue" if it is a real level in this build. */
export function saveLevelIsValid(save: SaveData, levelIds: readonly string[]): boolean {
  return levelIds.includes(save.levelId) || isDailyLevelId(save.levelId) || isPracticeLevelId(save.levelId);
}

export function allCleared(save: SaveData, levelIds: readonly string[]): boolean {
  return levelIds.length > 0 && levelIds.every((id) => save.cleared.includes(id));
}

/** True when a save holds any gameplay progress. */
export function hasProgress(save: SaveData): boolean {
  return save.started
    || save.cleared.length > 0
    || Object.keys(save.best).length > 0
    || save.flawless.length > 0
    || save.daily.lastDate !== ''
    || Object.keys(save.daily.log).length > 0
    || save.daily.fullWeeks.length > 0
    || save.daily.mended.length > 0
    || save.practice.solved > 0
    || save.practice.recent.length > 0
    || Object.keys(save.practice.trioDone).length > 0;
}

/**
 * Combine progress from a local save and a portable backup.
 *
 * Progress is a UNION: a cleared page, a best result, a flawless mark, a
 * streak day or a practice page is kept wherever it lives, because losing a
 * player's history to a sync conflict is the one bug a merge must never have.
 * Only the settings follow the NEWER record (`at`; a tie keeps `a`, the local
 * one), and the "where was I" page follows whichever side has actually
 * started — a device that just opened the game must not drag a returning
 * player back to page one.
 */
export function mergeSaves(a: SaveData, b: SaveData): SaveData {
  const aAt = a.at ?? 0;
  const bAt = b.at ?? 0;
  const newer = bAt > aAt ? b : a;
  const active = a.started ? a : b.started ? b : a;

  const best: Record<string, number> = { ...a.best };
  for (const [id, n] of Object.entries(b.best)) {
    if (best[id] === undefined || n < best[id]) best[id] = n;
  }

  const log: Record<string, number> = { ...a.daily.log };
  for (const [day, n] of Object.entries(b.daily.log)) {
    if (log[day] === undefined || n < log[day]) log[day] = n;
  }
  const logKeys = Object.keys(log).sort();
  while (logKeys.length > DAILY_LOG_LIMIT) {
    const oldest = logKeys.shift();
    if (oldest !== undefined) delete log[oldest];
  }

  // The player can switch devices during a streak. Join adjacent or
  // overlapping runs without counting an overlap twice or spending a mend.
  // Archive replays in the log do not establish a new streak.
  const [later, earlier] = a.daily.lastDate >= b.daily.lastDate ? [a.daily, b.daily] : [b.daily, a.daily];
  const gap = earlier.lastDate ? dayNumber(later.lastDate) - dayNumber(earlier.lastDate) : Infinity;
  const streak = gap <= later.streak && earlier.streak > 0
    ? Math.max(later.streak, Math.min(10_000, earlier.streak + gap)) : later.streak;
  const daily: DailyProgress = {
    lastDate: later.lastDate,
    streak,
    bestStreak: Math.max(a.daily.bestStreak, b.daily.bestStreak, streak),
    log,
    fullWeeks: [...a.daily.fullWeeks, ...b.daily.fullWeeks],
    mended: [...new Set([...a.daily.mended, ...b.daily.mended])].sort().slice(-MENDED_LIMIT),
  };
  // A player may have finished different days of the same week on two devices.
  const mondays = new Set(Object.keys(log).map(key => weekDateKeys(key)[0]));
  daily.fullWeeks = completedWeeks(daily, mondays);

  // Practice lists are oldest-first and bounded, so a union keeps the LAST
  // occurrence of each page and the tail survives the cap.
  const unionTail = (first: readonly string[], second: readonly string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of [...first, ...second].reverse()) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out.reverse();
  };
  const recent = unionTail(b.practice.recent, a.practice.recent).slice(-PRACTICE_RECENT_LIMIT);
  const par = unionTail(b.practice.par, a.practice.par).slice(-PRACTICE_RECENT_LIMIT);
  const seenA = decodePracticeBits(a.practice.seen);
  const seenB = decodePracticeBits(b.practice.seen);
  for (const id of a.practice.recent) bitSet(seenA, practiceBit(id));
  for (const id of b.practice.recent) bitSet(seenB, practiceBit(id));
  const seen = unionPracticeBits(seenA, seenB);
  const parA = decodePracticeBits(a.practice.parSeen);
  const parB = decodePracticeBits(b.practice.parSeen);
  for (const id of a.practice.par) bitSet(parA, practiceBit(id));
  for (const id of b.practice.par) bitSet(parB, practiceBit(id));
  const parSeen = unionPracticeBits(parA, parB);
  const hasSeen = bitCount(seen) > 0 || a.practice.seen !== undefined || b.practice.seen !== undefined;
  const hasParSeen = bitCount(parSeen) > 0 || a.practice.parSeen !== undefined || b.practice.parSeen !== undefined;

  // The day's three pages belong to their own day: the later day wins, and
  // both sides' results for THAT day are kept (the better one per page).
  const trioDate = a.practice.trioDate >= b.practice.trioDate ? a.practice.trioDate : b.practice.trioDate;
  const trioDone: Record<string, number> = {};
  for (const side of [a.practice, b.practice]) {
    if (side.trioDate !== trioDate) continue;
    for (const [id, n] of Object.entries(side.trioDone)) {
      if (trioDone[id] === undefined || n < trioDone[id]) trioDone[id] = n;
    }
  }

  return {
    version: SAVE_VERSION,
    levelId: active.levelId,
    // Just visiting a page does not create a checkpoint. A backup may
    // have an attempt for this page either in play or on its shelf.
    resume: active.resume ?? attemptFor(b, active.levelId),
    ...shelf([
      ...(b.shelved ?? []), ...(b.resume ? [b.resume] : []),
      ...(a.shelved ?? []), ...(a.resume ? [a.resume] : []),
    ], active.levelId),
    best,
    cleared: [...new Set([...a.cleared, ...b.cleared])],
    flawless: [...new Set([...a.flawless, ...b.flawless])],
    muted: newer.muted,
    largeText: newer.largeText,
    cvd: newer.cvd,
    // The guide is a one-time greeting: once seen anywhere it stays retired.
    coach: a.coach || b.coach,
    started: a.started || b.started,
    daily,
    practice: {
      solved: Math.max(a.practice.solved, b.practice.solved, bitCount(seen)),
      optimal: Math.max(a.practice.optimal, b.practice.optimal, bitCount(parSeen)),
      recent,
      ...(hasSeen ? { seen: encodePracticeBits(seen) } : {}),
      par,
      ...(hasParSeen ? { parSeen: encodePracticeBits(parSeen) } : {}),
      trioDate,
      trioDone,
    },
    at: Math.max(aAt, bAt),
  };
}

/** Wrap window.localStorage without ever throwing during construction. */
export function browserStorage(): StorageLike | undefined {
  try {
    // A full quota can still contain a perfectly readable saved game.
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
