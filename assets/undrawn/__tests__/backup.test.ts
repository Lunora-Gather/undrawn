import { describe, expect, it } from 'vitest';
import { BACKUP_LIMIT, encodeBackup, importProgress, parseBackup } from '../backup';
import { attemptFor, changePage, continueLevel, decodeSave, emptySave, outsideCampaign, readSave, recordClear, recordDailyClear, writeSave, type SaveData } from '../save';

const levels = ['01', '02', '03'];
const resume = { id: '02', layout: 31, hints: 1, writes: [3, 2], drafts: [2, 6] };
const saved: SaveData = {
  ...recordClear(emptySave(), '01', 1),
  levelId: '02', started: true, resume, at: 500, largeText: true,
};

describe('portable progress', () => {
  it('exports progress and undo history without copying extra account details', () => {
    const extra = { ...saved, privateInfo: 'do not export' };
    expect(encodeBackup(extra)).not.toContain('privateInfo');
    const backup = parseBackup(encodeBackup(extra), levels)!;
    expect(backup).toEqual(saved);
    expect(importProgress(emptySave(), backup, 600)).toEqual({ ...saved, largeText: false, at: 600 });
  });

  it('merges scores and days, keeping the active draft and this device’s settings', () => {
    const active = recordDailyClear({ ...saved, muted: true }, '2026-12-19', 4);
    const other = recordDailyClear(recordClear(recordClear(emptySave(), '03', 1), '01', 4), '2026-12-20', 3);
    const next = importProgress(active, { ...other, started: true, levelId: '03', at: 1000 }, 1500);
    expect(next.best).toEqual({ '01': 1, '03': 1 });
    expect(next.resume).toEqual(resume);
    expect(next.levelId).toBe('02');
    expect(next.daily.log).toEqual({ '2026-12-19': 4, '2026-12-20': 3 });
    expect(next.muted && next.largeText).toBe(true);
    expect(importProgress(next, other, 1500)).toEqual(next);
  });

  it('restores an imported attempt when the local page is open but blank', () => {
    const blank = { ...emptySave(), started: true, levelId: '02' };
    const away = changePage(saved, '03');
    for (const backup of [saved, away]) {
      const next = importProgress(blank, backup);
      expect(next.levelId).toBe(blank.levelId);
      expect(next.resume).toEqual(resume);
      expect(next.shelved?.some(item => item.id === blank.levelId)).toBeFalsy();
      expect(readSave({ getItem: () => JSON.stringify(next), setItem() {}, removeItem() {} })).toEqual(next);
    }
  });

  it('never replaces a local attempt with a conflicting current or shelved one', () => {
    const local = { ...saved, resume: { ...resume, drafts: [5, 1], hints: 2 } };
    for (const backup of [saved, changePage(saved, '03')]) {
      const next = importProgress(local, backup);
      expect(next.resume).toEqual(local.resume);
      expect(attemptFor(changePage(next, '03'), '02')).toEqual(local.resume);
    }
  });

  it('declines unrelated files, future versions, invalid drafts and excessive input', () => {
    const envelope = JSON.parse(encodeBackup(saved));
    for (const text of ['', 'null', '[]', '{', encodeBackup(emptySave()), JSON.stringify(saved),
      encodeBackup(saved) + ' '.repeat(BACKUP_LIMIT),
      ...[{ version: 99 }, { cleared: ['99'] }, { levelId: '00' }, { resume: { ...resume, drafts: [-1] } },
        { shelved: [{ id: '01', drafts: [] }] }, { daily: [] }, { practice: true }, { best: { '01': 'two' } },
        { cleared: ['01', 'unexpected'] }, { best: [] }, { daily: { log: { invalid: 1 } } }]
        .map(change => JSON.stringify({ ...envelope, save: { ...saved, ...change } })),
    ]) expect(parseBackup(text, levels)).toBeUndefined();
  });

  it('keeps one continuous daily run across devices, without double counting days', () => {
    const day = (save: SaveData, date: number) => recordDailyClear(save, '2026-12-' + date, 2);
    const pc = day(day(saved, 16), 17);
    const phone = day(day(saved, 18), 19);
    const combined = importProgress(pc, phone);
    expect(combined.daily).toMatchObject({ lastDate: '2026-12-19', streak: 4, bestStreak: 4, mended: [] });
    expect(importProgress(phone, pc).daily).toEqual(combined.daily);
    expect(importProgress(combined, pc).daily).toEqual(combined.daily);
    expect(importProgress(combined, day(day(saved, 19), 20)).daily.streak).toBe(5);
    expect(importProgress(combined, day(saved, 21)).daily.streak).toBe(1);
  });

  it('can rescue a readable save even when writes fail for lack of space', () => {
    const full = {
      getItem: () => JSON.stringify(saved),
      setItem: () => { throw new Error('quota'); }, removeItem: () => {},
    };
    const local = readSave(full);
    expect(writeSave(full, emptySave())).toBe(false);
    expect(parseBackup(encodeBackup(local), levels)).toEqual(saved);
  });
});

describe('independent unfinished pages', () => {
  it('continues forward after a clear, wraps to gaps, and never skips an active replay', () => {
    const done = { ...saved, resume: undefined, levelId: '01' };
    expect(continueLevel(done, levels)).toBe('02');
    expect(continueLevel({ ...done, cleared: ['01', '02'] }, levels)).toBe('03');
    expect(continueLevel({ ...done, cleared: ['01', '03'], levelId: '03' }, levels)).toBe('02');
    expect(continueLevel({ ...saved, cleared: ['01', '02'] }, levels)).toBe('02');
    expect(continueLevel({ ...done, cleared: levels }, levels)).toBe('01');
    expect(continueLevel({ ...done, levelId: 'd20261219' }, levels)).toBe('d20261219');
  });

  it('preserves each checkpoint through a page change and round-trip, without duplicating the active draft', () => {
    const daily = { ...resume, id: 'd20261219', hints: 0, drafts: [3] };
    const away = { ...changePage(saved, daily.id), resume: daily };
    const back = changePage(decodeSave(away)!, resume.id);
    expect(back.resume).toEqual(resume);
    expect(attemptFor(back, daily.id)).toEqual(daily);
    expect(back.shelved).toEqual([daily]);
    expect(outsideCampaign(away)).toEqual({ shelved: [daily] });
    expect(parseBackup(encodeBackup(back), levels)).toEqual(back);
    const reset = { ...back, resume: undefined };
    expect(attemptFor(changePage(reset, daily.id), resume.id)).toBeUndefined();
  });

  it('bounds generated history without evicting campaign drafts', () => {
    let data = saved;
    for (let n = 1; n <= 30; n += 1) {
      const id = 'p' + n + 'e';
      data = { ...changePage(data, id), resume: { ...resume, id } };
    }
    expect(data.shelved).toHaveLength(17);
    expect(attemptFor(data, '02')).toEqual(resume);
    expect(attemptFor(data, 'p1e')).toBeUndefined();
    expect(attemptFor(data, 'p29e')).toBeDefined();
  });

  it('filters malformed and duplicate entries and keeps another device’s active level available', () => {
    const other = { ...saved, levelId: '03', resume: { ...resume, id: '03' } };
    const merged = importProgress(saved, other);
    expect(merged.resume).toEqual(resume);
    expect(attemptFor(merged, '03')).toEqual(other.resume);
    expect(decodeSave({ ...saved, shelved: [null, other.resume, { id: 'x' }, resume, other.resume] })?.shelved)
      .toEqual([other.resume]);
  });
});
