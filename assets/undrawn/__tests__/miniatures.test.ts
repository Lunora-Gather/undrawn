import { describe, expect, it } from 'vitest';
import {
  DECK_DEPTH, TILE_TOP, makeBoard, makeInlay, makeResident, makeRoute, makeShell, makeTile,
  placeFigures, tileSlot,
} from '../miniatures';
import { residentPose } from '../resident-motion';

describe('tabletop models', () => {
  it('keeps the board and its inset lines inside the true rectangular footprint', () => {
    for (const [w, d] of [[5, 3], [9, 9], [3, 5]]) {
      const box = makeBoard(w, d).aabb!;
      expect([box[0], box[2], box[3], box[5]]).toEqual([-w / 2, -d / 2, w / 2, d / 2]);
      expect(box[1]).toBeCloseTo(-DECK_DEPTH);
    }
  });

  it('shares the walk plane and leaves the preview unpigmented for transparent rendering', () => {
    for (const mesh of [makeTile(true), makeTile(false), makeShell()]) {
      expect(mesh.aabb![0]).toBeGreaterThan(-0.5);
      expect(mesh.aabb![3]).toBeLessThan(0.5);
      expect(mesh.aabb![4]).toBeCloseTo(TILE_TOP, 2);
    }
    expect(makeTile(true).attributes?.color).toBeDefined();
    expect(makeShell().attributes?.color).toBeUndefined();
    expect(makeRoute(true).aabb![3]).toBeGreaterThan(makeInlay('goal', '#D8B17B').aabb![3]);
  });

  it('builds finite meshes with intact normals, nondegenerate faces and outward winding', () => {
    const models = [
      makeBoard(5, 3), makeTile(false), makeTile(true), makeShell(), makeRoute(true), makeRoute(false),
      makeInlay('goal', '#D8B17B'), makeInlay('checkpoint', '#80CFD0'),
      ...(['cat', 'rabbit', 'bear'] as const).flatMap(shape => makeResident(shape, '#C4BDD8').map(part => part.mesh)),
    ];
    for (const mesh of models) {
      const positions = mesh.attributes!.position!;
      const normals = mesh.attributes!.normal!;
      const indices = mesh.indices!;
      if (!(positions instanceof Float32Array) || !(normals instanceof Float32Array)
        || !(indices instanceof Uint16Array || indices instanceof Uint32Array)) {
        throw new Error('The miniature must retain its source vertex and index streams');
      }
      expect(positions.length).toBe(normals.length);
      expect(indices.length % 3).toBe(0);
      let worst = 1;
      for (let i = 0; i < indices.length; i += 3) {
        const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2];
        const u = [0, 1, 2].map(j => positions[b + j] - positions[a + j]);
        const v = [0, 1, 2].map(j => positions[c + j] - positions[a + j]);
        const normal = u.map((_, j) => u[(j + 1) % 3] * v[(j + 2) % 3] - v[(j + 1) % 3] * u[(j + 2) % 3]);
        const dot = normal.reduce((sum, x, j) => sum + x * (normals[a + j] + normals[b + j] + normals[c + j]), 0);
        worst = Math.min(worst, dot / (3 * Math.hypot(...normal)));
      }
      expect(worst).toBeGreaterThan(0.6);
    }
  });

  it('keeps distinct animal silhouettes within one storey, with both feet on the platform', () => {
    const heights = (['cat', 'rabbit', 'bear'] as const).map(shape => {
      const parts = makeResident(shape, '#D8B17B');
      const head = parts.find(p => p.joint === 'head')!;
      const { pitch } = residentPose(shape, null);
      const built = new Set<string>();
      let height = 0;
      for (const { joint, parent, mesh, pos } of parts) {
        if (parent) expect(built.has(parent)).toBe(true);
        expect(built.has(joint)).toBe(false);
        built.add(joint);
        if (joint === 'footL' || joint === 'footR') expect(pos[1] + mesh.aabb![1]).toBeCloseTo(0);
        const xyz = mesh.attributes!.position! as Float32Array;
        for (let i = 0; i < xyz.length; i += 3) {
          const y = xyz[i + 1] + (joint === 'head' ? 0 : pos[1]);
          const z = xyz[i + 2] + pos[2];
          const worldY = parent === 'head' || joint === 'head'
            ? head.pos[1] + y * Math.cos(pitch) - z * Math.sin(pitch) : y;
          height = Math.max(height, worldY);
        }
      }
      expect(height).toBeLessThan(1);
      return height;
    });
    expect(heights[1]).toBeGreaterThan(heights[0]);
    expect(heights[0]).toBeGreaterThan(heights[2]);
  });

  it('separates figures sharing a cell and aligns their feet to the matching seals', () => {
    for (const count of [1, 2, 3]) {
      const figures = placeFigures(Array.from({ length: count }, () => ({ x: 4, y: 2, z: 1 })));
      for (const [i, p] of figures.entries()) {
        const slot = tileSlot(i, count);
        expect(p.x).toBeCloseTo(4 + slot.dx);
        expect(p.z).toBeCloseTo(1 + slot.dz);
        expect(p.scale).toBeCloseTo(slot.scale);
        expect(Math.max(Math.abs(slot.dx), Math.abs(slot.dz)) + 0.31 * p.scale).toBeLessThan(0.46);
        for (const q of figures.slice(i + 1)) {
          expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThan(0.62 * p.scale);
        }
      }
    }
  });

  it('makes room during approach without moving neighbours on another floor', () => {
    const first = { x: 0, y: 1, z: 0 };
    const neighbour = { x: 0, y: 2, z: 0 };
    const [a, b, c] = placeFigures([first, neighbour, { x: 0.4, y: 1, z: 0 }]);
    expect(b).toEqual({ ...neighbour, scale: 1 });
    expect(a.scale).toBeGreaterThan(tileSlot(0, 2).scale);
    expect(a.scale).toBeLessThan(1);
    expect(a.x).toBeLessThan(0);
    expect(c.x).toBeGreaterThan(0.4);
    expect(first.x).toBe(0);
  });
});
