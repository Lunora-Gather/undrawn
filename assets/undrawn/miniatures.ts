/** Y-up tabletop pieces. Dimensions are in puzzle cells. Vertex pigments keep
 * the details on each articulated part together in a single draw. */
import { createMeshBuilder } from '@forgeax/engine/geometry';

type V3 = [number, number, number];
type Profile = [radius: number, y: number, pigment: V3][];
export type Figure = 'cat' | 'rabbit' | 'bear';
export type Inlay = 'goal' | 'checkpoint';

const white: V3 = [1, 1, 1];
const ink: V3 = [0.009, 0.016, 0.039];
const bronze: V3 = [0.27, 0.116, 0.032];
const gold: V3 = [0.93, 0.55, 0.17];
const pearl: V3 = [1, 0.88, 0.65];
const enamel: Record<string, V3> = {
  '#D8B17B': [0.89, 0.315, 0.032],
  '#80CFD0': [0.013, 0.43, 0.49],
  '#C4BDD8': [0.33, 0.17, 0.69],
  '#D55E00': [0.79, 0.12, 0.006],
  '#0072B2': [0.008, 0.145, 0.51],
  '#009E73': [0.005, 0.32, 0.142],
};
const tint = ([r, g, b]: V3, k: number): V3 => [r * k, g * k, b * k];
const unit = (x: number, y: number, z: number): V3 => {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
};

interface Form {
  segments?: number;
  /** Offset the four quadrants of a lathe to make a rounded rectangle.
   * The profile radius becomes its corner radius. */
  corners?: [number, number];
  origin?: V3;
  axis?: number;
  lean?: number;
  stretch?: V3;
  smooth?: boolean;
}

class Sculpture {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  private vertex(p: V3, n: V3, c: V3): number {
    this.positions.push(...p);
    this.normals.push(...n);
    this.colors.push(...c, 1);
    return this.positions.length / 3 - 1;
  }

