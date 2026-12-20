/**
 * The one place UNDRAWN touches the platform.
 *
 * Everything else in the game talks to these few functions, so a build that
 * runs without a host (the engine's own dev server, a bare `vite` preview)
 * keeps working through the SDK's stub instead of failing at import time, and
 * a platform call that fails can never take the puzzle down with it.
 *
 * Two rules the host imposes, both learned the hard way:
 *  - `studio.log('error', ...)` is reported as a RUNTIME error and fails the
 *    required "no runtime error logs" check. The game therefore only ever
 *    logs debug / info / warn; a real error is left to surface on its own
 *    (the host already captures console.error, window errors and rejections).
 *  - Cloud storage is only used for a real platform account. Without one the
 *    SDK's stub would happily write a second copy into localStorage, which
 *    looks like a sync but is not one — so the menu says "本地存档" instead.
 */
import { game, storage, studio, user } from 'zaohua-platform-sdk';
import { SAVE_KEY, SAVE_VERSION, readSave, type SaveData } from './save.ts';

/** What the SDK's hostless stub answers with when nobody is signed in. */
const ANONYMOUS = 'anonymous';

export interface PlatformUser {
  id: string;
  name: string;
}

/** Never 'error': see the header. */
export type LogLevel = 'debug' | 'info' | 'warn';

export function log(level: LogLevel, message: string, detail?: Record<string, unknown>): void {
  try {
    studio.log(level, message, detail);
  } catch {
    // A log that throws (no host, SDK not initialized) must stay silent.
  }
}

/** The signed-in platform player, or null when there is no account. */
export async function currentUser(): Promise<PlatformUser | null> {
  try {
    const current = await user.getCurrent();
    if (!current || typeof current.id !== 'string' || current.id === ANONYMOUS) return null;
    return { id: current.id, name: typeof current.name === 'string' ? current.name.trim() : '' };
  } catch {
    return null;
  }
}

export type CloudRead = { ok: true; value: unknown } | { ok: false };

/** Raw cloud value; `ok: false` means the cloud could not be reached at all. */
export async function cloudRead(): Promise<CloudRead> {
  try {
    return { ok: true, value: await storage.get(SAVE_KEY) };
  } catch (error) {
    log('warn', 'undrawn.cloud.read_failed', { reason: describe(error) });
    return { ok: false };
  }
}

export async function cloudWrite(save: SaveData): Promise<boolean> {
  try {
    const { cloudReset, resume, ...snapshot } = save;
    await storage.set(SAVE_KEY, snapshot);
    return true;
  } catch (error) {
    log('warn', 'undrawn.cloud.write_failed', { reason: describe(error) });
    return false;
  }
}

/**
 * Turn a cloud value into a usable save, or null when there is nothing to
 * read. A record this build cannot understand is ALSO null: the caller then
 * leaves the cloud copy alone instead of overwriting a newer save written by a
 * build that knows more than this one.
 */
export function parseCloudSave(value: unknown): SaveData | null {
  if (value === null || value === undefined) return null;
  let data: unknown = value;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const version = (data as { version?: unknown }).version;
  if (version !== 1 && version !== 2 && version !== 3 && version !== SAVE_VERSION) return null;
  // The same defensive reader the local save goes through: one migration path.
  return readSave({
    getItem: () => JSON.stringify(data),
    setItem: () => { /* read-only adapter */ },
    removeItem: () => { /* read-only adapter */ },
  });
}

/** Tell the host the game is playable. Called once, after the first render. */
export function reportPlayable(): void {
  try {
    game.loaded();
  } catch {
    // Not under a host, or the capability was never declared: nothing to say.
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 200);
  return typeof error === 'string' ? error.slice(0, 200) : 'unknown';
}

/**
 * Pause seam shared with the non-Pack platform entry. That entry registers the
 * lifecycle adapter BEFORE the engine bundle loads, so the adapter has to
 * reach the game through one object both sides can see. `apply` is installed
 * by the UI once it can really pause, and cleared when it is disposed.
 */
export interface PlatformBridge {
  paused: boolean;
  apply: ((paused: boolean) => void) | null;
}

declare global {
  interface Window {
    __undrawnPlatform?: PlatformBridge;
  }
}

/**
 * The bridge, created on demand: under the engine's own dev host the platform
 * entry never runs, and the game still has to be able to pause itself.
 */
export function platformBridge(): PlatformBridge {
  if (typeof window === 'undefined') return { paused: false, apply: null };
  const existing = window.__undrawnPlatform;
  if (existing) return existing;
  const created: PlatformBridge = { paused: false, apply: null };
  window.__undrawnPlatform = created;
  return created;
}
