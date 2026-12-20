/**
 * The phase quick-reference must come from real level data, not from a hidden
 * level string or a hard-coded y=0. These tests also cross-check every entry
 * against the actual V = F AND T AND S world builder.
 */
import { describe, it, expect } from 'vitest';
import type { LevelData } from '../types';
import { getLevel, LEVELS } from '../levels';
import { levelPhases } from '../phases';
import { GameSession } from '../game-state';
import { key2 } from '../voxel';

/** A synthetic level whose gates live on row y=2, not y=0. */
function yTwoLevel(): LevelData {
  return {
    ...getLevel('01')!,
    id: 'phase-y2',
    size: [7, 4, 7],
    mechanics: ['intersection', 'phase'],
    editable: { F: [[3, 2]], T: [], S: [[5, 2]] },
    fixedOn: { F: [], T: [[3, 5]], S: [] },
    fixed: [],
    protectedCells: [],
    residents: [],
  };
}

describe('explicit mechanic tags', () => {
  it('every level declares unique tags, starting with the invariant', () => {
    for (const level of LEVELS) {
      expect(level.mechanics[0]).toBe('intersection');
      expect(new Set(level.mechanics).size).toBe(level.mechanics.length);
    }
    // One rule-plate point per tag. The AUTHORED ramp (pages 01-09) may only
    // ADD rules, so its plate grows page by page. Pages 10+ are promoted from
    // the generator: they declare exactly the mechanics their own solution
    // uses, which can legitimately be fewer lines than the page before them —
    // showing a rule a level does not use is the bug this test exists to stop.
    const ramp = LEVELS.filter((l) => Number(l.id) <= 9);
    expect(ramp.map((l) => l.mechanics.length)).toEqual([1, 2, 3, 3, 4, 4, 4, 6, 7]);
    for (const level of LEVELS) {
      // Generated phase pages always carry the two rules the tail cannot drop.
      // The authored upper-floor teaching pages are deliberately simpler.
      if (Number(level.id) <= 9 || !level.mechanics.includes('phase')) continue;
      expect(level.mechanics, level.id).toEqual(expect.arrayContaining(['intersection', 'ghost', 'phase']));
    }
  });

  it('objective tags match the real level data instead of a guessed threshold', () => {
    for (const level of LEVELS) {
      const tags = level.mechanics;
      expect(tags.includes('ghost'), level.id).toBe(level.protectedCells.length > 0);
      expect(tags.includes('multi-resident'), level.id).toBe(level.residents.length > 1);
      expect(tags.includes('checkpoint'), level.id)
        .toBe(level.residents.some((r) => r.checkpoints.length > 0));
      // Two matched gate pairs are already a phase puzzle: the gentle first
      // phase page must not be denied the tag that explains it.
      expect(tags.includes('phase'), level.id).toBe(levelPhases(level).length >= 2);
    }
  });
});

describe('levelPhases()', () => {
  it('derives one real phase per bridge on each phase-puzzle level', () => {
    for (const [id, count] of [['06', 2], ['07', 3], ['08', 4], ['09', 4]] as const) {
      const level = getLevel(id)!;
      const phases = levelPhases(level);
      expect(phases, id).toHaveLength(count);
      const tOn = new Set(level.fixedOn.T.map(([x, z]) => key2(x, z)));
      for (const p of phases) {
        expect(tOn.has(key2(p.f, p.s)), `${id} ${p.at}`).toBe(true);
        expect(level.protectedCells.some(([x, y, z]) => `${x},${y},${z}` === p.at)).toBe(false);
      }
    }
    expect(levelPhases(getLevel('01')!)).toEqual([]);
    expect(levelPhases(getLevel('02')!)).toEqual([]);
    // L03 has one fixed-T bridge intersection. It is a single bridge, not a
    // two-phase puzzle, so the rule plate correctly omits the phase tag.
    expect(levelPhases(getLevel('03')!)).toHaveLength(1);
    expect(levelPhases(getLevel('04')!)).toEqual([]);
    // L05 has one T-on intersection but it is protected, so it is not a phase.
    expect(levelPhases(getLevel('05')!)).toEqual([]);
  });

  it('cross-checks each phase against the real world maths', () => {
    for (const id of ['06', '07', '08', '09']) {
      for (const p of levelPhases(getLevel(id)!)) {
        const s = new GameSession(id);
        expect(s.setPixel('F', [p.f, p.y], true), `${id} F gate`).toBe(true);
        expect(s.setPixel('S', [p.s, p.y], true), `${id} S gate`).toBe(true);
        const world = s.previewWorld();
        expect(world.dynamic.has(p.at), `${id} ${p.at}`).toBe(true);
      }
    }
  });

  it('reads the gate row from level data instead of writing y=0', () => {
    expect(levelPhases(yTwoLevel())).toEqual([{ f: 3, s: 5, y: 2, at: '3,2,5' }]);
  });

  it('rejects candidates that are protected, fixed or inside a resident body', () => {
    const base = yTwoLevel();
    expect(levelPhases({ ...base, protectedCells: [[3, 2, 5]] })).toEqual([]);
    expect(levelPhases({ ...base, fixed: [[3, 2, 5]] })).toEqual([]);
    expect(levelPhases({
      ...base,
      residents: [{
        id: 'a', color: '#D8B17B', start: [3, 1, 5], goal: [3, 1, 5], checkpoints: [],
      }],
    })).toEqual([]);
    // A mismatched row must NOT be paired: F(3,2) and S(5,0) describe
    // different world rows even though T(3,5) is on.
    expect(levelPhases({ ...base, editable: { F: [[3, 2]], T: [], S: [[5, 0]] } })).toEqual([]);
  });
});
