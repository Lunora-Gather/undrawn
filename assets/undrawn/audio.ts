/**
 * Procedural WebAudio cues for UNDRAWN. No asset files, no network, no engine
 * dependency: every sound is a few short oscillator notes synthesised on the
 * fly. The AudioContext is created lazily on the first cue (which the UI only
 * emits after a real user gesture, satisfying browser autoplay policy) and any
 * failure downgrades the whole module to silence instead of breaking the game.
 */
export type Cue =
  | 'toggle' | 'commit' | 'undo' | 'reset' | 'level'
  | 'conflict' | 'arrive' | 'clear' | 'menu';

interface Note {
  freq: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
  delay?: number;
}

/** Short, quiet, non-looping. A puzzle should never become an arcade. */
const CUES: Record<Cue, Note[]> = {
  toggle: [{ freq: 520, dur: 0.06 }],
  commit: [{ freq: 392, dur: 0.09 }, { freq: 587, dur: 0.13, delay: 0.07 }],
  undo: [{ freq: 520, dur: 0.09 }, { freq: 330, dur: 0.12, delay: 0.06 }],
  reset: [{ freq: 220, dur: 0.16, type: 'triangle' }],
  level: [
    { freq: 392, dur: 0.08 }, { freq: 494, dur: 0.08, delay: 0.06 },
    { freq: 587, dur: 0.14, delay: 0.12 },
  ],
  conflict: [{ freq: 165, dur: 0.18, type: 'square', gain: 0.35 }],
  arrive: [{ freq: 784, dur: 0.10 }],
  clear: [
    { freq: 523, dur: 0.16 }, { freq: 659, dur: 0.16, delay: 0.10 },
    { freq: 784, dur: 0.30, delay: 0.20 },
  ],
  menu: [{ freq: 660, dur: 0.05 }],
};

const MASTER_GAIN = 0.06;

export interface AudioEngine {
  cue(name: Cue): void;
  setMuted(muted: boolean): void;
  readonly muted: boolean;
  /** Freeze the audio clock (platform pause): no cue can sound until resume(). */
  suspend(): void;
  resume(): void;
  dispose(): void;
}

export function createAudio(): AudioEngine {
  let ctx: AudioContext | undefined;
  let master: GainNode | undefined;
  let muted = false;
  let failed = false;
  let suspended = false;

  function ensure(): boolean {
    if (failed || muted) return false;
    if (ctx) {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => { /* autoplay policy */ });
      return true;
    }
    try {
      const legacyCtor = (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      const Ctor = globalThis.AudioContext ?? legacyCtor;
      if (!Ctor) { failed = true; return false; }
      ctx = new Ctor();
      master = ctx.createGain();
      master.gain.value = MASTER_GAIN;
      master.connect(ctx.destination);
      return true;
    } catch {
      failed = true;
      return false;
    }
  }

  return {
    cue(name) {
      if (suspended || !ensure() || !ctx || !master) return;
      const now = ctx.currentTime;
      for (const n of CUES[name]) {
        try {
          const osc = ctx.createOscillator();
          const env = ctx.createGain();
          const t = now + (n.delay ?? 0);
          osc.type = n.type ?? 'sine';
          osc.frequency.setValueAtTime(n.freq, t);
          env.gain.setValueAtTime(0.0001, t);
          env.gain.exponentialRampToValueAtTime(n.gain ?? 1, t + 0.012);
          env.gain.exponentialRampToValueAtTime(0.0001, t + n.dur);
          osc.connect(env);
          env.connect(master);
          osc.start(t);
          osc.stop(t + n.dur + 0.02);
        } catch {
          // A single unsupported node must never take down the puzzle.
        }
      }
    },
    setMuted(value) {
      muted = value;
      if (master) master.gain.value = value ? 0 : MASTER_GAIN;
    },
    get muted() { return muted; },
    suspend() {
      suspended = true;
      // No context yet means nothing is playing; a later cue simply stays silent.
      try { void ctx?.suspend().catch(() => { /* already closed */ }); } catch { /* no context */ }
    },
    resume() {
      suspended = false;
      try { void ctx?.resume().catch(() => { /* autoplay policy */ }); } catch { /* no context */ }
    },
    dispose() {
      try { void ctx?.close().catch(() => { /* already closed */ }); } catch { /* no context */ }
      ctx = undefined;
      master = undefined;
    },
  };
}
