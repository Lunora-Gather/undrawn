/**
 * Simulated players: the only evidence about difficulty this build has.
 *
 * These assertions are deliberately about properties that must HOLD, not about
 * the exact numbers: a page may become harder or easier, but the hint the game
 * offers must always be a rewrite it accepts, no page may be able to strand a
 * resident for good, and the campaign must not quietly lose its teaching ramp.
 */
import { describe, it, expect } from 'vitest';
import { analyze, findTraps, legalRewrites, runGreedy, runHint, runRandom, scoreOf } from '../bot';
import { mulberry32 } from '../generator';
import { GameSession } from '../game-state';
import { LEVELS } from '../levels';

describe('simulated players', () => {
  it('the hint bot clears every campaign page in exactly minWrites', () => {
    for (const level of LEVELS) {
      const run = runHint(level.id);
      expect(run.solved, `${level.id} ${level.title}: the hint path did not finish`).toBe(true);
      expect(run.writes, `${level.id} ${level.title}: the hint path is not optimal`).toBe(level.minWrites);
    }
  });

  it('no campaign page can strand a resident for good', () => {
    for (const level of LEVELS) {
      const traps = findTraps(level.id);
      expect(traps.traps, `${level.id} ${level.title} strands the player on ${traps.traps} opening moves`)
        .toBe(0);
    }
  });

  it('the opening pages are solvable by looking one step ahead', () => {
    // The first three pages teach the intersection rule; a player who has just
    // learned it must be able to finish them without planning ahead.
    for (const level of LEVELS.slice(0, 3)) {
      const run = runGreedy(level.id, 3);
      expect(run.solved, `${level.id} ${level.title}: one-step-ahead reasoning gets stuck`).toBe(true);
    }
  });

  it('a rewrite the game refuses is never offered to a bot', () => {
    // Level 02's lesson: opening F(1,0) alone drops a voxel into protected
    // space, so the one-pixel rewrite is illegal and the two-pixel one is not.
    const session = new GameSession('02');
    const singles = legalRewrites(session, 1);
    expect(singles.some((r) => r[0].view === 'F' && r[0].at[0] === 1 && r[0].at[1] === 0)).toBe(false);
    const pairs = legalRewrites(session, 2);
    expect(pairs.some((r) => r.length === 2)).toBe(true);
  });

  it('the random bot is deterministic for a seed', () => {
    const a = runRandom('04', mulberry32(7), 12);
    const b = runRandom('04', mulberry32(7), 12);
    expect(a).toEqual(b);
  });

  it('analyze is deterministic and reports the solver par', () => {
    const a = analyze('04', { trials: 20, seed: 11 });
    const b = analyze('04', { trials: 20, seed: 11 });
    expect(a).toEqual(b);
    expect(a.minWrites).toBe(2);
  });

  it('scoreOf rewards progress a player can see', () => {
    // A resident whose walkable ground reaches further towards the goal must
    // score better than one cut off at the same spot, or a half-built bridge
    // looks exactly like no bridge.
    const level = LEVELS[0];
    const runtime = { id: 'a', position: [0, 0, 0] as const, checkpointIndex: 0, arrived: false };
    const near = new Set(['0,0,0', '1,0,0', '2,0,0']);
    const far = new Set(['0,0,0']);
    expect(scoreOf(level, [runtime], near)).toBeGreaterThan(scoreOf(level, [runtime], far));
  });
});
