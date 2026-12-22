/** Persistence contract: corrupt, old or unavailable storage must never break play. */
import { describe, it, expect } from 'vitest';
import {
  SAVE_KEY, SAVE_VERSION, PRACTICE_DAILY_GOAL, dailyCleared, dailyCovered, emptySave, hasProgress,
  mendAvailable, mendedToday, mergeSaves, practiceTrio, readSave, weekProgress, writeSave, clearSave,
  recordClear, recordClearWithPar, recordDailyClear, visibleStreak, allCleared, saveLevelIsValid,
  browserStorage, observeSave, reconcileBoard, changePage, type StorageLike, type SaveData,
} from '../save';
import { parseGeneratedLevelId, practiceTrioIds } from '../../core/level-id';

function memory(): StorageLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (k) => raw.get(k) ?? null,
    setItem: (k, v) => { raw.set(k, v); },
    removeItem: (k) => { raw.delete(k); },
  };
}

it('keeps only valid local replay data without letting a bad replay erase scores', () => {
  const store = memory();
  const resume = { id: '04', layout: 123, hints: 2, writes: [3], drafts: [3, 7] };
  const local = { ...emptySave(), levelId: '04', started: true, resume, best: { '01': 1 } };
  writeSave(store, local);
  expect(readSave(store).resume).toEqual(resume);
  expect(mergeSaves(local, emptySave()).resume).toEqual(resume);
  expect(mergeSaves(emptySave(), local).resume).toEqual(resume);
  for (const bad of [{ id: '05' }, { hints: -1 }, { drafts: [null] }, { writes: ['2'] }]) {
    store.raw.set(SAVE_KEY, JSON.stringify({ ...local, resume: { ...resume, ...bad } }));
    expect(readSave(store).resume).toBeUndefined();
    expect(readSave(store).best).toEqual(local.best);
  }
});

describe('multiple tabs', () => {
  const two = { id: '02', layout: 123, hints: 1, writes: [3], drafts: [3, 7] };
  const four = { id: '04', layout: 456, hints: 0, writes: [], drafts: [0, 1] };
  const local = { ...emptySave(), started: true, levelId: '02', resume: two };

  it('reads the latest complete write once, including after a suspended tab wakes', () => {
    const store = memory();
    const a = observeSave(store);
    const b = observeSave(store);
    expect(a.write(local)).toBe(true);
    expect(a.readChange()).toBeUndefined();
    expect(a.write({ ...local, largeText: true })).toBe(true);
    const external = b.readChange()!;
    expect(external).toEqual({ ...local, largeText: true });
    expect(reconcileBoard(local, external)).toEqual(external);
    expect(b.readChange()).toBeUndefined();
    store.raw.set(SAVE_KEY, '{');
    expect(b.readChange()).toBeUndefined();
    clearSave(store);
    expect(b.readChange()).toEqual(emptySave());
  });

  it('keeps the local board, new scores, other drafts and settings without echoing old progress', () => {
    const incoming = {
      ...changePage(local, '04'), resume: four, best: { '01': 1 }, cleared: ['01'], largeText: true,
    };
    const active = reconcileBoard(local, incoming)!;
    expect(active).toMatchObject({
      levelId: '02', resume: two, shelved: [four], best: { '01': 1 }, cleared: ['01'], largeText: true,
    });
    const undone = { ...active, resume: undefined };
    const seenInFour = reconcileBoard(incoming, undone)!;
    expect(seenInFour.resume).toEqual(four);
    expect(seenInFour.shelved).toBeUndefined();
    expect(reconcileBoard(seenInFour, { ...undone, cleared: [], best: {} })).toBeUndefined();
  });

  it('suspends a stale board after an explicit reset or an edit of the same puzzle', () => {
    expect(reconcileBoard(local, emptySave())).toBeUndefined();
    expect(reconcileBoard(local, { ...local, resume: { ...two, hints: 2 } })).toBeUndefined();
    expect(reconcileBoard(local, { ...local, resume: undefined })).toBeUndefined();
    expect(reconcileBoard({ ...local, resume: undefined }, {
      ...local, resume: undefined, cleared: ['02'],
    })).toBeUndefined();
  });
});

const LEVEL_IDS = ['01', '02', '03', '04', '05', '06'];

