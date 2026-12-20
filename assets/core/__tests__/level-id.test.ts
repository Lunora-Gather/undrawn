/** The id grammar is shared by the generator and the save layer: pin it down. */
import { describe, it, expect } from 'vitest';
import {
  dateKeyFromLevelId, dailyLevelId, isCampaignLevelId, isDailyLevelId, isGeneratedLevelId,
  isPracticeLevelId, parseGeneratedLevelId, practiceLevelId,
} from '../level-id';
import { dailyLevel, practiceLevel, resolveGeneratedLevel } from '../generator';
import { getLevel } from '../levels';

describe('level id grammar', () => {
  it('accepts exactly the three id families', () => {
    expect(isCampaignLevelId('01')).toBe(true);
    expect(isCampaignLevelId('1')).toBe(false);
    expect(isDailyLevelId('d20261207')).toBe(true);
    expect(isDailyLevelId('d20261345')).toBe(false); // month 13
    expect(isDailyLevelId('d20261232')).toBe(false); // day 32
    expect(isDailyLevelId('d20260231')).toBe(false); // February never has 31 days
    expect(isDailyLevelId('d20260229')).toBe(false); // 2026 is not a leap year
    expect(isDailyLevelId('d20240229')).toBe(true);
    expect(isPracticeLevelId('p1e')).toBe(true);
    expect(isPracticeLevelId('p9999h')).toBe(true);
    expect(isPracticeLevelId('p0e')).toBe(false);
    expect(isPracticeLevelId('p10000e')).toBe(false);
    expect(isPracticeLevelId('p12x')).toBe(false);
    expect(isGeneratedLevelId('nope')).toBe(false);
  });

  it('round-trips the builders through the parser', () => {
    expect(parseGeneratedLevelId(dailyLevelId('2026-12-07'))).toEqual({ kind: 'daily', dateKey: '2026-12-07' });
    expect(parseGeneratedLevelId(practiceLevelId(42, 'hard'))).toEqual({ kind: 'practice', seed: 42, tier: 'hard' });
    expect(dateKeyFromLevelId('d20261207')).toBe('2026-12-07');
    expect(dateKeyFromLevelId('p12e')).toBe('');
  });

  it('stays inside the protocol id limit (16 characters)', () => {
    expect(dailyLevelId('2026-12-07').length).toBeLessThanOrEqual(16);
    expect(practiceLevelId(9999, 'medium').length).toBeLessThanOrEqual(16);
  });

  it('both realms resolve an id to the same level, and getLevel caches it', () => {
    const direct = dailyLevel('2026-12-07');
    const viaId = getLevel('d20261207');
    expect(viaId).toEqual(direct);
    expect(getLevel('d20261207')).toBe(viaId); // same object on the second call
    expect(resolveGeneratedLevel('p7m')).toEqual(practiceLevel(7, 'medium'));
    // One digit can never be a campaign page (they are /^\d{2}$/) nor a
    // generated id, so this stays undefined however far the campaign grows.
    expect(getLevel('9')).toBeUndefined();
    expect(getLevel('garbage')).toBeUndefined();
  });
});
