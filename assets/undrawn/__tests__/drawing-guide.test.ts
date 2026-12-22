import { describe, expect, it } from 'vitest';
import { companionViews, conflictHeadline, conflictTargets, projections, routeTargets } from '../drawing-guide';

function example(): Parameters<typeof conflictTargets>[0] {
  return {
    size: [3, 1, 3],
    views: {
      F: { cells: ['1,0'], editable: ['1,0'] },
      T: { cells: ['1,0', '1,2'], editable: ['1,2'] },
      S: { cells: ['0,0', '2,0'], editable: [] },
    },
    conflicts: ['1,0,2'], protectedVoxels: ['1,0,2'],
    draftCells: [{ view: 'F', a: 1, b: 0, on: true }],
    ineffective: [], fixedVoxels: [], residents: [], previewRemoved: [],
  };
}

describe('drawing navigation without a solver', () => {
  it('uses x,y then x,z then z,y even above ground level', () => {
    expect(projections([2, 1, 4])).toEqual([
      { view: 'F', cell: '2,1' }, { view: 'T', cell: '2,4' }, { view: 'S', cell: '4,1' },
    ]);
  });

  it('only locates editable projections of the reported obstruction or gap', () => {
    const state = example();
    state.views.T.editable.push('1,1');
    const gap = { voxel: '1,0,1', missing: true };
    expect(routeTargets(state, [gap, gap])).toEqual([{ view: 'T', cell: '1,1' }]);
    expect(routeTargets(state, [{ voxel: '1,0,2', missing: false }])).toEqual([
      { view: 'F', cell: '1,0' }, { view: 'T', cell: '1,2' },
    ]);
  });

  it('points to the unseen editable source first and never to a locked cell', () => {
    const state = example();
    expect(conflictHeadline(state)).toContain('保护区');
    expect(conflictTargets(state)).toEqual([{ view: 'T', cell: '1,2' }, { view: 'F', cell: '1,0' }]);
    state.conflicts.push('1,0,0');
    expect(conflictTargets(state)).toHaveLength(2);
    expect(conflictHeadline(state)).toContain('2 处');
  });

  it('only marks the missing projection of a lost support', () => {
    const state = example();
    state.views.F.cells = [];
    state.previewRemoved = ['1,0,2'];
    state.residents = [{ id: 'a', position: [1, 0, 2], arrived: false, color: '#FFD077' }];
    expect(conflictTargets(state)).toEqual([{ view: 'F', cell: '1,0' }]);
    expect(conflictHeadline(state)).toContain('A 脚下');
    state.conflicts = ['1,1,2'];
    expect(conflictHeadline(state)).toContain('挡住居民 A');
  });

  it('names only compatible views and excludes locked cells, protected space and fixed platforms', () => {
    const state = example();
    state.views.T.cells = [];
    state.views.T.editable = ['1,2', '1,1'];
    state.ineffective = ['F:1,0'];
    expect(companionViews(state)).toEqual([]);
    state.views.S.editable = ['1,0'];
    expect(companionViews(state)).toEqual(['T', 'S']);
    state.views.S.cells.push('1,0');
    expect(companionViews(state)).toEqual(['T']);
    state.fixedVoxels.push('1,0,1');
    expect(companionViews(state)).toEqual([]);
    state.fixedVoxels = [];
    state.draftCells[0].on = false;
    expect(companionViews(state)).toEqual([]);
  });
});