describe('save layer', () => {
  it('starts clean and round-trips a real save', () => {
    const store = memory();
    expect(readSave(store)).toEqual(emptySave());
    const data: SaveData = {
      ...emptySave(), levelId: '04', cleared: ['01', '02'], best: { '01': 1, '02': 2 },
      muted: true, started: true,
    };
    expect(writeSave(store, data)).toBe(true);
    expect(readSave(store)).toEqual(data);
    expect(store.raw.has(SAVE_KEY)).toBe(true);
  });

  it('keeps the colour-vision switch and defaults an older save to off', () => {
    const store = memory();
    expect(emptySave().cvd).toBe(false);
    expect(writeSave(store, { ...emptySave(), cvd: true })).toBe(true);
    expect(readSave(store).cvd).toBe(true);
    // A v4 save written before the switch existed must not be discarded, and
    // must not guess: off is the authored palette.
    store.setItem(SAVE_KEY, JSON.stringify({ version: SAVE_VERSION, levelId: '02', cvd: 'yes' }));
    expect(readSave(store).cvd).toBe(false);
    store.setItem(SAVE_KEY, JSON.stringify({ version: SAVE_VERSION, levelId: '02' }));
    expect(readSave(store).cvd).toBe(false);
  });

  it('keeps the guide flag and defaults an older save to unseen', () => {
    const store = memory();
    expect(emptySave().coach).toBe(false);
    expect(writeSave(store, { ...emptySave(), coach: true })).toBe(true);
    expect(readSave(store).coach).toBe(true);
    // A v4 save written before the flag existed must not be discarded, and must
    // not guess: unseen is the honest reading, so the guide still greets them.
    store.setItem(SAVE_KEY, JSON.stringify({ version: SAVE_VERSION, levelId: '02', coach: 'yes' }));
    expect(readSave(store).coach).toBe(false);
    store.setItem(SAVE_KEY, JSON.stringify({ version: SAVE_VERSION, levelId: '02' }));
    expect(readSave(store).coach).toBe(false);
  });

  it('recovers from malformed JSON, a foreign schema version and bad field types', () => {
    const store = memory();
    store.setItem(SAVE_KEY, '{not json');
    expect(readSave(store)).toEqual(emptySave());
    store.setItem(SAVE_KEY, JSON.stringify({ version: 9, levelId: '06' }));
    expect(readSave(store)).toEqual(emptySave());
    store.setItem(SAVE_KEY, JSON.stringify({
      version: 1, levelId: 'DROP TABLE', best: { '01': -3, '02': 2, 'x': 1 },
      cleared: ['01', 7, '01', 'DROP'], muted: 'yes', dark: 1, started: 'no',
    }));
    const clean = readSave(store);
    expect(clean.levelId).toBe('01');
    expect(clean.best).toEqual({ '02': 2 });
    expect(clean.cleared).toEqual(['01']);
    expect(clean.muted).toBe(false);
    expect(clean.started).toBe(false);
    // Unknown / legacy fields are dropped rather than trusted.
    expect(Object.prototype.hasOwnProperty.call(clean, 'dark')).toBe(false);
  });

  it('degrades to silence when storage throws (private mode / quota)', () => {
    const hostile: StorageLike = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    expect(readSave(hostile)).toEqual(emptySave());
    expect(writeSave(hostile, emptySave())).toBe(false);
    expect(() => clearSave(hostile)).not.toThrow();
    expect(readSave(undefined)).toEqual(emptySave());
    expect(writeSave(undefined, emptySave())).toBe(false);
    // Node has no window.localStorage: the probe must not throw here either.
    expect(browserStorage()).toBeUndefined();
  });

  it('keeps the BEST write count and never duplicates a cleared level', () => {
    const base = emptySave();
    const first = recordClear(base, '03', 5);
    const better = recordClear(first, '03', 3);
    const worse = recordClear(better, '03', 8);
    expect(base.best).toEqual({});            // pure: input is untouched
    expect(first.best).toEqual({ '03': 5 });
    expect(better.best).toEqual({ '03': 3 });
    expect(worse.best).toEqual({ '03': 3 });
    expect(worse.cleared).toEqual(['03']);
    expect(recordClear(worse, '03', NaN).best).toEqual({ '03': 3 });
  });

  it('derives progress from the REAL level list, not a hard-coded count', () => {
    const save = emptySave();
    for (const id of LEVEL_IDS) save.cleared.push(id);
    expect(allCleared(save, LEVEL_IDS)).toBe(true);
    expect(allCleared(save, [...LEVEL_IDS, '07'])).toBe(false);
    expect(allCleared(save, [])).toBe(false);
    expect(saveLevelIsValid({ ...save, levelId: '99' }, LEVEL_IDS)).toBe(false);
    expect(saveLevelIsValid({ ...save, levelId: '06' }, LEVEL_IDS)).toBe(true);
  });

  it('clears a save completely', () => {
    const store = memory();
    writeSave(store, { ...emptySave(), started: true, levelId: '05' });
    clearSave(store);
    expect(readSave(store)).toEqual(emptySave());
  });

  it('keeps backed-up progress when a fresh device has only changed settings', () => {
    const local = { ...emptySave(), muted: true, at: 200 };
    const remote = { ...recordClear(emptySave(), '03', 1), at: 100 };
    const merged = mergeSaves(local, remote);
    expect(merged.cleared).toEqual(['03']);
    expect(merged.muted).toBe(true);
  });

  it('drops retired account data and malformed identifiers without losing valid progress', () => {
    const store = memory();
    store.raw.set(SAVE_KEY, JSON.stringify({
      ...emptySave(), cleared: ['03', ['04']], flawless: ['03', ['04']],
      cloudReset: { accountId: 'former-player', at: 200 },
    }));
    const save = readSave(store);
    expect(save.cleared).toEqual(['03']);
    expect(save.flawless).toEqual(['03']);
    expect(JSON.stringify(save)).not.toContain('former-player');
  });
});

