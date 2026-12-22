import { controlledLine, key2, key3, parseKey3 } from '../core/voxel.ts';
import type { ViewKind } from '../core/types.ts';
import type { EngineToUi, LevelStatic } from './protocol.ts';

type GuideState = Pick<EngineToUi, 'residents' | 'conflicts' | 'previewRemoved' | 'ineffective' | 'draftCells'>
  & Pick<LevelStatic, 'size' | 'protectedVoxels' | 'fixedVoxels'>
  & { views: Record<ViewKind, { cells: string[]; editable: string[] }> };

export type DrawingTarget = { view: ViewKind; cell?: string };

export function projections([x, y, z]: readonly [number, number, number]) {
  return [
    { view: 'F', cell: key2(x, y) },
    { view: 'T', cell: key2(x, z) },
    { view: 'S', cell: key2(z, y) },
  ] as const;
}

/** A block over a resident must go away. A missing support must come
 * back. In the second case the still-lit projections did nothing wrong. */
export function routeTargets(state: GuideState, gaps: EngineToUi['routeGaps']): DrawingTarget[] {
  const targets = new Map<string, DrawingTarget>();
  for (const { voxel, missing } of gaps) {
    for (const { view, cell } of projections(parseKey3(voxel))) {
      const sheet = state.views[view];
      if (!sheet.editable.includes(cell) || sheet.cells.includes(cell) === missing) continue;
      targets.set(view + ':' + cell, { view, cell });
    }
  }
  return [...targets.values()];
}

export function conflictTargets(state: GuideState): DrawingTarget[] {
  const targets = routeTargets(state, state.conflicts.map(voxel => ({
    voxel, missing: state.previewRemoved.includes(voxel),
  })));
  // First show what the player couldn't see when making the last stroke.
  const edits = new Set(state.draftCells.map(c => c.view + ':' + key2(c.a, c.b)));
  const edited = (t: DrawingTarget) => Number(edits.has(t.view + ':' + t.cell));
  return targets.sort((a, b) => edited(a) - edited(b));
}

export function conflictHeadline(state: GuideState): string {
  const voxels = new Set(state.conflicts);
  if (voxels.size > 1) return `有 ${voxels.size} 处冲突，检查红框格`;
  for (const { id, position: [x, y, z] } of state.residents) {
    if (voxels.has(key3(x, y, z))) return `要保留居民 ${id.toUpperCase()} 脚下的方块`;
    if (voxels.has(key3(x, y + 1, z))) return `方块会挡住居民 ${id.toUpperCase()}`;
  }
  return '保护区里不能放方块';
}

/** If a stroke changed no blocks, report just the drawings with which it
 * can intersect. Never use a solution or point to a particular answer.
 * A line through a locked-off cell, protected space, existing platform or
 * a resident's body cannot produce a new playable block. */
export function companionViews(state: GuideState): ViewKind[] {
  const forbidden = new Set([...state.protectedVoxels, ...state.fixedVoxels]);
  for (const { position: [x, y, z] } of state.residents) forbidden.add(key3(x, y + 1, z));
  const result = new Set<ViewKind>();
  for (const { view, a, b, on } of state.draftCells) {
    if (!on || !state.ineffective.includes(view + ':' + key2(a, b))) continue;
    for (const pos of controlledLine(view, [a, b], state.size)) {
      if (forbidden.has(key3(...pos))) continue;
      const missing = projections(pos).filter(p => !state.views[p.view].cells.includes(p.cell));
      if (missing.some(p => !state.views[p.view].editable.includes(p.cell))) continue;
      for (const p of missing) result.add(p.view);
    }
  }
  return [...result];
}