  /** Sweep adjacent profile segments independently, preserving sharp edges
   * between bands. A centre at either end closes that cap with a fan. */
  turn(profile: Profile, form: Form = {}): void {
    const { corners, segments = 32, origin = [0, 0, 0], stretch = [1, 1, 1], axis = 0 } = form;
    const [sx, sy, sz] = stretch;
    const lean = form.lean ?? 0;
    const c = Math.cos(axis), s = Math.sin(axis);
    const rotate = (x: number, y: number, z: number): V3 => [x, y * c - z * s, y * s + z * c];
    const count = corners ? segments + 4 : segments;
    const ring = Array.from({ length: count }, (_, i) => {
      const quadrant = Math.floor(i * 4 / count);
      const angle = (i - (corners ? quadrant : 0)) * 2 * Math.PI / segments;
      const x = Math.sin(angle), z = Math.cos(angle);
      const dx = corners ? (quadrant < 2 ? 1 : -1) * corners[0] : 0;
      const dz = corners ? (quadrant === 0 || quadrant === 3 ? 1 : -1) * corners[1] : 0;
      return { x, z, dx, dz };
    });
    for (let row = 1; row < profile.length; row += 1) {
      const lo = profile[row - 1], hi = profile[row];
      if (lo[0] === hi[0] && lo[1] === hi[1]) continue; // hard colour seam
      const bands = [lo, hi].map(([radius, y, pigment], end) => {
        const a = form.smooth ? profile[Math.max(0, row + end - 2)] : lo;
        const b = form.smooth ? profile[Math.min(profile.length - 1, row + end)] : hi;
        const radial = b[1] - a[1], up = a[0] - b[0];
        if (!radius) {
          const p = rotate(lean * y * sy, y * sy, 0);
          return [this.vertex([p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]],
            rotate(0, Math.sign(up), 0), pigment)];
        }
        return ring.map(({ x, z, dx, dz }) => {
          const p = rotate((dx + x * radius) * sx + lean * y * sy, y * sy, (dz + z * radius) * sz);
          const n = rotate(...unit(x * radial / sx, up / sy - lean * x * radial / sx, z * radial / sz));
          return this.vertex([p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]], n, pigment);
        });
      });
      const [a, b] = bands;
      for (let i = 0; i < count; i += 1) {
        const j = (i + 1) % count;
        if (a.length > 1) this.indices.push(a[i], a[j], b[i] ?? b[0]);
        if (b.length > 1) this.indices.push(a[j] ?? a[0], b[j], b[i]);
      }
    }
  }

  bead(origin: V3, stretch: V3, pigment: V3, axis = 0, segments = 16): void {
    const rows = segments / 2;
    const profile: Profile = [];
    for (let j = 0; j <= rows; j += 1) {
      const angle = Math.PI * j / rows;
      profile.push([j === rows ? 0 : Math.sin(angle), -Math.cos(angle), pigment]);
    }
    this.turn(profile, { origin, axis, stretch, smooth: true, segments });
  }

  /** Flat, flush inlays on upward-facing surfaces, wound from +Z toward +X. */
  inlay(y: number, pigment: V3, outline: [number, number][]): void {
    const ids = outline.map(([x, z]) => this.vertex([x, y, z], [0, 1, 0], pigment));
    const x = outline.reduce((v, p) => v + p[0], 0) / outline.length;
    const z = outline.reduce((v, p) => v + p[1], 0) / outline.length;
    const centre = this.vertex([x, y, z], [0, 1, 0], pigment);
    for (let i = 0; i < ids.length; i += 1) this.indices.push(centre, ids[i], ids[(i + 1) % ids.length]);
  }

  /** Bend an upright tube along a circular arc in the XY plane. Each
   * cross-section and its normals rotate together about the same tangent. */
  curl(radius: number, angle: number): void {
    for (let i = 0; i < this.positions.length; i += 3) {
      const t = angle - this.positions[i + 1] / radius;
      const c = Math.cos(t), s = Math.sin(t);
      const r = radius + this.positions[i];
      this.positions[i] = c * r - radius * Math.cos(angle);
      this.positions[i + 1] = radius * Math.sin(angle) - s * r;
      const nx = this.normals[i], ny = this.normals[i + 1];
      this.normals[i] = c * nx + s * ny;
      this.normals[i + 1] = c * ny - s * nx;
    }
  }

  build(colored = true, pivot?: V3) {
    if (pivot) {
      for (let i = 0; i < this.positions.length; i += 1) this.positions[i] -= pivot[i % 3];
    }
    return createMeshBuilder({
      attributes: {
        position: new Float32Array(this.positions), normal: new Float32Array(this.normals),
        ...(colored ? { color: new Float32Array(this.colors) } : {}),
      },
      indices: this.indices,
    }).build().unwrap();
  }
}

export const DECK_DEPTH = 0.27;
export const TILE_TOP = 0.48;

/** The board is made at its actual aspect ratio. Rail radii, brass fillets
 * and the grid therefore stay the same width from a 3×1 to a 7×7 level. */