describe('daily streak', () => {
  it('improves an archive result without losing today or reusing a mend', () => {
    let save = recordDailyClear(emptySave(), '2026-12-07', 5);
    save = recordDailyClear(save, '2026-12-09', 3);
    save = recordDailyClear(save, '2026-12-07', 2);
    expect(save.daily).toMatchObject({
      lastDate: '2026-12-09', streak: 3, bestStreak: 3, mended: ['2026-12-08'],
      log: { '2026-12-07': 2, '2026-12-09': 3 },
    });
    expect(recordDailyClear(save, '2026-12-10', 3).daily.streak).toBe(4);
  });

  it('keeps the longer same-day streak and awards a week completed across devices', () => {
    let a = emptySave(), b = emptySave();
    for (const day of ['07', '08', '09', '13']) a = recordDailyClear(a, '2026-12-' + day, 4);
    for (const day of ['10', '11', '12', '13']) b = recordDailyClear(b, '2026-12-' + day, 3);
    for (const merged of [mergeSaves(a, b), mergeSaves(b, a)]) {
      expect(merged.daily.streak).toBe(4);
      expect(merged.daily.fullWeeks).toEqual(['2026-12-07']);
      expect(mergeSaves(merged, a).daily.fullWeeks).toEqual(['2026-12-07']);
    }
  });

  it('counts consecutive days and survives a replay of the same day', () => {
    let save = emptySave();
    save = recordDailyClear(save, '2026-12-07', 4);
    expect(save.daily.streak).toBe(1);
    save = recordDailyClear(save, '2026-12-07', 3); // replay: best writes only
    expect(save.daily.streak).toBe(1);
    expect(save.daily.log['2026-12-07']).toBe(3);
    save = recordDailyClear(save, '2026-12-08', 5);
    expect(save.daily.streak).toBe(2);
    expect(save.daily.bestStreak).toBe(2);
  });

  it('resets after a missed day but keeps the best streak', () => {
    let save = recordDailyClear(emptySave(), '2026-12-07', 4);
    save = recordDailyClear(save, '2026-12-08', 4);
    save = recordDailyClear(save, '2026-12-11', 4); // skipped the 9th and 10th
    expect(save.daily.streak).toBe(1);
    expect(save.daily.bestStreak).toBe(2);
  });

  it('stays visible while yesterday is cleared, and dies the day after', () => {
    const save = recordDailyClear(recordDailyClear(emptySave(), '2026-12-07', 4), '2026-12-08', 4);
    expect(visibleStreak(save, '2026-12-08')).toBe(2);
    expect(visibleStreak(save, '2026-12-09')).toBe(2); // today still open
    expect(visibleStreak(save, '2026-12-10')).toBe(0); // two days later: broken
    expect(dailyCleared(save, '2026-12-08')).toBe(true);
    expect(dailyCleared(save, '2026-12-09')).toBe(false);
  });

  it('bridges exactly one missed day with the week\'s mend, and only once a week', () => {
    let save = recordDailyClear(emptySave(), '2026-12-07', 4);
    save = recordDailyClear(save, '2026-12-08', 4);
    expect(mendAvailable(save, '2026-12-09')).toBe(true);
    save = recordDailyClear(save, '2026-12-10', 4); // the 9th was missed
    expect(save.daily.streak).toBe(4);
    expect(save.daily.mended).toEqual(['2026-12-09']);
    expect(dailyCovered(save, '2026-12-09')).toBe(true);
    expect(dailyCleared(save, '2026-12-09')).toBe(false);
    expect(mendAvailable(save, '2026-12-11')).toBe(false); // spent this week
    // A second slip in the same week costs the run: one card per week.
    save = recordDailyClear(save, '2026-12-12', 4);
    expect(save.daily.streak).toBe(1);
    expect(save.daily.bestStreak).toBe(4);
    // Next week the card is back.
    expect(mendAvailable(save, '2026-12-15')).toBe(true);
    // A card spent bridging Sunday still counts against the week it was spent
    // in, so Monday's fresh card cannot be spent twice in the same week.
    let cross = recordDailyClear(emptySave(), '2026-12-12', 4);
    cross = recordDailyClear(cross, '2026-12-14', 4);
    expect(cross.daily.mended).toEqual(['2026-12-13']);
    expect(mendedToday(cross, '2026-12-14')).toBe(true);
    expect(mendAvailable(cross, '2026-12-16')).toBe(false);
    expect(mendAvailable(cross, '2026-12-21')).toBe(true);
    // A gap of two days is not one slip, so no card is spent on it.
    let wide = recordDailyClear(emptySave(), '2026-12-07', 4);
    wide = recordDailyClear(wide, '2026-12-10', 4);
    expect(wide.daily.mended).toEqual([]);
    expect(wide.daily.streak).toBe(1);
  });

  it('records a full week once its seventh day is covered, mended days included', () => {
    const six = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
    let save = emptySave();
    for (const day of six) save = recordDailyClear(save, day, 3);
    expect(weekProgress(save, '2026-12-13')).toMatchObject({ covered: 6, missing: 1, full: false, goal: 5, goalMet: true });
    expect(save.daily.fullWeeks).toEqual([]);
    save = recordDailyClear(save, '2026-12-13', 3);
    expect(weekProgress(save, '2026-12-13')).toMatchObject({ covered: 7, missing: 0, full: true });
    expect(save.daily.fullWeeks).toEqual(['2026-12-07']);
    // Replaying the last day must not record the week twice.
    save = recordDailyClear(save, '2026-12-13', 2);
    expect(save.daily.fullWeeks).toEqual(['2026-12-07']);

    // A week that only became complete because a mend bridged its last gap counts.
    let other = emptySave();
    for (const day of six) other = recordDailyClear(other, day, 3);
    other = recordDailyClear(other, '2026-12-14', 3); // Sunday the 13th was missed
    expect(other.daily.mended).toEqual(['2026-12-13']);
    expect(other.daily.fullWeeks).toEqual(['2026-12-07']);
    expect(other.daily.streak).toBe(8);

    // A forged medal is dropped: only a real Monday key survives a read.
    const store = memory();
    writeSave(store, save);
    const forged = JSON.parse(JSON.stringify(save));
    forged.daily.fullWeeks = ['2026-12-08', 'nope'];
    store.setItem(SAVE_KEY, JSON.stringify(forged));
    expect(readSave(store).daily.fullWeeks).toEqual([]);
  });

  it('a daily id records into the streak, not into the campaign list', () => {
    const save = recordClear(emptySave(), 'd20261207', 4);
    expect(save.cleared).toEqual([]);
    expect(save.best).toEqual({});
    expect(save.daily.streak).toBe(1);
    expect(save.daily.lastDate).toBe('2026-12-07');
  });

  it('earns the flawless mark only for par AND no hints, and only once', () => {
    let save = recordClearWithPar(emptySave(), '01', 1, true, true);
    expect(save.flawless).toEqual(['01']);
    // A hint-assisted par run, and a no-hint run that is over par, earn nothing.
    save = recordClearWithPar(save, '02', 1, true, false);
    save = recordClearWithPar(save, '03', 4, false, true);
    expect(save.flawless).toEqual(['01']);
    // Replaying the page keeps one mark, and a later flawless replay is a no-op.
    save = recordClearWithPar(save, '01', 1, true, true);
    expect(save.flawless).toEqual(['01']);
    // Generated pages never enter the campaign mastery list.
    save = recordClearWithPar(save, 'p12e', 2, true, true);
    save = recordClearWithPar(save, 'd20261207', 2, true, true);
    expect(save.flawless).toEqual(['01']);
    // The default keeps the old two-argument call working: no hint, no mark.
    expect(recordClearWithPar(emptySave(), '04', 2, true).flawless).toEqual([]);
  });

  it('keeps the optional large-text preference additive across old saves', () => {
    const store = memory();
    store.raw.set(SAVE_KEY, JSON.stringify({ ...emptySave(), largeText: true }));
    expect(readSave(store).largeText).toBe(true);
    const merged = mergeSaves(readSave(store), { ...emptySave(), at: Date.now() + 1000 });
    expect(merged.largeText).toBe(false);
  });

  it('practice levels tally once per seed and remember the optimal runs', () => {
    let save = recordClearWithPar(emptySave(), 'p12e', 2, true);
    save = recordClearWithPar(save, 'p12e', 2, true); // same seed again
    expect(save.practice.solved).toBe(1);
    expect(save.practice.optimal).toBe(1);
    save = recordClearWithPar(save, 'p13m', 5, false);
    expect(save.practice.solved).toBe(2);
    expect(save.practice.optimal).toBe(1);
  });

  it('keeps distinct practice counts exact beyond the 50-page display history', () => {
    let save = emptySave();
    for (let seed = 1; seed <= 51; seed += 1) save = recordClear(save, `p${seed}e`, 2);
    expect(save.practice.recent).toHaveLength(50);
    expect(save.practice.solved).toBe(51);
    save = recordClear(save, 'p1e', 2);
    expect(save.practice.solved).toBe(51);
    const store = memory();
    writeSave(store, save);
    expect(readSave(store).practice.solved).toBe(51);
    expect(readSave(store).practice.seen).toBe(save.practice.seen);
  });

  it('counts a later optimal replay without counting the page twice', () => {
    let save = recordClearWithPar(emptySave(), 'p12e', 3, false);
    expect(save.practice.optimal).toBe(0);
    save = recordClearWithPar(save, 'p12e', 2, true);
    expect(save.practice.solved).toBe(1);
    expect(save.practice.optimal).toBe(1);
    save = recordClearWithPar(save, 'p12e', 2, true);
    expect(save.practice.optimal).toBe(1);
  });

  it('keeps the day\'s three practice pages fixed and counts each of them once', () => {
    const day = '2026-12-07';
    const ids = practiceTrioIds(day);
    expect(ids).toHaveLength(PRACTICE_DAILY_GOAL);
    expect(ids.map((id) => {
      const spec = parseGeneratedLevelId(id);
      return spec?.kind === 'practice' ? spec.tier : 'bad';
    })).toEqual(['easy', 'medium', 'hard']);
    expect(practiceTrioIds(day)).toEqual(ids); // the same three for everybody, all day
    expect(practiceTrioIds('2026-12-08')).not.toEqual(ids); // a new day brings new pages

    let save = emptySave();
    expect(practiceTrio(save, day)).toMatchObject({ count: 0, goal: 3, next: ids[0], complete: false });
    save = recordClearWithPar(save, ids[0], 2, true, false, day);
    expect(practiceTrio(save, day)).toMatchObject({ count: 1, next: ids[1] });
    // A replay keeps the mark and may only improve the recorded result.
    save = recordClearWithPar(save, ids[0], 3, false, false, day);
    expect(practiceTrio(save, day).done[ids[0]]).toBe(2);
    expect(practiceTrio(save, day).count).toBe(1);
    save = recordClearWithPar(save, ids[1], 5, false, false, day);
    save = recordClearWithPar(save, ids[2], 5, false, false, day);
    const done = practiceTrio(save, day);
    expect(done.complete).toBe(true);
    expect(done.next).toBe('');
    // Tomorrow starts from nothing: those three pages belong to yesterday.
    expect(practiceTrio(save, '2026-12-08').count).toBe(0);
    // A random page outside today's three never touches the trio.
    const other = 'p9999e';
    expect(ids).not.toContain(other);
    expect(practiceTrio(recordClearWithPar(save, other, 2, true, false, day), day)).toEqual(done);
    // Without a day key (an older caller) nothing is recorded at all.
    const blind = recordClearWithPar(emptySave(), ids[0], 2, true);
    expect(practiceTrio(blind, day).count).toBe(0);
  });

  it('round-trips the trio and drops a forged date or a page from another day', () => {
    const day = '2026-12-07';
    const ids = practiceTrioIds(day);
    const save = recordClearWithPar(emptySave(), ids[0], 2, true, false, day);
    const store = memory();
    writeSave(store, save);
    expect(readSave(store)).toEqual(save);

    const badDate = JSON.parse(JSON.stringify(save));
    badDate.practice.trioDate = 'nope';
    store.setItem(SAVE_KEY, JSON.stringify(badDate));
    expect(readSave(store).practice.trioDate).toBe('');
    expect(readSave(store).practice.trioDone).toEqual({});

    const badPage = JSON.parse(JSON.stringify(save));
    badPage.practice.trioDone = { p9999e: 2 };
    store.setItem(SAVE_KEY, JSON.stringify(badPage));
    expect(readSave(store).practice.trioDone).toEqual({});
  });

  it('round-trips the streak and rejects a forged one', () => {
    const store = memory();
    const save = recordDailyClear(emptySave(), '2026-12-07', 4);
    writeSave(store, save);
    expect(readSave(store)).toEqual(save);
    store.setItem(SAVE_KEY, JSON.stringify({
      version: 2, levelId: 'd20261207',
      daily: { lastDate: '2026-13-45', streak: 'many', bestStreak: -1, log: { '2026-12-07': 'x', '2026-12-08': 3 } },
      practice: { solved: 2, optimal: 1, recent: ['p12e', 'nope', 'p13m'] },
    }));
    const clean = readSave(store);
    expect(clean.levelId).toBe('d20261207');
    expect(clean.daily.lastDate).toBe('');
    expect(clean.daily.streak).toBe(0);
    expect(clean.daily.log).toEqual({ '2026-12-08': 3 });
    expect(clean.practice.recent).toEqual(['p12e', 'p13m']);
  });

  it('migrates a version 1 save instead of discarding it', () => {
    const store = memory();
    store.setItem(SAVE_KEY, JSON.stringify({
      version: 1, levelId: '04', cleared: ['01', '02', '03'], best: { '01': 1 }, muted: true, started: true,
    }));
    const save = readSave(store);
    expect(save.version).toBe(SAVE_VERSION);
    // The old chapter 03/04 became 04/05 when the campaign grew to nine.
    expect(save.levelId).toBe('05');
    expect(save.cleared).toEqual(['01', '02', '04']);
    expect(save.best).toEqual({ '01': 1 });
    expect(save.daily).toEqual(emptySave().daily);
    expect(save.practice).toEqual(emptySave().practice);
  });

  it('remaps every legacy id of a version 2 save and keeps the daily streak', () => {
    const store = memory();
    store.setItem(SAVE_KEY, JSON.stringify({
      version: 2, levelId: '06', cleared: ['01', '02', '03', '04', '05', '06'], best: { '03': 2, '05': 4, '06': 5 },
      muted: false, started: true,
      daily: { lastDate: '2026-12-06', streak: 3, bestStreak: 3, log: { '2026-12-06': 3 } },
      practice: { solved: 2, optimal: 1, recent: ['p12e'] },
    }));
    const save = readSave(store);
    expect(save.version).toBe(SAVE_VERSION);
    expect(save.levelId).toBe('09');
    expect(save.cleared).toEqual(['01', '02', '04', '05', '08', '09']);
    expect(save.best).toEqual({ '04': 2, '08': 4, '09': 5 });
    expect(save.daily.streak).toBe(3);
    expect(save.practice.recent).toEqual(['p12e']);
  });

  it('reads a version 3 save without remapping it and without a flawless list', () => {
    const store = memory();
    store.setItem(SAVE_KEY, JSON.stringify({
      version: 3, levelId: '05', cleared: ['01', '02', '03', '04'], best: { '03': 1, '04': 2 },
      muted: false, started: true,
      daily: { lastDate: '2026-12-06', streak: 2, bestStreak: 2, log: {} },
      practice: { solved: 0, optimal: 0, recent: [] },
    }));
    const save = readSave(store);
    expect(save.version).toBe(SAVE_VERSION);
    // v3 already used the nine-page ids: 03 stays 03, it is NOT the old 03.
    expect(save.levelId).toBe('05');
    expect(save.cleared).toEqual(['01', '02', '03', '04']);
    expect(save.best).toEqual({ '03': 1, '04': 2 });
    expect(save.flawless).toEqual([]);
  });

  it('keeps a flawless list across a round trip and drops forged entries', () => {
    const store = memory();
    const save = recordClearWithPar(emptySave(), '02', 1, true, true);
    writeSave(store, save);
    expect(readSave(store)).toEqual(save);
    store.setItem(SAVE_KEY, JSON.stringify({
      version: SAVE_VERSION, levelId: '02',
      flawless: ['02', '02', 'd20261207', 7, 'nope'],
    }));
    expect(readSave(store).flawless).toEqual(['02']);
  });

  it('leaves a current save untouched: the remap is a one-time migration', () => {
    const store = memory();
    const save = { ...emptySave(), levelId: '04', cleared: ['01', '02', '03', '04'] };
    writeSave(store, save);
    expect(readSave(store)).toEqual(save);
  });

  it('continue accepts a generated page but not an unknown id', () => {
    const ids = LEVEL_IDS;
    expect(saveLevelIsValid({ ...emptySave(), levelId: 'd20261207' }, ids)).toBe(true);
    expect(saveLevelIsValid({ ...emptySave(), levelId: 'p12e' }, ids)).toBe(true);
    expect(saveLevelIsValid({ ...emptySave(), levelId: 'd20261345' }, ids)).toBe(false);
    expect(saveLevelIsValid({ ...emptySave(), levelId: 'p0e' }, ids)).toBe(false);
  });

  it('keeps a write stamp across a round trip and drops a forged one', () => {
    const store = memory();
    writeSave(store, { ...emptySave(), at: 1234 });
    expect(readSave(store).at).toBe(1234);
    // "Unknown" is an honest answer; a far-future stamp would win every future
    // settings tie forever, so it is dropped rather than trusted.
    store.setItem(SAVE_KEY, JSON.stringify({ version: SAVE_VERSION, at: 'soon' }));
    expect(readSave(store).at).toBeUndefined();
    store.setItem(SAVE_KEY, JSON.stringify({ version: SAVE_VERSION, at: 1e15 }));
    expect(readSave(store).at).toBeUndefined();
  });

  it('knows an empty save from one that holds progress', () => {
    expect(hasProgress(emptySave())).toBe(false);
    // A stamped empty save is a deliberate wipe, not a device that never played.
    expect(hasProgress({ ...emptySave(), at: 123 })).toBe(false);
    expect(hasProgress({ ...emptySave(), started: true })).toBe(true);
    expect(hasProgress(recordClear(emptySave(), '01', 1))).toBe(true);
    expect(hasProgress(recordDailyClear(emptySave(), '2026-12-07', 1))).toBe(true);
    expect(hasProgress(recordClear(emptySave(), 'p12e', 1))).toBe(true);
  });
});

