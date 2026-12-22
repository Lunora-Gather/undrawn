/** Local resume data only contains drawing masks. The engine reconstructs
 * residents, legal worlds and undo snapshots through the normal rules. */
export const MAX_REPLAY = 512;
export const HISTORY_LIMIT = 64;

export interface Checkpoint {
  readonly id: string;
  readonly layout: number;
  readonly writes: readonly number[];
  /** Oldest undoable draft through the current draft, inclusive. */
  readonly drafts: readonly number[];
  readonly hints: number;
}

/** Serialization order differs between the engine and a restored save. */
export function sameCheckpoint(a: Checkpoint | undefined, b: Checkpoint | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.id !== b.id || a.layout !== b.layout || a.hints !== b.hints) return false;
  return a.writes.length === b.writes.length && a.drafts.length === b.drafts.length
    && a.writes.every((mask, i) => mask === b.writes[i])
    && a.drafts.every((mask, i) => mask === b.drafts[i]);
}

export function parseCheckpoint(value: unknown, id: string): Checkpoint | undefined {
  if (!value || typeof value !== 'object') return;
  const { id: savedId, layout, writes, drafts, hints } = value as Record<string, unknown>;
  const uint = (v: unknown): v is number => typeof v === 'number' && v === (v >>> 0);
  const masks = (v: unknown, max: number): v is number[] => {
    if (!Array.isArray(v) || v.length > max) return false;
    for (const n of v) if (!uint(n)) return false;
    return true;
  };
  if (savedId !== id || !uint(layout) || !uint(hints) || !masks(writes, MAX_REPLAY)
    || !masks(drafts, HISTORY_LIMIT + 1) || drafts.length === 0) return;
  return { id, layout, writes: [...writes], drafts: [...drafts], hints };
}