export function makeBoard(width: number, depth: number) {
  const body = new Sculpture();
  const x = width / 2, z = depth / 2;
  const night: V3 = [0.022, 0.041, 0.083];
  const slate: V3 = [0.052, 0.096, 0.146];
  const line: V3 = [0.125, 0.202, 0.252];
  body.turn([
    [0, -DECK_DEPTH, ink], [0.20, -DECK_DEPTH, ink],
    [0.27, -0.22, night], [0.27, -0.18, night],
    [0.29, -0.166, ink], [0.29, -0.141, night],
    [0.30, -0.13, night], [0.30, -0.025, night],
    [0.28, 0, slate], [0.245, 0, night],
    [0.245, 0, bronze], [0.211, 0, gold],
    [0.211, 0, night], [0.18, 0, slate], [0, 0, slate],
  ], { corners: [x - 0.30, z - 0.30] });
  // Grid stops before the edge. Short brass ticks register the cell lines.
  const stroke = (cx: number, cz: number, dx: number, dz: number, pigment: V3) =>
    body.inlay(0.003, pigment, [[cx - dx, cz + dz], [cx + dx, cz + dz],
      [cx + dx, cz - dz], [cx - dx, cz - dz]]);
  for (let i = 1; i < width; i += 1) {
    stroke(i - x, 0, 0.013, z - 0.26, line);
    for (const side of [-1, 1]) stroke(i - x, side * (z - 0.18), 0.014, 0.06, gold);
  }
  for (let i = 1; i < depth; i += 1) {
    stroke(0, i - z, x - 0.26, 0.013, line);
    for (const side of [-1, 1]) stroke(side * (x - 0.18), i - z, 0.06, 0.014, gold);
  }
  for (const a of [-1, 1]) for (const b of [-1, 1]) {
    const cx = a * (x - 0.28), cz = b * (z - 0.28);
    body.inlay(0.003, gold, [[cx, cz + 0.09], [cx + 0.09, cz], [cx, cz - 0.09], [cx - 0.09, cz]]);
  }
  return body.build();
}

/** Smooth, single-wall preview. Keep the translucent pass free of lid
 * grooves, inset triangles and the opaque mesh's colour attribute. */
export function makeShell() {
  const body = new Sculpture();
  body.turn([[0, -0.49, white], [0.068, -0.49, white], [0.104, -0.456, white],
    [0.104, 0.446, white], [0.09, 0.467, white], [0.065, TILE_TOP, white],
    [0, TILE_TOP, white]], { corners: [0.36, 0.36], segments: 16 });
  return body.build(false);
}

/** The top is invariant for both materials, so a walker crosses a new
 * bridge without levitating. The base, reveal and lid are a single skin. */
export function makeTile(bridge: boolean) {
  const body = new Sculpture();
  const foot: V3 = [0.43, 0.46, 0.55];
  const wall: V3 = [0.79, 0.81, 0.88];
  const recess: V3 = [0.35, 0.40, 0.51];
  body.turn([
    [0, -0.50, foot], [0.050, -0.50, foot], [0.084, -0.463, foot],
    [0.084, -0.426, wall], [0.101, -0.414, wall], [0.111, -0.388, wall],
    [0.111, 0.306, white], [0.104, 0.325, wall], [0.092, 0.332, recess],
    [0.092, 0.351, recess], [0.107, 0.356, wall], [0.118, 0.37, white],
    [0.118, 0.434, white], [0.111, 0.456, white], [0.094, 0.474, white],
    [0.076, TILE_TOP, white], [0, TILE_TOP, white],
  ], { corners: bridge ? [0.342, 0.342] : [0.365, 0.365], segments: 20 });
  if (bridge) {
    const edge = 0.33;
    for (const i of [-1, 1]) for (const j of [-1, 1]) {
      const corner: [number, number][] = [
        [i * edge, j * edge], [i * (edge - 0.115), j * edge], [i * edge, j * (edge - 0.115)],
      ];
      body.inlay(TILE_TOP + 0.003, [1, 1.65, 1.6], i * j > 0 ? corner.reverse() : corner);
    }
  }
  return body.build();
}

/** A colour-matched seal for the final destination. The next checkpoint
 * is a smaller hollow diamond so both instructions are legible overhead. */
