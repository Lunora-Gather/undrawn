/** Portable, explicit save transfer. The browser never uploads these files. */
import { isCampaignLevelId } from '../core/level-id.ts';
import { decodeSave, hasProgress, mergeSaves, SAVE_VERSION, saveLevelIsValid, type SaveData } from './save.ts';

const FORMAT = 'undrawn.backup.v1';
export const BACKUP_LIMIT = 512 * 1024;

export function encodeBackup(save: SaveData): string {
  // Select only known game data, even if the original save predates this build.
  const data = decodeSave(save);
  if (!data) throw new Error('Unsupported save');
  return JSON.stringify({ format: FORMAT, save: data });
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function parseBackup(text: string, levels: readonly string[]): SaveData | undefined {
  if (text.length > BACKUP_LIMIT) return;
  try {
    const { format, save: value } = JSON.parse(text);
    if (format !== FORMAT || value?.version !== SAVE_VERSION || typeof value.levelId !== 'string'
      || typeof value.started !== 'boolean' || !Array.isArray(value.cleared) || !Array.isArray(value.flawless)
      || !record(value.daily) || !record(value.practice) || !record(value.best)
      || !record(value.daily.log) || !Array.isArray(value.practice.recent)) return;
    const save = decodeSave(value);
    if (!save || !hasProgress(save) || !saveLevelIsValid(save, levels) || value.levelId !== save.levelId
      || (value.resume !== undefined && !save.resume)) return;
    // A damaged local save is salvageable. An explicit import, however,
    // should never silently drop a chapter, a result or an unfinished page.
    if (value.cleared.length !== save.cleared.length || value.flawless.length !== save.flawless.length
      || Object.keys(value.best).length !== Object.keys(save.best).length
      || Object.keys(value.daily.log).length !== Object.keys(save.daily.log).length
      || (value.shelved !== undefined && (!Array.isArray(value.shelved) || value.shelved.length !== save.shelved?.length))) return;
    const drafts = save.shelved?.map(entry => entry.id).filter(isCampaignLevelId) ?? [];
    const ids = [...save.cleared, ...save.flawless, ...Object.keys(save.best), ...drafts];
    if (!ids.every(id => levels.includes(id))) return;
    return save;
  } catch {
    return;
  }
}

/** Keep an active draft and device-specific settings. A fresh device resumes the imported attempt. */
export function importProgress(local: SaveData, backup: SaveData, now = Date.now()): SaveData {
  return {
    ...mergeSaves(local, backup),
    muted: local.muted, largeText: local.largeText, cvd: local.cvd,
    at: now,
  };
}
