/** Audio must be an optional garnish: no device means no sound, not no game. */
import { describe, it, expect } from 'vitest';
import { createAudio, type Cue } from '../audio';

describe('procedural audio', () => {
  it('degrades to silence without an AudioContext (Node / locked-down browser)', () => {
    const audio = createAudio();
    const cues: Cue[] = [
      'toggle', 'commit', 'undo', 'reset', 'level', 'conflict',
      'arrive', 'clear', 'menu',
    ];
    expect(() => {
      for (const cue of cues) audio.cue(cue);
      audio.setMuted(true);
      for (const cue of cues) audio.cue(cue);
    }).not.toThrow();
    expect(audio.muted).toBe(true);
    audio.setMuted(false);
    expect(audio.muted).toBe(false);
    expect(() => audio.dispose()).not.toThrow();
  });
});