export function makeInlay(kind: Inlay, color: string) {
  const body = new Sculpture();
  const glaze = enamel[color] ?? gold;
  const rim = tint(glaze, 0.38);
  if (kind === 'goal') {
    body.turn([
      [0, 0, rim], [0.343, 0, rim], [0.343, 0.009, rim],
      [0.321, 0.021, glaze], [0.287, 0.021, glaze],
      [0.276, 0.019, pearl], [0.255, 0.019, pearl],
      [0.249, 0.019, rim], [0, 0.019, tint(glaze, 0.80)],
    ], { segments: 40 });
    body.inlay(0.023, [1.5, 1.38, 1.15], Array.from({ length: 8 }, (_, i) => {
      const r = i % 2 ? 0.068 : 0.223;
      return [Math.sin(i * Math.PI / 4) * r, Math.cos(i * Math.PI / 4) * r];
    }));
  } else {
    body.turn([[0.29, 0, rim], [0.29, 0.012, rim], [0.26, 0.024, glaze],
      [0.145, 0.024, glaze], [0.133, 0.008, rim], [0.133, 0, rim]], { segments: 4 });
  }
  return body.build();
}

export type Joint = 'body' | 'head' | 'eyes' | 'tail' | 'earL' | 'earR' | 'pawL' | 'pawR' | 'footL' | 'footR';

/** Body parts use the floor as their reference. Facial parts use the centre
 * of the skull in a level +Z-facing frame. The head joint controls gaze. */
