import type { ViewKind } from '../core/types.ts';

interface Direction {
  key: 'x' | 'y' | 'z';
  view: ViewKind;
  /** Projection on the screen in SVG coordinates. */
  dx: number;
  dy: number;
  depth: number;
}

/** Project the same camera basis as the scene. Turning through the back of
 * the board can put e.g. Z and Y on the same ray. In that case keep both
 * directions accurate and put the shorter axis label on the inner ring. */
export function projectCompass(yaw: number, pitch: number) {
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  const sp = Math.sin(pitch), cp = Math.cos(pitch);
  const axes: Direction[] = [
    { key: 'x', view: 'S', dx: cy, dy: sp * sy, depth: Math.abs(cp * sy) },
    { key: 'y', view: 'T', dx: 0, dy: -cp, depth: Math.abs(sp) },
    { key: 'z', view: 'F', dx: -sy, dy: sp * cy, depth: Math.abs(cp * cy) },
  ];
  const nearest = axes.reduce((best, axis) => axis.depth > best.depth ? axis : best);
  const labels = axes.map(({ key, dx, dy, depth }) => {
    const norm = Math.hypot(dx, dy) || 1;
    const x = dx / norm, y = dy / norm;
    const crowded = axes.some(other => {
      if (other.key === key || other.depth > depth || (other.depth === depth && other.key > key)) return false;
      return x * other.dx + y * other.dy > 0.87 * Math.hypot(other.dx, other.dy);
    });
    const radius = crowded ? 19 : 40;
    const tip = Math.min(radius - 7, 33 * Math.max(.28, norm));
    return { key, x: 50 + tip * x, y: 50 + tip * y, lx: 50 + radius * x, ly: 50 + radius * y };
  });
  return { labels, view: nearest.view, alignment: nearest.depth };
}
