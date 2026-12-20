/**
 * Level id grammar. One place for it, because two layers must agree: the
 * generator builds ids, and the save layer validates ids it read from
 * untrusted storage. A drifted regex there would silently drop a player's
 * daily streak, so neither side is allowed its own copy.
 *
 * Campaign ids are two digits (the authored chapter ids). Generated ids are
 * longer than a tab label but stay under the protocol's 16-character `level`
 * message limit:
 *   d20261207   the daily puzzle for 2026-12-07
 *   p1234m      practice seed 1234, medium tier
 */
export const CAMPAIGN_LEVEL_ID = /^\d{2}$/;
const DAILY_LEVEL_ID = /^d(\d{4})(\d{2})(\d{2})$/;
const PRACTICE_LEVEL_ID = /^p([1-9]\d{0,3})([emh])$/;

export type GeneratedTier = 'easy' | 'medium' | 'hard';

export type GeneratedSpec =
  | { kind: 'daily'; dateKey: string }
  | { kind: 'practice'; seed: number; tier: GeneratedTier };

export function isCampaignLevelId(id: string): boolean {
  return CAMPAIGN_LEVEL_ID.test(id);
}

export function isGeneratedLevelId(id: string): boolean {
  return parseGeneratedLevelId(id) !== undefined;
}

export function isDailyLevelId(id: string): boolean {
  return DAILY_LEVEL_ID.test(id) && parseGeneratedLevelId(id)?.kind === 'daily';
}

export function isPracticeLevelId(id: string): boolean {
  return parseGeneratedLevelId(id)?.kind === 'practice';
}

/** "d20261207" -> "2026-12-07". Empty string when the id is not a daily id. */
export function dateKeyFromLevelId(id: string): string {
  const spec = parseGeneratedLevelId(id);
  return spec?.kind === 'daily' ? spec.dateKey : '';
}

/**
 * The inverse of the two id builders. A malformed id is rejected rather than
 * clamped: `p99999e` must not silently become seed 9999, and a month of 13
 * must not become a puzzle that never existed.
 */
export function parseGeneratedLevelId(id: string): GeneratedSpec | undefined {
  const daily = DAILY_LEVEL_ID.exec(id);
  if (daily) {
    const [, y, m, d] = daily;
    const dateKey = `${y}-${m}-${d}`;
    if (!isDateKey(dateKey)) return undefined;
    return { kind: 'daily', dateKey };
  }
  const practice = PRACTICE_LEVEL_ID.exec(id);
  if (practice) {
    const tier: GeneratedTier = practice[2] === 'e' ? 'easy' : practice[2] === 'm' ? 'medium' : 'hard';
    return { kind: 'practice', seed: Number(practice[1]), tier };
  }
  return undefined;
}

const TIER_LETTER: Record<GeneratedTier, string> = { easy: 'e', medium: 'm', hard: 'h' };

/**
 * FNV-1a over a key. One hash for everything that must be stable across builds
 * and machines: the generator's daily seed and the daily practice trio both
 * derive from it, so a second copy would be a second truth.
 */
export function hashKey(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day, shared by generated ids and save validation. */
export function isDateKey(value: string): boolean {
  if (!DATE_KEY.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Calendar arithmetic on a YYYY-MM-DD key, in UTC so no timezone shifts a day. */
export function shiftDateKey(dateKey: string, days: number): string {
  if (!isDateKey(dateKey)) return dateKey;
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** The Monday-to-Sunday week that contains `dateKey`; empty for a bad key. */
export function weekDateKeys(dateKey: string): string[] {
  if (!isDateKey(dateKey)) return [];
  const [y, m, d] = dateKey.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const monday = shiftDateKey(dateKey, -((weekday + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => shiftDateKey(monday, i));
}

/** The three practice pages of a day: one per tier, the same three for
 *  everybody, climbing from easy to hard so a session has a shape. */
export function practiceTrioIds(dateKey: string): [string, string, string] {
  const ids = (['easy', 'medium', 'hard'] as const)
    .map((tier) => practiceLevelId(1 + (hashKey(`${dateKey}#${TIER_LETTER[tier]}`) % 9999), tier));
  return [ids[0], ids[1], ids[2]];
}

export function dailyLevelId(dateKey: string): string {
  return `d${dateKey.replace(/-/g, '')}`;
}

export function practiceLevelId(seed: number, tier: GeneratedTier): string {
  return `p${seed}${TIER_LETTER[tier]}`;
}
