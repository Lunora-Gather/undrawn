import { describe, expect, it } from 'vitest';
import { projectCompass } from '../compass';

describe('camera compass', () => {
  it('tracks the camera basis, including when looking back from underneath an axis', () => {
    const front = projectCompass(0, .25);
    const side = projectCompass(-Math.PI / 2, .25);
    const above = projectCompass(0, 1.45);
    expect([front.view, side.view, above.view]).toEqual(['F', 'S', 'T']);
    expect(front.labels[0].x).toBeGreaterThan(50);
    expect(front.labels[1].y).toBeLessThan(50);
    expect(side.labels[2].x).toBeGreaterThan(50);
    expect(above.labels[2].y).toBeGreaterThan(50);
  });

  it('separates labels throughout a full turn, even on coincident rays', () => {
    let clearance = Infinity;
    let edge = Infinity;
    for (let i = 0; i < 360; i++) {
      for (let j = 0; j <= 40; j++) {
        const { labels } = projectCompass(i * Math.PI / 180, .25 + j * .03);
        for (const [k, a] of labels.entries()) {
          const b = labels[(k + 1) % 3];
          clearance = Math.min(clearance, Math.hypot(a.lx - b.lx, a.ly - b.ly));
          edge = Math.min(edge, a.lx, a.ly, 100 - a.lx, 100 - a.ly);
        }
      }
    }
    expect(clearance).toBeGreaterThanOrEqual(20);
    expect(edge).toBeGreaterThanOrEqual(9.9);
  });
});