export function makeResident(shape: Figure, color: string) {
  const body = new Sculpture(), head = new Sculpture(), eyes = new Sculpture(), tail = new Sculpture();
  const ears = [new Sculpture(), new Sculpture()];
  const paws = [new Sculpture(), new Sculpture()];
  const feet = [new Sculpture(), new Sculpture()];
  const coat = enamel[color] ?? gold;
  const cream: V3 = [1, 0.90, 0.71];
  const milk: V3 = [1, 0.97, 0.90];
  const nose: V3 = [0.078, 0.023, 0.026];
  const pink: V3 = [0.96, 0.30, 0.24];
  const cat = shape === 'cat', rabbit = shape === 'rabbit';
  const fur: V3 = cat ? [1, 0.49, 0.112] : rabbit ? [0.94, 0.946, 0.89] : [0.49, 0.222, 0.087];
  const tip: V3 = cat ? [0.58, 0.16, 0.036] : tint(fur, 0.53);
  const shadow = tint(coat, 0.51);

  // Small slippers, a flared cape, a rolled scarf and a brass clasp.
  for (const side of [-1, 1]) {
    feet[side < 0 ? 0 : 1].bead([0.087 * side, 0.047, 0.068], [0.079, 0.047, 0.106], tip);
  }
  body.turn([[0, 0.058, shadow], [0.159, 0.058, shadow], [0.181, 0.071, shadow],
    [0.188, 0.104, coat], [0.180, 0.174, coat], [0.145, 0.246, coat],
    [0.107, 0.289, shadow], [0, 0.289, shadow]], { smooth: true });
  for (const side of [-1, 1]) {
    const paw = paws[side < 0 ? 0 : 1];
    paw.bead([0.153 * side, 0.159, 0.104], [0.057, 0.072, 0.061], fur);
    paw.bead([0.136 * side, 0.131, 0.144], [0.049, 0.049, 0.040], cream);
  }
  body.turn([[0.117, 0.211, shadow], [0.19, 0.226, shadow], [0.204, 0.253, coat],
    [0.198, 0.286, coat], [0.165, 0.308, coat], [0.106, 0.308, shadow]], { smooth: true });
  body.bead([-0.098, 0.207, 0.178], [0.055, 0.101, 0.025], coat, -0.23);
  body.bead([0, 0.222, 0.204], [0.036, 0.039, 0.023], gold);
  if (rabbit) {
    tail.bead([0, 0.134, -0.197], [0.089, 0.085, 0.084], milk);
  } else if (cat) {
    // A rising, cream-tipped hook visible from the high playing camera.
    tail.turn([[0, 0, tip], [0.048, 0.037, tip], [0.053, 0.081, fur], [0.054, 0.124, fur],
      [0.054, 0.15, tip], [0.055, 0.185, tip], [0.055, 0.195, fur], [0.055, 0.233, fur],
      [0.056, 0.246, tip], [0.056, 0.274, tip], [0.055, 0.286, fur], [0.054, 0.325, fur],
      [0.053, 0.334, cream], [0.052, 0.365, cream], [0.043, 0.397, cream],
      [0.029, 0.412, cream], [0, 0.42, cream]], { smooth: true, segments: 16 });
    tail.curl(0.195, 2.04);
  }

  const detail = (x: number, y: number, z: number, radii: V3, pigment: V3, n = 12) =>
    head.bead([x, y, z], radii, pigment, 0, n);
  const face: Profile = [
    [0, -0.242, cream], [0.128, -0.227, cat ? cream : fur],
    [0.220, -0.182, cat ? cream : fur], [0.278, -0.108, cat ? [1, 0.81, 0.52] : fur],
    [0.295, -0.035, fur], [0.283, 0.056, fur], [0.249, 0.14, fur],
    [0.182, 0.196, fur], [0.108, 0.221, fur], [0, 0.23, fur],
  ];
  head.turn(face, { stretch: [1, 1, 0.89], smooth: true });
  for (const side of [-1, 1]) {
    const earMesh = ears[side < 0 ? 0 : 1];
    if (cat) {
      // Broad at the base, softly pointed at the tip, with a pink inset.
      const ear: Profile = [[0, 0, tip], [0.119, 0.043, fur], [0.111, 0.102, fur],
        [0.044, 0.226, fur], [0.025, 0.25, fur], [0, 0.258, fur]];
      const form = { lean: side * 0.33, segments: 20, smooth: true };
      earMesh.turn(ear, { ...form, origin: [side * 0.145, 0.084, -0.021], stretch: [1, 1, 0.68] });
      earMesh.turn([[0, 0, pink], [0.046, 0.013, pink], [0.065, 0.038, pink], [0.024, 0.123, pink], [0, 0.143, pink]],
        { ...form, origin: [side * 0.171, 0.155, 0.042], stretch: [1, 1, 0.36] });
      head.bead([0.057 * side, 0.151, 0.199], [0.015, 0.043, 0.016], tip, -0.72);
    } else if (rabbit) {
      const form = { lean: side * 0.25, segments: 20, smooth: true };
      earMesh.turn([[0, 0, fur], [0.066, 0.06, fur], [0.08, 0.215, fur],
        [0.07, 0.307, fur], [0.045, 0.35, fur], [0, 0.368, fur]],
      { ...form, origin: [side * 0.086, 0.138, -0.013], stretch: [1, 0.80, 0.83] });
      earMesh.turn([[0, 0, pink], [0.036, 0.063, pink], [0.040, 0.179, pink],
        [0.027, 0.235, pink], [0, 0.255, pink]],
      { ...form, origin: [side * 0.098, 0.185, 0.042], stretch: [1, 0.80, 0.51] });
    } else {
      earMesh.bead([0.214 * side, 0.155, -0.018], [0.111, 0.108, 0.082], fur, 0, 20);
      earMesh.bead([0.214 * side, 0.155, 0.033], [0.075, 0.073, 0.045], tip);
    }
    // Set the eyes near the widest latitude of the face. The upper
    // camera can still see them with the muzzle pointing forward.
    eyes.bead([0.105 * side, 0.009, 0.238], [0.037, 0.048, 0.026], [0.018, 0.008, 0.014], 0, 16);
    eyes.bead([0.105 * side - 0.009, 0.020, 0.262], [0.011, 0.012, 0.006], [1.5, 1.38, 1.2], 0, 8);
    detail(0.166 * side, -0.051, 0.215, [0.042, 0.022, 0.018], pink);
  }
  if (cat) {
    head.bead([0, 0.145, 0.211], [0.018, 0.056, 0.016], tip, -0.72);
  }
  if (!cat) {
    // A matching ribbon at the ear stays visible above the cloak in high views.
    const x = rabbit ? 0.143 : 0.196;
    const y = rabbit ? 0.18 : 0.151;
    ears[1].bead([x, y, 0.083], [0.043, 0.033, 0.066], shadow);
    for (const side of [-1, 1]) {
      ears[1].bead([x + side * 0.049, y + side * 0.009, 0.131], [0.047, 0.051, 0.026], coat);
    }
    ears[1].bead([x, y, 0.143], [0.030, 0.031, 0.024], shadow);
  }
  // Two cheek pads and a small tapered nose form a sculpted muzzle.
  for (const side of [-1, 1]) {
    detail(0.033 * side, -0.071, 0.258, [0.058, 0.050, 0.034], rabbit ? milk : cream);
    detail(0.021 * side, -0.081, 0.290, [0.021, 0.008, 0.008], nose, 16);
  }
  head.turn([[0, -0.027, nose], [0.025, -0.006, nose], [0.031, 0.009, nose],
    [0.021, 0.017, nose], [0, 0.018, nose]],
  { origin: [0, -0.048, 0.289], stretch: [1, 1, 0.75], smooth: true, segments: 16 });

  const earX = cat ? 0.145 : rabbit ? 0.086 : 0.17;
  const part = (joint: Joint, parent: 'body' | 'head' | null, model: Sculpture, pos: V3, pivot = pos) =>
    ({ joint, parent, pos, mesh: model.build(true, pivot) });
  // Parents precede their children so each rig can be instantiated in one pass.
  const parts = [
    part('body', null, body, [0, 0, 0]),
    part('head', 'body', head, [0, 0.53, 0], [0, 0, 0]),
    part('eyes', 'head', eyes, [0, 0.009, 0.238]),
    part('earL', 'head', ears[0], [-earX, 0.13, 0]),
    part('earR', 'head', ears[1], [earX, 0.13, 0]),
    part('pawL', 'body', paws[0], [-0.145, 0.209, 0.071]),
    part('pawR', 'body', paws[1], [0.145, 0.209, 0.071]),
    part('footL', 'body', feet[0], [-0.087, 0.047, 0.068]),
    part('footR', 'body', feet[1], [0.087, 0.047, 0.068]),
  ];
  if (cat) parts.push(part('tail', 'body', tail, [0.085, 0.14, -0.115], [0, 0, 0]));
  if (rabbit) parts.push(part('tail', 'body', tail, [0, 0.117, -0.078]));
  return parts;
}