describe('progress merge', () => {
  it('unions progress from both devices and keeps the better result', () => {
    const a: SaveData = {
      ...emptySave(), started: true, levelId: '02', cleared: ['01'], best: { '01': 3, '02': 5 },
      flawless: ['01'], at: 100,
    };
    const b: SaveData = {
      ...emptySave(), started: true, levelId: '05', cleared: ['01', '02', '03'],
      best: { '01': 2, '03': 1 }, flawless: ['03'], at: 200,
    };
    const merged = mergeSaves(a, b);
    expect(merged.cleared).toEqual(['01', '02', '03']);
    expect(merged.best).toEqual({ '01': 2, '02': 5, '03': 1 });
    expect(merged.flawless).toEqual(['01', '03']);
    // The device the player is on keeps its own page: a sync must never move
    // the world out from under them.
    expect(merged.levelId).toBe('02');
    expect(merged.at).toBe(200);
    // Pure: neither input is touched.
    expect(a.cleared).toEqual(['01']);
    expect(b.best).toEqual({ '01': 2, '03': 1 });
  });

  it('takes settings from the newer record and never un-retires the guide', () => {
    const old: SaveData = { ...emptySave(), started: true, muted: true, cvd: true, coach: true, at: 100 };
    const fresh: SaveData = { ...emptySave(), started: true, muted: false, cvd: false, coach: false, at: 200 };
    expect(mergeSaves(old, fresh).muted).toBe(false);
    expect(mergeSaves(fresh, old).muted).toBe(false);
    expect(mergeSaves(old, fresh).cvd).toBe(false);
    // Seen on either device means seen: a returning player is not re-taught.
    expect(mergeSaves(old, fresh).coach).toBe(true);
    // A tie keeps the first argument, which is the local device.
    const tieA: SaveData = { ...emptySave(), muted: true, at: 50 };
    const tieB: SaveData = { ...emptySave(), muted: false, at: 50 };
    expect(mergeSaves(tieA, tieB).muted).toBe(true);
    expect(mergeSaves(tieB, tieA).muted).toBe(false);
  });

  it('lets a device that never started adopt the other one\'s page', () => {
    const returning: SaveData = { ...emptySave(), started: true, levelId: '07', cleared: ['01', '02'], at: 10 };
    const merged = mergeSaves(emptySave(), returning);
    expect(merged.started).toBe(true);
    expect(merged.levelId).toBe('07');
    expect(merged.cleared).toEqual(['01', '02']);
  });

  it('keeps the longer streak, the later day and the better log', () => {
    let local = recordDailyClear(emptySave(), '2026-12-07', 4);
    local = recordDailyClear(local, '2026-12-08', 5);
    let other = recordDailyClear(emptySave(), '2026-12-05', 3);
    other = recordDailyClear(other, '2026-12-06', 3);
    other = recordDailyClear(other, '2026-12-07', 2);
    other = recordDailyClear(other, '2026-12-08', 2);
    other = recordDailyClear(other, '2026-12-09', 2);
    const merged = mergeSaves(local, other);
    expect(merged.daily.lastDate).toBe('2026-12-09');
    expect(merged.daily.streak).toBe(5);
    expect(merged.daily.bestStreak).toBe(5);
    expect(merged.daily.log).toEqual({
      '2026-12-05': 3, '2026-12-06': 3, '2026-12-07': 2, '2026-12-08': 2, '2026-12-09': 2,
    });
  });

  it('merges the day\'s practice pages and the tally', () => {
    const day = '2026-12-07';
    const [easy, medium, hard] = practiceTrioIds(day);
    const a = recordClearWithPar(emptySave(), easy, 2, true, false, day);
    let b = recordClearWithPar(emptySave(), medium, 5, false, false, day);
    b = recordClearWithPar(b, hard, 1, true, false, day);
    const merged = mergeSaves(a, b);
    expect(merged.practice.solved).toBe(3);
    expect(merged.practice.optimal).toBe(2);
    // The local device's pages are the most recent, so they keep the tail.
    expect(merged.practice.recent).toEqual([medium, hard, easy]);
    expect(merged.practice.trioDate).toBe(day);
    expect(merged.practice.trioDone).toEqual({ [easy]: 2, [medium]: 5, [hard]: 1 });
  });

  it('merges two stamps and a streak that broke on one device only', () => {
    // Device A: a five-day run that ended. Device B: a fresh one-day run.
    let run = emptySave();
    for (const day of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']) {
      run = recordDailyClear(run, day, 2);
    }
    const later = recordDailyClear(emptySave(), '2026-12-08', 3);
    const merged = mergeSaves(run, later);
    expect(merged.daily.lastDate).toBe('2026-12-08');
    expect(merged.daily.streak).toBe(1);
    // The best run ever is not lost just because the live streak restarted.
    expect(merged.daily.bestStreak).toBe(5);
  });
});