/** Route beads stop at a hollow ring, leaving the destination visible. */
export function makeRoute(end: boolean) {
  const body = new Sculpture();
  body.turn([[end ? 0.394 : 0.118, 0, white], [end ? 0.349 : 0, 0, white]]);
  return body.build();
}

/** Slots run along the screen horizontal at the default diagonal orbit.
 * Only display transforms move. All residents keep their exact puzzle cell. */
export function tileSlot(index: number, count: number) {
  if (count === 1) return { dx: 0, dz: 0, scale: 1 };
  if (count === 2) {
    const dx = index === 0 ? -0.198 : 0.198;
    return { dx, dz: -dx, scale: 0.78 };
  }
  const angle = Math.PI / 4 + index * 2 * Math.PI / count;
  return { dx: 0.267 * Math.sin(angle), dz: 0.267 * Math.cos(angle), scale: 0.58 };
}

export function placeFigures<T extends { x: number; y: number; z: number }>(points: T[]) {
  return points.map((p, i) => {
    const distance = (q: T) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    const near = points.filter(q => distance(q) < 0.85);
    const slot = tileSlot(near.indexOf(p), near.length);
    const proximity = Math.max(0, ...points.map((q, j) => i === j ? 0 : 1 - distance(q) / 0.85));
    const t = proximity * proximity * (3 - 2 * proximity);
    return { ...p, x: p.x + slot.dx * t, z: p.z + slot.dz * t, scale: 1 + (slot.scale - 1) * t };
  });
}
