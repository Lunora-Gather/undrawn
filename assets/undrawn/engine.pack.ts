/**
 * UNDRAWN engine realm plugin.
 * Owns the GameSession, renders the world as tabletop miniatures, drives a
 * fixed isometric camera (drag to rotate, wheel to zoom), and speaks to the
 * browser UI over gameHost.port using the protocol in protocol.ts.
 */
import type {} from '@forgeax/engine/app';
import { Time, Update, type EntityHandle } from '@forgeax/engine/ecs';
import { createMeshBuilder } from '@forgeax/engine/geometry';
import {
  DECK_DEPTH, TILE_TOP, makeBoard, makeInlay, makeResident, makeRoute, makeShell, makeTile,
  placeFigures, tileSlot, type Figure, type Inlay, type Joint,
} from './miniatures';
import {
  arrivalPose, CHEER_DELAY, CHEER_SECONDS, glance, HOP_HEIGHT, jointTransform, LAND_SECONDS, residentPose, sampleWalk, STEP_SECONDS, type Pose,
} from './resident-motion';
import { halfFloat, quat, ray, vec3 } from '@forgeax/engine/math';
import { viewportToWorld } from '@forgeax/engine/picking';
import type { Plugin } from '@forgeax/engine/plugin';
import {
  Camera, DirectionalLight, MeshFilter, MeshRenderer, Materials,
  ANTIALIAS_SMAA, perspective, setActiveCamera, SKYBOX_MODE_CUBEMAP,
  SkyboxBackground, Skylight, TONEMAP_ACES_FILMIC,
} from '@forgeax/engine/render';
import { ChildOf, Name, Transform, worldDespawnScene } from '@forgeax/engine/scene';
import { ok, RenderQueue } from '@forgeax/engine/types';
import { definePack, definePackageId } from '@forgeax/engine/pack/source';

import { GameSession, type CommitResult } from '../core/game-state';
import { routeFeedback } from '../core/diagnosis';
import { LEVELS, getLevel } from '../core/levels';
import { isCampaignLevelId } from '../core/level-id';
import { levelPhases } from '../core/phases';
import { nextTarget, type ReachPreview } from '../core/pathfinding';
import { nextHint, type Hint } from '../core/solver';
import {
  controlledLine, draftFromDrawings, drawingsFromDraft, ineffectivePixels,
  key2, key3, parseKey3, VIEWS,
} from '../core/voxel';
import type { CommitCheck, Coord3, ViewKind, WorldState } from '../core/types';
import {
  parseUiMessage, UNDRAWN_PROTOCOL_VERSION,
  type AnimationPhase, type CameraHeading, type EngineToUi, type HintMessage, type LevelStatic,
  type PickMessage, type StaticMessage, type UiToEngine,
} from './protocol.ts';

const CELL = 1.0;
const FLOOR_PAD = 1;
const FLOOR_TOP = -0.5;
const FOOT_Y = TILE_TOP + 0.024;
const SHADOW_Y = TILE_TOP + 0.004;
const TARGET_Y_OFFSET = -0.08;
/** How far the camera may pull back to fit a narrow or short visible strip.
 *  Beyond this the level stops reading as a drawing and becomes a speck. A
 *  phone strip is a fifth of the canvas height, so holding the whole level
 *  inside it needs about 4x; the cap exists to stop a pathological window
 *  from shrinking the level without limit, not to crop a phone. */
const MAX_PULLBACK = 4.2;
/** Breathing room around the fitted footprint, as a multiple of its half
 *  extent. 1.12 keeps the proven look; the perspective and vertical terms in
 *  fitDistance() are what stop the near blocks from being cropped. */
const FIT_MARGIN = 1.12;

/** Visual-only timing, in seconds. Game state is committed instantly; the
 *  scene merely catches up, so a fast player can never desync logic from art. */
const ANIM = {
  appear: 0.46,
  vanish: 0.34,
  stagger: 0.035,
  // Residents start once the blocks are nearly formed: build first, then walk.
  walkStart: 0.44,
  walkStagger: 0.10,
  step: STEP_SECONDS,
  tail: LAND_SECONDS,
  reportEvery: 0.10,
} as const;

/**
 * Procedural night-atlas equirect for the 3D backdrop. Equirect v=0 is straight
 * up, v=0.5 the horizon, v=1 straight down; u wraps around the camera.
 *
 * The camera looks DOWN at the level, so the band the player actually sees is
 * v 0.5..1.0 — everything below the horizon. That band is kept dark and cool
 * (deep indigo -> slate -> navy nadir) on purpose: a mid-tone there reads as a
 * muddy grey wash and swallows the ivory blocks' contrast, which is exactly
 * what `cameraData()`'s clearColor comment asks the backdrop to avoid. Warmth
 * is spent only on a thin rim at the horizon and two soft halos behind it, so
 * the frame still has a light source without tinting the playfield.
 *
 * Values are LINEAR HDR: ACES lifts them, so the numbers look dimmer here than
 * the presented sky. Low saturation keeps the teal voxels, the warm-gold accent
 * and the ivory blocks as the only strong colours on screen.
 */
function createDuskSky(width = 2048, height = 1024, soft = false) {
  // Detail must survive the sphere projection at ~600px on screen: a 512x256
  // equirect blurs every star into a grey smudge, so the map is rendered at 4x
  // and the star footprints below are sized in its own texels. One 16MB f16
  // upload at startup, never per frame.
  const floats = new Float32Array(width * height * 4);

  // Stable integer hash; lattice wraps horizontally so the sky has no seam.
  const hash = (x: number, y: number) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const noise = (u: number, v: number, freq: number) => {
    const fu = u * freq, fv = v * freq * 0.5;
    const x0 = Math.floor(fu), y0 = Math.floor(fv);
    const tx = fu - x0, ty = fv - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const wrap = (xi: number) => ((xi % freq) + freq) % freq;
    const a = hash(wrap(x0), y0), b = hash(wrap(x0 + 1), y0);
    const c = hash(wrap(x0), y0 + 1), d = hash(wrap(x0 + 1), y0 + 1);
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };

  // Two-tier star field painted before the gradient: a dense dusting of faint
  // pinpricks plus a few bright stars with a soft halo, so the sky reads as a
  // drawn star chart rather than flat noise. The base below is dark enough that
  // the faint tier survives; on the old mid-grey wash it vanished.
  //
  // Footprints are rasterised by ANGULAR distance, not by texel distance. This
  // map is an equirect, so a round texel footprint is squashed by 1/cos(lat)
  // towards the poles and the stars there render as streaks radiating from the
  // pole — which is exactly the part of the sky a downward-looking camera
  // sees. Comparing directions keeps every star round on screen, and it also
  // lets a footprint be narrower than one texel, which is what makes a star
  // read as a pinprick instead of a soft dot. Positions are uniform on the
  // sphere (v sampled through asin) so the poles do not collect a dense cap.
  // `soft` keeps only the bright tier and widens it: a host that renders fewer
  // physical pixels than the display has upscales the canvas, and one-texel
  // pinpricks then smear into grey dashes.
  const stars = new Float32Array(width * height);
  const rowSin = new Float32Array(height), rowCos = new Float32Array(height);
  for (let y = 0; y < height; y += 1) {
    const lat = (0.5 - (y + 0.5) / height) * Math.PI;
    rowSin[y] = Math.sin(lat);
    rowCos[y] = Math.cos(lat);
  }
  const colCos = new Float32Array(width), colSin = new Float32Array(width);
  for (let x = 0; x < width; x += 1) {
    const lon = ((x + 0.5) / width) * Math.PI * 2;
    colCos[x] = Math.cos(lon);
    colSin[x] = Math.sin(lon);
  }
  const cellsU = 64, cellsV = 32;
  for (let cy = 0; cy < cellsV; cy += 1) {
    for (let cx = 0; cx < cellsU; cx += 1) {
      if (hash(cx, cy) > 0.50) continue;
      const seed = hash(cx + 307, cy);
      const isBright = seed > 0.89;
      if (soft && !isBright) continue;
      const px = ((cx + hash(cx + 101, cy)) / cellsU) * width;
      const sinLat = ((cy + hash(cx, cy + 211)) / cellsV) * 2 - 1;
      const py = (0.5 - Math.asin(Math.max(-1, Math.min(1, sinLat))) / Math.PI) * height;
      const intensity = isBright ? 0.42 + (seed - 0.89) * 2.0 : 0.10 + seed * 0.18;
      // Angular sigma in radians. One texel of this map spans 0.176 deg and the
      // cube the engine projects it onto is twice as fine, so sigma ~0.11 deg
      // lands a faint star on a ~2px dot in a 920px-wide view. The bright tier
      // gets a core half again as wide plus a very faint halo: enough to read as
      // "the bright ones", not enough to turn into a bokeh ball.
      const sigma = (isBright ? 0.0026 : 0.0019) * (soft ? 1.35 : 1);
      const glow = isBright ? 0.07 : 0;
      const reach = sigma * (isBright ? 6.4 : 3.2);
      const lat0 = (0.5 - py / height) * Math.PI;
      const lon0 = (px / width) * Math.PI * 2;
      const cl0 = Math.cos(lat0);
      const d0x = cl0 * Math.cos(lon0), d0y = Math.sin(lat0), d0z = cl0 * Math.sin(lon0);
      const invCore = 1 / (sigma * sigma);
      const invGlow = invCore / 4;
      // A footprint narrower than a texel peaks wherever the star happens to
      // fall between texel centres, so normalise by the brightest sample this
      // star actually reaches: every star then hits its intended peak and only
      // its width varies, instead of the field flickering between bright and
      // nearly invisible.
      const x0 = Math.round(px), y0 = Math.round(py);
      let peak = 0;
      for (let sy = -1; sy <= 0; sy += 1) {
        const y = Math.min(height - 1, Math.max(0, y0 + sy));
        for (let sx = -1; sx <= 0; sx += 1) {
          const x = ((x0 + sx) % width + width) % width;
          const dot = rowCos[y] * (colCos[x] * d0x + colSin[x] * d0z) + rowSin[y] * d0y;
          peak = Math.max(peak, Math.exp(-Math.max(0, 2 * (1 - dot)) * invCore));
        }
      }
      const gain = intensity / Math.max(peak, 0.2);
      const rows = Math.ceil((reach / Math.PI) * height);
      for (let dy = -rows; dy <= rows; dy += 1) {
        const y = y0 + dy;
        if (y < 0 || y >= height) continue;
        const rc = rowCos[y], rs = rowSin[y];
        const cols = Math.min(
          Math.ceil((reach / (Math.PI * 2)) * width / Math.max(rc, 1e-4)),
          width >> 1,
        );
        for (let dx = -cols; dx <= cols; dx += 1) {
          const x = ((x0 + dx) % width + width) % width;
          const dot = rc * (colCos[x] * d0x + colSin[x] * d0z) + rs * d0y;
          // angle^2 ~= 2(1 - dot) over the tiny span a star covers.
          const a2 = Math.max(0, 2 * (1 - dot));
          let w = Math.exp(-a2 * invCore);
          if (glow > 0) w += glow * Math.exp(-a2 * invGlow);
          if (w > 1e-4) stars[y * width + x] += gain * w;
        }
      }
    }
  }

  // v, r, g, b: deep indigo overhead -> a thin warm rim exactly at the horizon
  // -> cool slate below it -> the deepest navy at the nadir. The rim is one
  // narrow stop (0.47..0.515..0.60) so the warmth reads as a horizon line the
  // eye can name, instead of the old wide beige band that tinted the playfield.
  const stops: Array<[number, number, number, number]> = [
    [0.00, 0.026, 0.034, 0.074],
    [0.34, 0.036, 0.048, 0.098],
    [0.47, 0.058, 0.068, 0.118],
    [0.515, 0.098, 0.090, 0.108],
    [0.60, 0.056, 0.068, 0.112],
    [0.80, 0.036, 0.048, 0.092],
    [1.00, 0.020, 0.028, 0.062],
  ];
  // The halos sit ON the horizon now (they used to be centred at v=0.63, which
  // is below it and therefore right in the middle of the frame the player sees).
  const haloUs = [0.18, 0.68];
  const haloV = 0.515, haloRu = 0.22, haloRv = 0.10;

  // Everything that depends on u ALONE is lifted out of the 2M-pixel loop.
  // The expressions below are unchanged — same operands in the same order —
  // so every float stays bit-identical to the per-pixel version; only the
  // recomputation is gone (the ribbon centre used to re-run a noise octave
  // 2 million times for a value that never changes along a column).
  const haloDu2 = haloUs.map(() => new Float64Array(width));
  const coolDu2 = new Float64Array(width);
  const ribbonV = new Float64Array(width);
  const ribbonFade = new Float64Array(width);
  for (let x = 0; x < width; x += 1) {
    const u = x / (width - 1);
    for (let k = 0; k < haloUs.length; k += 1) {
      let du = Math.abs(u - haloUs[k]);
      du = Math.min(du, 1 - du) / haloRu;
      haloDu2[k][x] = du * du;
    }
    let du = Math.abs(u - 0.43);
    du = Math.min(du, 1 - du) / 0.26;
    coolDu2[x] = du * du;
    ribbonV[x] = 0.72 + (noise(u, 0.9, 3) - 0.5) * 0.10;
    let du2 = Math.abs(u - 0.18);
    du2 = Math.min(du2, 1 - du2) / 0.42;
    ribbonFade[x] = 0.55 + 0.45 * Math.exp(-du2 * du2 * 1.5);
  }

  // The three in-loop noise octaves always sample the same tiny lattice
  // (freq x ~freq/2 hashes). Tabulate it once and keep each octave's own
  // interpolation weights: sharing one weight set across frequencies would
  // silently sample every octave at the last frequency's row.
  const lattice = (freq: number) => {
    const rows = Math.floor(freq * 0.5) + 2;
    const table = new Float64Array(freq * rows);
    for (let xw = 0; xw < freq; xw += 1) {
      for (let y0 = 0; y0 < rows; y0 += 1) table[y0 * freq + xw] = hash(xw, y0);
    }
    const x0w = new Int32Array(width), x1w = new Int32Array(width);
    const sx = new Float64Array(width);
    for (let x = 0; x < width; x += 1) {
      const fu = (x / (width - 1)) * freq;
      const x0 = Math.floor(fu);
      const tx = fu - x0;
      x0w[x] = ((x0 % freq) + freq) % freq;
      x1w[x] = (((x0 + 1) % freq) + freq) % freq;
      sx[x] = tx * tx * (3 - 2 * tx);
    }
    const y0r = new Int32Array(height), y1r = new Int32Array(height);
    const sy = new Float64Array(height);
    for (let y = 0; y < height; y += 1) {
      const fv = (y / (height - 1)) * freq * 0.5;
      const y0 = Math.floor(fv);
      const ty = fv - y0;
      y0r[y] = y0;
      y1r[y] = y0 + 1;
      sy[y] = ty * ty * (3 - 2 * ty);
    }
    return { freq, table, x0w, x1w, sx, y0r, y1r, sy };
  };
  const octave5 = lattice(5), octave11 = lattice(11), octave3 = lattice(3);
  const sample = (
    l: ReturnType<typeof lattice>, y: number, x: number,
  ): number => {
    const f = l.freq, y0 = l.y0r[y], y1 = l.y1r[y];
    const a = l.table[y0 * f + l.x0w[x]], b = l.table[y0 * f + l.x1w[x]];
    const c = l.table[y1 * f + l.x0w[x]], d = l.table[y1 * f + l.x1w[x]];
    const sx = l.sx[x];
    return (a + (b - a) * sx) * (1 - l.sy[y]) + (c + (d - c) * sx) * l.sy[y];
  };

  for (let y = 0; y < height; y += 1) {
    const v = y / (height - 1);
    let seg = 0;
    while (seg < stops.length - 2 && v > stops[seg + 1][0]) seg += 1;
    const s0 = stops[seg], s1 = stops[seg + 1];
    const raw = (v - s0[0]) / (s1[0] - s0[0]);
    const t = Math.max(0, Math.min(1, raw));
    const blend = t * t * (3 - 2 * t);
    const baseR = s0[1] + (s1[1] - s0[1]) * blend;
    const baseG = s0[2] + (s1[2] - s0[2]) * blend;
    const baseB = s0[3] + (s1[3] - s0[3]) * blend;
    const bandDv = (v - haloV) / 0.12;
    const band = Math.exp(-bandDv * bandDv) * 0.020;
    const cloudV = noise(0.31, v, 4) - 0.5;
    const haloDv = (v - haloV) / haloRv;
    const haloDv2 = haloDv * haloDv;
    const coolDv = (v - 0.70) / 0.20;
    const coolDv2 = coolDv * coolDv;

    for (let x = 0; x < width; x += 1) {
      // Low-frequency clouds: soft diffuse light and shade, plus a hint of warmth.
      // Kept faint: on a dark base the same amplitude that read as "atmosphere"
      // on the old mid-grey wash reads as dirt.
      const cloud = (sample(octave5, y, x) - 0.5) * 0.026
        + (sample(octave11, y, x) - 0.5) * 0.012 + cloudV * 0.006;
      const temp = (sample(octave3, y, x) - 0.5) * 0.014;
      let warm = band;
      for (let k = 0; k < haloUs.length; k += 1) {
        warm += Math.exp(-(haloDu2[k][x] + haloDv2) * 2.0) * 0.052;
      }
      // A cool counter-glow keeps the palette from reading as a single blue.
      const cool = Math.exp(-(coolDu2[x] + coolDv2) * 2.0) * 0.034;
      // A drawn milky way: one luminous ribbon with a dark dust seam running
      // through it. Warping the centre by low-frequency noise gives it a hand-
      // drawn drift instead of a mechanical horizontal stripe. Centred at
      // v=0.72 so it crosses the camera's downward-looking frame, not hidden
      // behind the top-corner cards like the old v=0.56 band.
      const off = (v - ribbonV[x]) / 0.085;
      const ribbon = Math.exp(-off * off * 1.6) * 0.058;
      const seamOff = (v - ribbonV[x] - 0.012) / 0.018;
      const seam = Math.exp(-seamOff * seamOff) * 0.030;
      const milky = (ribbon - seam) * ribbonFade[x];
      const star = stars[y * width + x];
      const i = (y * width + x) * 4;
      floats[i] = baseR + cloud + temp + warm * 0.80 + cool * 0.28 + milky * 0.92 + star;
      floats[i + 1] = baseG + cloud + warm * 0.62 + cool * 0.38 + milky * 0.90 + star * 0.96;
      floats[i + 2] = baseB + cloud - temp + warm * 0.30 + cool * 0.74 + milky * 1.12 + star * 0.88;
      floats[i + 3] = 1;
    }
  }
  return {
    kind: 'equirect' as const,
    width,
    height,
    format: 'rgba16float' as GPUTextureFormat,
    data: halfFloat.f32ToF16Bytes(new Uint8Array(floats.buffer), { clampFinite: true }),
    colorSpace: 'linear' as const,
  };
}

/** "#RRGGBB" -> linear-ish RGBA floats, matching the template's palette convention. */
function colorFromHex(hex: string): [number, number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255,
    1,
  ];
}

/** Soft elliptical contact shadow as vertex-alpha geometry. Keeping the falloff
 *  in the mesh avoids a sampled-texture dependency for such a small effect. */
function createContactShadow(style: 'tile' | 'foot' | 'raised', segments = 16) {
  const position: number[] = [], normal: number[] = [], uv: number[] = [], color: number[] = [];
  const indices: number[] = [];
  for (let y = 0; y <= segments; y += 1) {
    for (let x = 0; x <= segments; x += 1) {
      const u = x / segments, v = y / segments;
      const nx = u * 2 - 1, ny = v * 2 - 1;
      // A square falloff follows the footprint of the tiles. Bias slightly
      // away from the key light, while keeping actor shadows under the feet.
      const distance = style !== 'foot' ? (nx ** 6 + ny ** 6) ** (1 / 6) : Math.hypot(nx, ny);
      const falloff = Math.min(1, Math.max(0, (1 - distance) / (style === 'tile' ? 0.37 : 0.88)));
      position.push(nx * 0.5, 0, -ny * 0.5);
      normal.push(0, 1, 0);
      uv.push(u, v);
      color.push(0, 0, 0, (style === 'raised' ? 0.24 : 0.64) * falloff * falloff * (3 - 2 * falloff));
      if (x < segments && y < segments) {
        const a = y * (segments + 1) + x, b = a + 1;
        indices.push(a, b, a + segments + 1, b, b + segments + 1, a + segments + 1);
      }
    }
  }
  return createMeshBuilder({
    attributes: {
      position: new Float32Array(position), normal: new Float32Array(normal),
      uv: new Float32Array(uv), color: new Float32Array(color),
    },
    indices,
  }).build().unwrap();
}

/** Stable 0..2 material bucket for a voxel key; no per-frame randomness. */
function cellVariant(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  }
  return ((h >>> 0) % 1000) % 3;
}

type VisualKind = 'fixed' | 'dynamic' | 'added' | 'removed' | 'conflict' | 'hover' | 'pin' | 'route' | 'stage' | 'shadow' | 'enamel' | 'celebration';

interface VisualSpec {
  pos: [number, number, number];
  kind: VisualKind;
  scale: number;
  /** Board footprint in cells, including the rim. */
  board?: [number, number];
  mesh: 'shell' | 'block' | 'bridge' | 'plinth' | 'shadow' | 'contact' | 'raised' | 'step' | 'arrival' | Figure | Inlay;
  /** Keys the enamel pigment and its route material. */
  color?: string;
  /** Stable per-cell material variation for committed blocks. */
  variant?: number;
  gaze?: number;
}

interface Rig {
  shape: Figure;
  joints: { joint: Joint; entity: EntityHandle; pos: [number, number, number] }[];
  pose?: Pose;
  gaze: number;
}
interface VoxelVisual { entity: EntityHandle; spec: VisualSpec; rig?: Rig }

/** A voxel materialising into the freshly committed world. */
interface AppearSpec {
  id: string;                 // key in the reconciled visuals map
  shadowId: string;           // paired contact shadow in the same map
  pos: [number, number, number];
  scale: [number, number, number];
  delay: number;
}
/** A voxel from the OLD world, kept alive briefly only to dissolve. */
interface FadeSpec {
  entity: EntityHandle;
  shadow?: VoxelVisual;
  pos: [number, number, number];
  scale: [number, number, number];
  delay: number;
}
/** One resident's BFS path, replayed as per-cell interpolation. */
interface WalkSpec {
  id: string;
  path: Coord3[];             // includes the starting cell
  delay: number;
}
interface AnimState {
  t: number;
  duration: number;
  rebuildEnd: number;
  cheerAt?: number;
  lights: Map<string, EntityHandle>;
  appearing: AppearSpec[];
  vanishing: FadeSpec[];
  walks: WalkSpec[];
  phase: AnimationPhase['phase'];
  lastPhase: AnimationPhase['phase'];
  lastReport: number;
}

export const undrawnEngine: Plugin.Object<Record<string, never>> = {
  name: 'undrawn/engine',
  inject: ['world', 'assets', 'gameHost'],
  apply(ctx) {
    const world = ctx.world;
    const assets = ctx.assets;
    const host = ctx.gameHost;
    // UNDRAWN owns its own scene root; no template world pack is mounted.
    let sceneRoot: EntityHandle | undefined;
    if (!assets || !host) throw new Error('undrawn/engine requires assets and gameHost');
    // Narrowed once for nested functions (TS narrowing does not cross closures).
    const gameHost = host;
    const port = gameHost.port;

    let session = new GameSession('01');
    let hover: { view: ViewKind; cell: [number, number] } | undefined;
    let message = '';
    /** Bumped ONLY when the status line actually changes. Without it the UI
     *  would re-flash the same sentence on every hover / camera echo. */
    let messageSeq = 0;
    function setMessage(text: string): void {
      if (text === message) return;
      message = text;
      messageSeq += 1;
    }
    /** Debug-only animation positions, opt-in via the UI's ?telemetry=1. */
    let telemetryEnabled = false;
    /** prefers-reduced-motion: commit the world without any interpolation. */
    let skipAnimation = false;
    let motionTime = 0;
    let lastIdle = 0;
    // State-changing input pressed while a rewrite animation plays is queued
    // and replayed once the scene settles. Otherwise the "settled" phase could
    // render the OLD (completed) state and flash last level's clear plate.
    let pendingInput: UiToEngine | undefined;
    let disposing = false;
    /** Set by page visibility. A paused world steps no animation
     *  and accepts no input, so a walk that was in progress is still in
     *  progress when the player comes back. */
    let paused = false;
    const STATE_CHANGES = new Set<UiToEngine['kind']>(['commit', 'undo', 'draftUndo', 'draftClear', 'reset', 'level', 'next']);
    // Single reconciled entity map: voxels, residents and hover markers all
    // live here so unchanged entities are never despawned/recreated.
    const visuals = new Map<string, VoxelVisual>();
    // One visual animation at a time. A new rewrite/undo/reset settles the
    // previous one instantly, so art can never lag behind the committed world.
    let anim: AnimState | undefined;

    // Share meshes across rebuilds. Board extents and the small set of
    // colour/shape pairs are the only variants that depend on level data.
    const pieces = {
      shell: assets.create(makeShell()).unwrap(),
      block: assets.create(makeTile(false)).unwrap(),
      bridge: assets.create(makeTile(true)).unwrap(),
      shadow: assets.create(createContactShadow('tile')).unwrap(),
      raised: assets.create(createContactShadow('raised')).unwrap(),
      contact: assets.create(createContactShadow('foot')).unwrap(),
      step: assets.create(makeRoute(false)).unwrap(),
      arrival: assets.create(makeRoute(true)).unwrap(),
    };
    const customMeshes = new Map<string, typeof pieces.block>();
    const rigs = new Map<string, {
      joint: Joint; parent: 'body' | 'head' | null; pos: [number, number, number]; mesh: typeof pieces.block;
    }[]>();
    function rigFor(shape: Figure, color: string) {
      const key = shape + ':' + color;
      let cached = rigs.get(key);
      if (!cached) {
        cached = makeResident(shape, color).map(({ mesh, ...part }) => ({
          ...part, mesh: assets!.create(mesh).unwrap(),
        }));
        rigs.set(key, cached);
      }
      return cached;
    }

    function meshFor({ mesh, color, board }: VisualSpec) {
      if (mesh === 'shell' || mesh === 'block' || mesh === 'bridge' || mesh === 'shadow' || mesh === 'contact'
        || mesh === 'raised' || mesh === 'step' || mesh === 'arrival') return pieces[mesh];
      if (mesh === 'cat' || mesh === 'rabbit' || mesh === 'bear') return rigFor(mesh, color!)[0].mesh;
      const key = mesh === 'plinth' ? `board:${board}` : `${mesh}:${color}`;
      const cached = customMeshes.get(key);
      if (cached) return cached;
      const model = mesh === 'plinth' ? makeBoard(...board!)
        : makeInlay(mesh, color!);
      const handle = assets!.create(model).unwrap();
      customMeshes.set(key, handle);
      return handle;
    }

    /** Blended, depth-write-free material for preview outlines and warnings. */
    const translucent = (
      baseColor: [number, number, number, number],
      emissive: [number, number, number],
      emissiveIntensity = 0.35,
    ) => Materials.standard({
      baseColor, roughness: 0.4, emissive, emissiveIntensity,
      renderState: {
        depthWriteEnabled: false,
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
        },
      },
      queue: RenderQueue.Transparent,
    });

    const mats = {
      fixed: assets.create(Materials.standard({
        baseColor: [0.91, 0.805, 0.65, 1], roughness: 0.58, metallic: 0.015,
      })).unwrap(),
      dynamic: assets.create(Materials.standard({
        baseColor: [0.035, 0.41, 0.44, 1], roughness: 0.35, metallic: 0.10,
      })).unwrap(),
      enamel: assets.create(Materials.standard({
        baseColor: [1, 1, 1, 1], roughness: 0.42, metallic: 0.08,
      })).unwrap(),
      // Cyan translucent block: space about to be created.
      added: assets.create(translucent([0.08, 0.66, 0.69, 0.62], [0.10, 0.30, 0.31])).unwrap(),
      // Coral translucent shell drawn AROUND an existing block: red outline.
      removed: assets.create(translucent([0.85, 0.47, 0.51, 0.32], [0.30, 0.10, 0.12])).unwrap(),
      // Strong coral warning for a ghost voxel entering protected space.
      conflict: assets.create(translucent([0.85, 0.26, 0.32, 0.72], [0.45, 0.08, 0.10], 0.9)).unwrap(),
      celebration: assets.create(translucent([1, 0.79, 0.36, 0.8], [1, 0.6, 0.14], 1.4)).unwrap(),
      pin: assets.create(translucent([1, 0.55, 0.08, 0.56], [0.45, 0.22, 0.03], 0.72)).unwrap(),
      // Very faint cyan shell: highlights the whole 3D column of a hovered pixel.
      hover: assets.create(translucent([0.45, 0.82, 0.84, 0.18], [0.10, 0.32, 0.34], 0.6)).unwrap(),
      stage: assets.create(Materials.standard({
        baseColor: [1, 1, 1, 1], roughness: 0.69, metallic: 0.16,
      })).unwrap(),
      shadow: assets.create(Materials.unlit([0, 0, 0, 1], {
        renderState: {
          depthWriteEnabled: false,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          },
        },
        queue: RenderQueue.Transparent,
      })).unwrap(),
    };
    type MaterialHandle = typeof mats.fixed;
    const fixedVariants = [
      mats.fixed,
      assets.create(Materials.standard({
        baseColor: [0.855, 0.76, 0.625, 1], roughness: 0.61, metallic: 0.015,
      })).unwrap(),
      assets.create(Materials.standard({
        baseColor: [0.965, 0.875, 0.73, 1], roughness: 0.55, metallic: 0.015,
      })).unwrap(),
    ];
    const dynamicVariants = [
      mats.dynamic,
      assets.create(Materials.standard({
        baseColor: [0.028, 0.36, 0.39, 1], roughness: 0.40, metallic: 0.11,
      })).unwrap(),
      assets.create(Materials.standard({
        baseColor: [0.049, 0.455, 0.49, 1], roughness: 0.32, metallic: 0.09,
      })).unwrap(),
    ];
    /**
     * Translucent footprints for the "would walk here" route preview. Opaque
     * pads would read as objects already in the world; a glowing pad in the
     * resident's own colour reads as a plan, and the last pad is larger so the
     * destination is obvious without an arrow or a label.
     */
    const routeMats = new Map<string, MaterialHandle>();
    function routeMaterial(color: string): MaterialHandle {
      let handle = routeMats.get(color);
      if (!handle) {
        const [r0, g0, b0] = colorFromHex(color);
        // Darker than the resident figure, and UNLIT on purpose: the sun plus the
        // tone mapper compress every mid-tone in this scene to the same pale
        // cream (a lit pad measured 219,212,196 - identical to the figure), so a
        // shaded pad cannot be told apart from the ivory block it sits on. An
        // unlit decal keeps exactly the colour written here. The factor is low
        // because the display transform lifts mid-tones hard: an authored 0.45
        // measured 195,183,159 on a 226,227,226 block (about 1.5:1), so the
        // pads are authored near 0.25 to land at roughly 3:1 against ivory.
        const deep = (v: number) => Math.min(1, Math.max(0, (0.5 + (v - 0.5) * 1.6) * 0.28));
        const r = deep(r0), g = deep(g0), b = deep(b0);
        handle = assets!.create(Materials.unlit([r, g, b, 0.94], {
          renderState: {
            depthWriteEnabled: false,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            },
          },
          queue: RenderQueue.Transparent,
        })).unwrap();
        routeMats.set(color, handle);
      }
      return handle;
    }
    const matHandles = new Set([...Object.values(mats), ...fixedVariants, ...dynamicVariants]);

    // The sky texture is rebuilt when the host's sampling density changes (see
    // syncSky), so its handle and entity live here instead of inside the effect.
    const makeSky = (soft: boolean) => assets!.create(createDuskSky(2048, 1024, soft)).unwrap();
    let skyHandle: ReturnType<typeof makeSky> | undefined;
    let skyboxEntity: EntityHandle | undefined;
    let skySoft = false;
    /**
     * Swap the sky texture when the host renders fewer physical pixels than the
     * display has. The desktop host uses one physical pixel per CSS pixel, so a
     * 2x display upscales the canvas and the sky's one-texel star crosses smear
     * into grey streaks; the soft variant drops them and keeps the bright stars
     * as dots. Cheap: one texture, rebuilt only when the ratio flips.
     */
    function syncSky(soft: boolean): void {
      if (soft === skySoft || !skyboxEntity || !skyHandle) return;
      const next = makeSky(soft);
      world.set(skyboxEntity, SkyboxBackground, {
        equirect: next, mode: SKYBOX_MODE_CUBEMAP, rotation: [0, 0, 0, 1],
      }).unwrap();
      assets!.release(skyHandle).unwrap();
      skyHandle = next;
      skySoft = soft;
    }

    // Camera rig state (spherical around level center). `aspect` is measured
    // from the real drawing buffer and updated on resize, never hard-coded.
    // `visible` / `visibleY` are the shares of the canvas width and height the
    // player can actually see (the UI rail covers the rest, or the editor
    // covers the bottom on a phone); `base` is the authored distance that the
    // framing multiplier below is applied to, so a zoom stays a zoom.
    const cam = {
      yaw: Math.PI / 4, pitch: 0.90, distance: 14, base: 14, aspect: 16 / 9, visible: 1, visibleY: 1,
      target: [0, 0, 0] as [number, number, number],
    };
    let cameraEntity: EntityHandle | undefined;

    function cameraData(aspect: number) {
      return {
        ...perspective({ fov: Math.PI / 4, aspect, near: 0.1, far: 200 }),
        tonemap: TONEMAP_ACES_FILMIC,
        antialias: ANTIALIAS_SMAA,
        // Deep slate blue: the tonemapper gamma-lifts linear clearColor, so a
        // mid-tone here renders as pale grey-blue and swallows the ivory cubes'
        // side faces. Keep the linear value low for a real dark backdrop.
        clearColor: [0.055, 0.085, 0.13, 1] as [number, number, number, number],
      };
    }

    /**
     * Write a measured viewport ratio into the projection. Called on startup
     * from the drawing buffer and on every browser resize (the UI realm owns
     * the real viewport, so it reports the ratio explicitly).
     */
    function setCameraAspect(aspect: number): void {
      if (!Number.isFinite(aspect) || aspect <= 0 || Math.abs(aspect - cam.aspect) < 0.002) return;
      cam.aspect = aspect;
      if (cameraEntity) world.set(cameraEntity, Camera, cameraData(aspect)).unwrap();
    }

    function worldPos(key: string): [number, number, number] {
      const [x, y, z] = parseKey3(key);
      return [x * CELL, y * CELL, z * CELL];
    }

    // Species stay constant when the player changes palettes. Both the
    // resident's scarf and its next destination use the same colour key.
    let cvdMode = false;
    const SAFE_RESIDENT_COLORS: Readonly<Record<string, string>> = {
      '#D8B17B': '#D55E00', // gold -> vermilion
      '#80CFD0': '#0072B2', // cyan -> blue
      '#C4BDD8': '#009E73', // lilac -> bluish green
    };
    const residentColor = (color: string): string =>
      (cvdMode ? SAFE_RESIDENT_COLORS[color] ?? color : color);
    const species: readonly Figure[] = ['cat', 'rabbit', 'bear'];
    const residentShape = (index: number): Figure => species[index % species.length];

    /**
     * The pick state. A hover is transient — it dies with the pointer — while a
     * pin is the player's own claim about a block and outlives the pointer, so
     * the three cells stay readable on the sheets. `shown` is what the UI shows
     * and what the acceptance projection reports.
     */
    // Pointer moves share the last reconciled boxes, including draft additions
    // and the shells of pending removals. Camera changes only change the ray.
    let pickBoxes: { key: string; center: Coord3 }[] = [];
    let hoverPick: string | null = null;
    let pinnedPick: string | null = null;
    const shownPick = (): string | null => pinnedPick ?? hoverPick;

    /**
     * Half-extent of the pick box. It is the CELL (0.5), not the drawn block
     * (0.47): a ray that passes through the bevel gap between two neighbours
     * must still land on one of them, or the pointer would fall through the
     * world exactly where the player is aiming.
     */
    const PICK_HALF = 0.5;

    /** Slab test: the entry distance of the ray into a pick box, or undefined. */
    function rayBox(
      ox: number, oy: number, oz: number,
      dx: number, dy: number, dz: number,
      cx: number, cy: number, cz: number,
    ): number | undefined {
      let tMin = 0;
      let tMax = Infinity;
      const axes: [number, number, number][] = [[ox, dx, cx], [oy, dy, cy], [oz, dz, cz]];
      for (const [o, d, c] of axes) {
        if (Math.abs(d) < 1e-9) {
          if (o < c - PICK_HALF || o > c + PICK_HALF) return undefined;
          continue;
        }
        let t1 = (c - PICK_HALF - o) / d;
        let t2 = (c + PICK_HALF - o) / d;
        if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return undefined;
      }
      return tMin;
    }

    /**
     * The voxel under a normalized canvas point, or undefined when the ray
     * misses. The unprojection is the engine's own, so the answer agrees with
     * what is drawn even though the canvas is shifted and supersampled; the
     * block test is ours because only the voxel set knows what a block IS.
     */
    function pickVoxel(u: number, v: number): string | undefined {
      if (!cameraEntity) return undefined;
      const buffer = gameHost.drawingBufferSize?.();
      const width = buffer && buffer.width > 0 ? buffer.width : 1;
      const height = buffer && buffer.height > 0 ? buffer.height : 1;
      let worldRay: ray.Ray | undefined;
      try {
        worldRay = viewportToWorld(world, cameraEntity, u * width, v * height, width, height);
      } catch {
        // A camera without a resolvable transform is a miss, not a crash.
        return undefined;
      }
      if (!worldRay) return undefined;
      const o = ray.getOrigin(vec3.create(), worldRay);
      const d = ray.getDirection(vec3.create(), worldRay);
      let best: string | undefined;
      let bestT = Infinity;
      for (const { key, center } of pickBoxes) {
        const t = rayBox(o[0], o[1], o[2], d[0], d[1], d[2], center[0], center[1], center[2]);
        if (t !== undefined && t < bestT) { bestT = t; best = key; }
      }
      return best;
    }

    /** Answer with whatever must be shown now: the pin owns the highlight. */
    function answerPick(): void {
      if (!port) return;
      port.postMessage({
        kind: 'pick',
        version: UNDRAWN_PROTOCOL_VERSION,
        voxel: shownPick(),
        pinned: pinnedPick !== null,
      } satisfies PickMessage);
    }

    function sendPick(u: number, v: number, pin: boolean): void {
      const key = pickVoxel(u, v) ?? null;
      if (!pin && key === hoverPick) return;
      // A tap on a pinned block, or on empty space, releases the pin.
      if (pin) {
        pinnedPick = key === pinnedPick ? null : key;
        hoverPick = null;
        syncHover();
      }
      else {
        hoverPick = key;
        if (pinnedPick !== null) return;
      }
      answerPick();
    }

    function clearPick(): void {
      hoverPick = null;
      pinnedPick = null;
      syncHover();
      answerPick();
    }

    /** Defensive: conflictCells must be 3D keys before becoming world positions. */
    function isVoxelKey(key: string): boolean {
      return /^-?\d+,-?\d+,-?\d+$/.test(key);
    }

    function sameSpec(a: VisualSpec, b: VisualSpec): boolean {
      return a.kind === b.kind && a.mesh === b.mesh && a.color === b.color
        && a.variant === b.variant && a.scale === b.scale
        && a.board?.[0] === b.board?.[0] && a.board?.[1] === b.board?.[1]
        && a.pos[0] === b.pos[0] && a.pos[1] === b.pos[1] && a.pos[2] === b.pos[2];
    }

    function spawnVisual(id: string, spec: VisualSpec): EntityHandle {
      const material = spec.kind === 'route' ? routeMaterial(spec.color!)
        : spec.kind === 'fixed' ? fixedVariants[spec.variant ?? 0]
          : spec.kind === 'dynamic' ? dynamicVariants[spec.variant ?? 0]
            : mats[spec.kind];
      const mesh = meshFor(spec);
      const transform = { pos: spec.pos, scale: specScale(spec) };
      return world.spawn(
        { component: Transform, data: transform },
        { component: ChildOf, data: { parent: sceneRoot } },
        { component: Name, data: { value: id } },
        { component: MeshFilter, data: { assetHandle: mesh } },
        { component: MeshRenderer, data: { materials: [material] } },
      ).unwrap();
    }

    function spawnVisualTree(id: string, spec: VisualSpec): VoxelVisual {
      const entity = spawnVisual(id, spec);
      const shape = spec.mesh;
      if (shape !== 'cat' && shape !== 'rabbit' && shape !== 'bear') return { entity, spec };
      const rig: Rig = { shape, joints: [], gaze: 0 };
      let head = entity;
      for (const { joint, parent, pos, mesh } of rigFor(shape, spec.color!)) {
        const child = !parent ? entity : world.spawn(
          { component: Transform, data: { pos } },
          { component: ChildOf, data: { parent: parent === 'head' ? head : entity } },
          { component: Name, data: { value: id + ':' + joint } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [mats.enamel] } },
        ).unwrap();
        if (joint === 'head') head = child;
        rig.joints.push({ joint, entity: child, pos });
      }
      return { entity, spec, rig };
    }

    function removeVisual(v: VoxelVisual): void {
      if (v.rig) worldDespawnScene(world, v.entity).unwrap();
      else world.despawn(v.entity).unwrap();
    }

    /** Tight contact at floor height. A raised tile projects a softer
     * footprint onto its own grid square to make the X/Z position readable. */
    function blockShadow(key: string): VisualSpec | undefined {
      const [x, y, z] = parseKey3(key);
      for (let below = 0; below < y; below += 1) {
        if (session.world.voxels.has(key3(x, below, z))) return undefined;
      }
      return {
        pos: [x * CELL - 0.036, FLOOR_TOP + 0.006, z * CELL - 0.024],
        kind: 'shadow', scale: y ? 1.76 : 1.52, mesh: y ? 'raised' : 'shadow',
      };
    }

    /** The whole visible scene derived purely from session + hover state. */
    function desiredVisuals(
      preview: WorldState = session.previewWorld(),
      check: CommitCheck = session.validateDraft(preview),
      reach: readonly ReachPreview[] = session.previewReach(preview, check),
    ): Map<string, VisualSpec> {
      const out = new Map<string, VisualSpec>();
      const w = session.world;
      const level = session.level;
      const [gx, , gz] = level.size;
      out.set('stage:base', {
        pos: [((gx - 1) * CELL) / 2, FLOOR_TOP, ((gz - 1) * CELL) / 2],
        kind: 'stage', scale: CELL, board: [gx + 2 * FLOOR_PAD, gz + 2 * FLOOR_PAD], mesh: 'plinth',
      });
      const removed = new Set([...w.dynamic].filter((k) => !preview.dynamic.has(k)));
      const added = new Set([...preview.dynamic].filter((k) => !w.dynamic.has(k)));
      const conflicts = new Set(check.conflictCells.filter(isVoxelKey));

      for (const key of w.voxels) {
        const kind: VisualKind = w.fixed.has(key) ? 'fixed' : 'dynamic';
        const variant = cellVariant(key);
        out.set(`v:${key}:${kind}`, { pos: worldPos(key), kind, scale: 1, variant, mesh: kind === 'fixed' ? 'block' : 'bridge' });
        const shadow = blockShadow(key);
        if (shadow) out.set(`s:${key}`, shadow);
        // Coral shell OUTSIDE the existing block: a visible "about to vanish"
        // outline, instead of a smaller red cube hidden inside the block.
        if (removed.has(key)) {
          out.set(`v:${key}:removed`, { pos: worldPos(key), kind: 'removed', scale: 1.075, mesh: 'shell' });
        }
      }
      for (const key of added) {
        out.set(`v:${key}:added`, { pos: worldPos(key), kind: 'added', scale: 1, mesh: 'shell' });
      }
      // Warn about a ghost voxel entering protected space WHILE STILL A DRAFT,
      // so the player sees the conflict before pressing "rewrite world".
      for (const key of conflicts) {
        if (preview.voxels.has(key) || w.voxels.has(key)) {
          out.set(`v:${key}:conflict`, { pos: worldPos(key), kind: 'conflict', scale: 1.26, mesh: 'shell' });
        }
      }
      for (const key of w.protectedSpace) {
        if (w.dynamic.has(key)) {
          out.set(`v:${key}:conflict`, { pos: worldPos(key), kind: 'conflict', scale: 1.26, mesh: 'shell' });
        }
      }
      // Multiple residents can be headed for the same checkpoint or
      // another resident's goal. Split shared inlays across the same tile.
      const seals = new Map<string, { id: string; color: string; mesh: Inlay }[]>();
      function mark(key: string, id: string, color: string, mesh: Inlay) {
        const group = seals.get(key) ?? [];
        group.push({ id, color, mesh });
        seals.set(key, group);
      }
      const figures = placeFigures(session.progress.residents.map(r => {
        const [x, y, z] = r.position;
        return { r, x, y, z };
      }));
      for (const { r, x, y, z, scale } of figures) {
        const index = level.residents.findIndex((x) => x.id === r.id);
        const def = level.residents[index]!;
        const color = residentColor(def.color);
        const target = nextTarget(def, r);
        const inlay = r.checkpointIndex < def.checkpoints.length ? 'checkpoint' : 'goal';
        mark(key3(...target), r.id, color, inlay);
        out.set(`r:${r.id}:contact`, {
          pos: [x * CELL, y * CELL + SHADOW_Y, z * CELL],
          kind: 'shadow', scale: 0.69 * scale, mesh: 'contact',
        });
        out.set(`r:${r.id}`, {
          pos: [x * CELL, y * CELL + FOOT_Y, z * CELL],
          kind: 'enamel', scale, mesh: residentShape(index), color,
        });
      }
      for (const [key, group] of seals) {
        const [x, y, z] = worldPos(key);
        group.forEach(({ id, color, mesh }, i) => {
          const slot = tileSlot(i, group.length);
          out.set(`${mesh}:${id}`, {
            pos: [x + slot.dx, y + TILE_TOP, z + slot.dz],
            kind: 'enamel', scale: slot.scale, mesh, color,
          });
        });
      }
      addHighlights(out);
      // Route preview: the cells each resident WOULD walk if the draft were
      // committed. Only for a legal draft that actually differs from the
      // committed drawings — an illegal draft cannot be committed, so a route
      // drawn from it would be a promise the game cannot keep, and an unchanged
      // draft would show a walk that pressing 改写世界 will not perform.
      if (session.hasDraftChanges && check.legal) {
        for (const r of reach) {
          if (r.arrived || r.path.length === 0) continue;
          const def = level.residents.find((x) => x.id === r.id)!;
          const color = residentColor(def.color);
          const figure = out.get(`r:${r.id}`)!;
          const from = session.progress.residents.find(x => x.id === r.id)!.position;
          figure.gaze = glance(from, r.path[0]);
          r.path.forEach(([x, y, z], i) => {
            const last = i === r.path.length - 1;
            const seal = last ? out.get(`checkpoint:${r.id}`) ?? out.get(`goal:${r.id}`) : undefined;
            out.set(`p:${r.id}:${x},${y},${z}`, {
              pos: [seal?.pos[0] ?? x * CELL, y * CELL + (last ? 0.535 : 0.522), seal?.pos[2] ?? z * CELL],
              kind: 'route', scale: seal?.scale ?? 1,
              mesh: last ? 'arrival' : 'step', color,
            });
          });
        }
      }
      return out;
    }

    /** Reconcile only hover markers. Hovering never changes the draft or world,
     * so it must not rebuild preview voxels, validation or the full visual map. */
    function addHighlights(desired: Map<string, VisualSpec>): void {
      if (pinnedPick) {
        desired.set('h:pin', { pos: worldPos(pinnedPick), kind: 'pin', scale: 1.045, mesh: 'shell' });
      }
      if (hover) {
        const level = session.level;
        for (const [x, y, z] of controlledLine(hover.view, hover.cell, level.size)) {
          const k = key3(x, y, z);
          desired.set(`h:${k}`, {
            pos: [x * CELL, y * CELL, z * CELL],
            kind: 'hover', scale: 1.08, mesh: 'shell',
          });
        }
      }
    }

    function syncHover(): void {
      const desired = new Map<string, VisualSpec>();
      addHighlights(desired);
      for (const [id, v] of visuals) {
        if (id.startsWith('h:') && !desired.has(id)) {
          world.despawn(v.entity).unwrap();
          visuals.delete(id);
        }
      }
      for (const [id, spec] of desired) {
        const existing = visuals.get(id);
        if (existing && sameSpec(existing.spec, spec)) continue;
        if (existing) { world.despawn(existing.entity).unwrap(); visuals.delete(id); }
        visuals.set(id, { entity: spawnVisual(id, spec), spec });
      }
    }

    /** Reconcile only what changed: hovering a pixel no longer rebuilds the world. */
    function syncVisuals(desired: Map<string, VisualSpec> = desiredVisuals()): void {
      for (const [id, v] of visuals) {
        if (!desired.has(id)) { removeVisual(v); visuals.delete(id); }
      }
      for (const [id, spec] of desired) {
        const existing = visuals.get(id);
        // Reuse the articulated tree through both a draft glance and a
        // committed walk, even when its new logical cell is different.
        if (existing?.rig && existing.spec.mesh === spec.mesh && existing.spec.color === spec.color) {
          existing.spec = spec;
          continue;
        }
        if (existing && sameSpec(existing.spec, spec)) continue;
        if (existing) { removeVisual(existing); visuals.delete(id); }
        visuals.set(id, spawnVisualTree(id, spec));
      }
    }

    /* ------------------------------------------------------------------ *
     * World reconstruction + resident walking (presentation only).        *
     * The committed GameSession state is authoritative and updates at      *
     * once; these poses are transient Transform overrides on top of the     *
     * reconciled entity map. Nothing here can change game logic.           *
     * ------------------------------------------------------------------ */

    function writeTransform(
      entity: EntityHandle,
      pos: [number, number, number],
      scale: [number, number, number],
    ): void {
      world.set(entity, Transform, { pos, scale }).unwrap();
    }

    function specScale(spec: VisualSpec): [number, number, number] {
      return [spec.scale, spec.scale, spec.scale];
    }

    function restoreVisual(id: string): void {
      const v = visuals.get(id);
      if (v) writeTransform(v.entity, v.spec.pos, specScale(v.spec));
    }

    const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
    /** Ease-out-back: a small landing overshoot gives the reconstruction a
     *  physical, toy-like settle without changing the committed world state. */
    const grow = (p: number): number => {
      const c1 = 0.7, c3 = c1 + 1;
      return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2;
    };

    function poseFigure(v: VoxelVisual, pos = v.spec.pos, size = v.spec.scale, walk?: ReturnType<typeof sampleWalk>,
      cheer?: ReturnType<typeof arrivalPose>): void {
      const rig = v.rig!;
      // Discard the previous turn as well as stopping the clock. Otherwise
      // re-enabling motion can revive a glance at a bridge that no longer exists.
      if (skipAnimation) rig.gaze = 0;
      const pose = residentPose(rig.shape, skipAnimation ? null : motionTime, rig.gaze, walk);
      if (cheer) {
        pose.stretch += cheer.stretch;
        pose.wave = Math.max(pose.wave, cheer.wave);
        pose.paw += cheer.paw;
        pose.tilt += 0.14 * cheer.wave;
      }
      const previous = rig.pose;
      for (const part of rig.joints) {
        const { joint, entity } = part;
        if (previous) {
          if (joint === 'eyes' && previous.eye === pose.eye) continue;
          if ((joint === 'footL' || joint === 'footR') && previous.stride === pose.stride) continue;
          if ((joint === 'pawL' || joint === 'pawR') && previous.stride === pose.stride
            && previous.land === pose.land && previous.paw === pose.paw && previous.wave === pose.wave) continue;
        }
        const transform = jointTransform(joint, pose, joint === 'body' ? pos : part.pos, size);
        world.set(entity, Transform, transform).unwrap();
      }
      rig.pose = pose;
    }

    function idleFigures(): void {
      for (const r of session.progress.residents) {
        const v = visuals.get(`r:${r.id}`);
        if (v?.rig) poseFigure(v);
      }
    }

    function postAnim(
      phase: AnimationPhase['phase'],
      moving: string[],
      voxels: number,
      sample: NonNullable<AnimationPhase['telemetry']> | null,
    ): void {
      if (!port) return;
      const msg: AnimationPhase = {
        kind: 'anim', version: UNDRAWN_PROTOCOL_VERSION, phase, moving, voxels,
      };
      // Production frames carry no test-only coordinates at all.
      if (telemetryEnabled && sample) msg.telemetry = sample;
      port.postMessage(msg);
    }

    /**
     * Drop temporary visuals and restore every reconciled entity to its
     * committed pose. When an animation ends naturally, replay any queued
     * state-changing input BEFORE announcing "settled", so the UI's settled
     * render sees the NEW level/state and cannot flash the old clear plate.
     * `flush=false` is used when a new rewrite starts or during teardown.
     */
    function settleAnimation(flush = true): void {
      const a = anim;
      if (!a) return;
      anim = undefined;
      for (const light of a.lights.values()) world.despawn(light).unwrap();
      if (a.cheerAt !== undefined) applyCamera(false);
      for (const item of a.appearing) {
        restoreVisual(item.id);
        restoreVisual(item.shadowId);
      }
      for (const f of a.vanishing) {
        world.despawn(f.entity).unwrap();
        if (f.shadow) world.despawn(f.shadow.entity).unwrap();
      }
      idleFigures();
      for (const r of session.progress.residents) {
        restoreVisual(`r:${r.id}:contact`);
      }
      if (flush && !disposing && pendingInput) {
        const queued = pendingInput;
        pendingInput = undefined;
        handle(queued);
      }
      // A queued commit may already have started a fresh animation.
      if (!anim) postAnim('settled', [], 0, null);
    }

    /** Recompute the entire animated pose for the current time. */
    function applyFrame(): void {
      const a = anim;
      if (!a) return;
      for (const item of a.appearing) {
        const v = visuals.get(item.id);
        if (!v) continue; // entity gone: reconciliation owns it now
        const p = clamp01((a.t - item.delay) / ANIM.appear);
        const s = Math.max(0.001, grow(p));
        writeTransform(v.entity,
          [item.pos[0], item.pos[1] + (1 - p) * 0.9, item.pos[2]],
          [item.scale[0] * s, item.scale[1] * s, item.scale[2] * s]);
        const shadow = visuals.get(item.shadowId);
        if (shadow) writeTransform(shadow.entity,
          shadow.spec.pos, [shadow.spec.scale * s, shadow.spec.scale * s, shadow.spec.scale * s]);
      }
      for (const f of a.vanishing) {
        const p = clamp01((a.t - f.delay) / ANIM.vanish);
        const s = Math.max(0.001, 1 - p * p);
        writeTransform(f.entity,
          [f.pos[0], f.pos[1] - p * 0.40, f.pos[2]],
          [f.scale[0] * s, f.scale[1] * s, f.scale[2] * s]);
        if (f.shadow) {
          const size = f.shadow.spec.scale * s;
          writeTransform(f.shadow.entity, f.shadow.spec.pos, [size, size, size]);
        }
      }
      // Include residents who are standing still. They need to make room
      // for an arriving neighbour even if their own path is empty.
      if (!a.walks.length) { idleFigures(); return; }
      const positions = session.progress.residents.map(r => {
        const walk = a.walks.find(w => w.id === r.id);
        const [x, y, z] = r.position;
        const step = walk ? sampleWalk(walk.path, a.t - walk.delay) : undefined;
        return { id: r.id, step, x: step?.x ?? x, y: step?.y ?? y, z: step?.z ?? z };
      });
      const celebrating = a.cheerAt !== undefined && a.t > a.cheerAt;
      if (celebrating) applyCamera(false);
      for (const [index, { id, x, y, z, scale, step }] of placeFigures(positions).entries()) {
        const figure = visuals.get(`r:${id}`);
        const cheer = celebrating && figure?.rig
          ? arrivalPose(figure.rig.shape, a.t - a.cheerAt! - index * CHEER_DELAY) : undefined;
        const hop = ((step?.hop ?? 0) + (cheer?.hop ?? 0)) * scale;
        if (figure?.rig) poseFigure(figure, [x, y + FOOT_Y + hop, z], scale, step, cheer);
        if (celebrating) {
          let light = a.lights.get(id);
          if (cheer) {
            const pos: [number, number, number] = [x, y + 0.55 + 0.06 * cheer.light, z];
            const radius = scale * 1.36 * cheer.light;
            if (!light) {
              light = spawnVisual(`arrival:${id}`, { kind: 'celebration', pos, scale: radius, mesh: 'arrival' });
              a.lights.set(id, light);
            } else writeTransform(light, pos, [radius, radius, radius]);
          } else if (light) {
            world.despawn(light).unwrap();
            a.lights.delete(id);
          }
        }
        const contact = visuals.get(`r:${id}:contact`);
        if (contact) {
          const size = 0.69 * scale * (1 - clamp01(hop / HOP_HEIGHT) * 0.28);
          writeTransform(contact.entity, [x, y + SHADOW_Y, z], [size, size, size]);
        }
      }
    }

    function reportAnimation(): void {
      const a = anim;
      if (!a) return;
      const active = a.walks.filter((w) =>
        a.t >= w.delay && a.t < w.delay + (w.path.length - 1) * ANIM.step);
      const first = active[0] ?? a.walks[0];
      let sample: NonNullable<AnimationPhase['telemetry']> | null = null;
      if (telemetryEnabled && first) {
        const p = sampleWalk(first.path, a.t - first.delay);
        sample = { id: first.id, x: +p.x.toFixed(3), z: +p.z.toFixed(3) };
      }
      const busy = a.appearing.filter((x) => a.t < x.delay + ANIM.appear).length
        + a.vanishing.filter((x) => a.t < x.delay + ANIM.vanish).length;
      postAnim(a.phase, active.map((w) => w.id), busy, sample);
      a.lastReport = a.t;
    }

    /** Derive a rewrite animation from the commit's voxel diff and BFS paths. */
    function startRebuild(
      before: WorldState,
      beforePositions: ReadonlyMap<string, Coord3>,
      result: CommitResult,
    ): void {
      settleAnimation(false);
      const after = session.world;
      const appearing: AppearSpec[] = [];
      result.diff.added.filter((k) => after.voxels.has(k)).forEach((key, i) => {
        const kind: VisualKind = after.fixed.has(key) ? 'fixed' : 'dynamic';
        appearing.push({
          id: `v:${key}:${kind}`,
          shadowId: `s:${key}`,
          pos: worldPos(key),
          scale: [1, 1, 1],
          delay: Math.min(i, 12) * ANIM.stagger,
        });
      });

      const vanishing: FadeSpec[] = [];
      result.diff.removed.filter((k) => !after.voxels.has(k)).forEach((key, i) => {
        const kind: VisualKind = before.fixed.has(key) ? 'fixed' : 'dynamic';
        const pos = worldPos(key);
        const spec: VisualSpec = {
          pos, kind, scale: 1, variant: cellVariant(key), mesh: kind === 'fixed' ? 'block' : 'bridge',
        };
        const oldShadow = visuals.get(`s:${key}`);
        // The fade owns the old contact shadow now; remove it from the
        // reconciled map so syncScene cannot despawn it a second time.
        if (oldShadow) visuals.delete(`s:${key}`);
        vanishing.push({
          entity: spawnVisual(`fade:${key}`, spec),
          shadow: oldShadow,
          pos, scale: [1, 1, 1],
          delay: Math.min(i, 12) * ANIM.stagger,
        });
      });

      const walks: WalkSpec[] = [];
      for (const def of session.level.residents) {
        const start = beforePositions.get(def.id);
        const tail = result.movements[def.id] ?? [];
        if (!start || tail.length === 0) continue;
        walks.push({
          id: def.id,
          path: [start, ...tail],
          delay: ANIM.walkStart + walks.length * ANIM.walkStagger,
        });
      }

      // A rewrite that changes a pixel but neither the voxels nor any path
      // still counts as a rewrite in the logic, but has nothing to animate.
      if (!appearing.length && !vanishing.length && !walks.length) {
        postAnim('settled', [], 0, null);
        return;
      }
      const rebuildEnd = Math.max(
        0,
        ...appearing.map((x) => x.delay + ANIM.appear),
        ...vanishing.map((x) => x.delay + ANIM.vanish),
      );
      const walkEnd = Math.max(
        0, ...walks.map((w) => w.delay + (w.path.length - 1) * ANIM.step),
      );
      const finish = Math.max(rebuildEnd, walkEnd) + ANIM.tail;
      const cheerAt = session.isComplete() ? finish : undefined;
      anim = {
        t: 0, cheerAt, lights: new Map(),
        duration: cheerAt === undefined ? finish
          : finish + CHEER_SECONDS + (session.progress.residents.length - 1) * CHEER_DELAY,
        rebuildEnd, appearing, vanishing, walks,
        phase: 'rebuild', lastPhase: 'rebuild', lastReport: -1,
      };
      applyFrame();
      reportAnimation();
    }

    function stepAnimation(dt: number): void {
      const a = anim;
      // Paused: time stops. Not "skip to the end" — the pause is a
      // promise that nothing moved while the player was away.
      if (paused || skipAnimation) return;
      const delta = Math.min(Math.max(dt, 0), 0.1);
      motionTime += delta;
      for (const r of session.progress.residents) {
        const v = visuals.get(`r:${r.id}`);
        if (!v?.rig) continue;
        // Keep looking at the bridge as it forms. The walking pose takes
        // over the turn once the first step begins.
        const waiting = a?.walks.find(w => w.id === r.id && a.t < w.delay);
        const target = waiting ? glance(waiting.path[0], waiting.path[1]) : v.spec.gaze ?? 0;
        v.rig.gaze += (target - v.rig.gaze) * (1 - Math.exp(-12 * delta));
      }
      if (!a) {
        if (motionTime - lastIdle >= 1 / 30 - 0.001) {
          idleFigures();
          lastIdle = motionTime;
        }
        return;
      }
      // A backgrounded tab can deliver a multi-second frame on return. The old
      // 0.1s clamp then played the remaining animation in slow motion and the
      // closing plate hung; a long gap is a request to catch up, not to wait.
      if (dt > 0.5) { settleAnimation(); return; }
      a.t = Math.min(a.duration, a.t + delta);
      if (a.t >= a.duration) { settleAnimation(); return; }
      applyFrame();
      const walking = a.walks.some((w) =>
        a.t >= w.delay && a.t < w.delay + (w.path.length - 1) * ANIM.step);
      // Never fall back from "walking" to "rebuild" in the tail frames: the
      // closing beat belongs to the residents, not to a zero-voxel rebuild.
      a.phase = a.t >= a.rebuildEnd && (walking || a.lastPhase === 'walking')
        ? 'walking' : 'rebuild';
      if (a.phase !== a.lastPhase || a.t - a.lastReport >= ANIM.reportEvery) {
        a.lastPhase = a.phase;
        reportAnimation();
      }
    }

    /** Re-reconciliation during hover/toggles must replay the current frame,
     *  otherwise a rebuilt entity would pop to its final pose for one frame. */
    function syncScene(
      preview: WorldState,
      check: CommitCheck,
      reach: readonly ReachPreview[],
    ): void {
      if (pinnedPick && !preview.voxels.has(pinnedPick) && !session.world.voxels.has(pinnedPick)) clearPick();
      pickBoxes = Array.from(new Set([...preview.voxels, ...session.world.voxels]),
        key => ({ key, center: worldPos(key) }));
      syncVisuals(desiredVisuals(preview, check, reach));
      if (anim) applyFrame();
      else idleFigures();
    }

    /** Immutable, level-authored facts. Sent ONCE per level instead of being
     *  rebuilt and re-shipped inside every snapshot. */
    function staticInfo(): LevelStatic {
      const level = session.level;
      const w = session.world;
      const viewShape = {} as LevelStatic['viewShape'];
      for (const view of ['F', 'T', 'S'] as const) {
        viewShape[view] = {
          editable: level.editable[view].map(([a, b]) => key2(a, b)),
          locked: [...w.locked[view]].sort(),
          fixedOn: (level.fixedOn[view] ?? []).map(([a, b]) => key2(a, b)),
        };
      }
      return {
        levelId: level.id,
        levelTitle: level.title,
        levelTheme: level.theme,
        endingLine: level.endingLine,
        size: [...level.size] as [number, number, number],
        mechanics: [...level.mechanics],
        intro: level.intro ?? '',
        fixedVoxels: [...w.fixed],
        protectedVoxels: [...w.protectedSpace],
        checkpointCount: level.residents.reduce((n, r) => n + r.checkpoints.length, 0),
        minWrites: level.minWrites,
        levelTabs: LEVELS.map((l) => ({ id: l.id, label: `${l.id} ${l.title}` })),
        // Phase quick-reference comes from the core pure function, which reads
        // the real gate row instead of assuming y=0.
        phases: levelPhases(level),
        viewShape,
      };
    }

    /** Emit the static block exactly ONCE per loaded level. A `ready` echo or
     *  a resize must not re-ship immutable data; a level switch changes the id
     *  and naturally sends a fresh block. */
    let staticSentFor = '';
    function sendStatic(): void {
      if (!port || staticSentFor === session.level.id) return;
      staticSentFor = session.level.id;
      port.postMessage({
        kind: 'static', version: UNDRAWN_PROTOCOL_VERSION, static: staticInfo(),
      } satisfies StaticMessage);
    }

    /**
     * The hint search is exact and therefore not free on the big levels (L06
     * measured ~250 ms before the search was grouped by world). It is asked for
     * from two places that both read the same committed state — the 提示 button
     * and the acceptance projection — so the answer is memoised on the state it
     * was computed from. Any rewrite, undo, reset or level change changes the
     * key, which is exactly when the advice stops being true.
     */
    let hintCache: { key: string; hint: Hint | undefined } | undefined;
    function currentHint(): Hint | undefined {
      const level = session.level;
      const editables: string[] = [];
      for (const view of ['F', 'T', 'S'] as const) {
        for (const [a, b] of level.editable[view]) {
          editables.push(session.world.drawings[view].cells.has(key2(a, b)) ? '1' : '0');
        }
      }
      const residents = session.progress.residents
        .map((r) => `${r.id}:${r.position.join(',')}:${r.checkpointIndex}:${r.arrived ? 1 : 0}`)
        .join('|');
      const key = `${level.id}|${editables.join('')}|${residents}`;
      if (hintCache?.key === key) return hintCache.hint;
      const hint = nextHint(level, session.world.drawings, session.progress.residents);
      hintCache = { key, hint };
      return hint;
    }

    /**
     * Answer a hint request with the first rewrite of a shortest solution from
     * the COMMITTED world. The engine never applies it: the player still toggles
     * the cells and presses 改写世界, so a hint can never cost or save a write.
     */
    function sendHint(): void {
      if (!port) return;
      const hint = currentHint();
      port.postMessage({
        kind: 'hint',
        version: UNDRAWN_PROTOCOL_VERSION,
        cells: hint ? hint.cells.map((c) => ({ view: c.view, a: c.a, b: c.b, on: c.on })) : [],
        remaining: hint ? hint.remaining : 0,
        effect: hint
          ? { advanced: [...hint.effect.advanced], arrived: [...hint.effect.arrived] }
          : { advanced: [], arrived: [] },
      } satisfies HintMessage);
    }

    /** Editable pixel keys, built once per level (they are authored data). */
    let editableKeysCache: { levelId: string; keys: Set<string> } | undefined;
    function editableKeysFor(level: { id: string; editable: Record<ViewKind, readonly (readonly [number, number])[]> }): Set<string> {
      if (editableKeysCache?.levelId === level.id) return editableKeysCache.keys;
      const keys = new Set<string>();
      for (const view of ['F', 'T', 'S'] as const) {
        for (const [a, b] of level.editable[view]) keys.add(`${view}:${key2(a, b)}`);
      }
      editableKeysCache = { levelId: level.id, keys };
      return keys;
    }

    function sendState(
      preview: WorldState = session.previewWorld(),
      check: CommitCheck = session.validateDraft(preview),
      reach: readonly ReachPreview[] = session.previewReach(preview, check),
      resumedHints?: number,
    ): void {
      if (!port) return;
      const w = session.world;
      const draft = session.draft;
      const level = session.level;
      // Only the mutable part of each drawing changes between snapshots; the
      // editable / locked / fixedOn shape lives in the once-per-level static
      // message and is merged back by the UI realm.
      const viewData = {} as EngineToUi['views'];
      for (const view of ['F', 'T', 'S'] as const) {
        viewData[view] = { cells: [...draft[view]].sort() };
      }
      // Editable keys are level-authored and never change within a level, so
      // they are built once per level instead of on every snapshot.
      const editableKeys = editableKeysFor(level);
      // Locked-on pixels that are already lit but not yet effective are the
      // FIRST tutorial of L01 ("why is the world empty?"). Keep them in a
      // separate channel so the teaching card can use them without flooding
      // the hint line with a big level's fixed-on T cells.
      const allIneffective = ineffectivePixels(drawingsFromDraft(draft), level.size).sort();
      const ineffective = allIneffective.filter((k) => editableKeys.has(k));
      const ineffectiveLocked = allIneffective.filter((k) => !editableKeys.has(k));

      const draftCells: EngineToUi['draftCells'] = [];
      for (const view of VIEWS) for (const [a, b] of level.editable[view]) {
        const k = key2(a, b);
        const on = draft[view].has(k);
        if (on !== w.drawings[view].cells.has(k)) draftCells.push({ view, a, b, on });
      }
      const state: EngineToUi = {
        checkpoint: session.checkpoint(), resumedHints, draftCells,
        kind: 'state',
        version: UNDRAWN_PROTOCOL_VERSION,
        levelId: level.id,
        cameraDistance: Math.round(fitDistance() * 100) / 100,
        cameraAspect: Math.round(cam.aspect * 1000) / 1000,
        // Only a pristine board can show the last rewrite's diagnosis.
        // A new stroke has its own live feedback and needs no second BFS.
        ...(session.progress.writes > 0 && !draftCells.length && !session.isComplete()
          ? routeFeedback(level, session.progress, w)
          : { stuck: [], routeGaps: [] }),
        views: viewData,
        voxels: [...w.voxels].sort(),
        dynamic: [...w.dynamic].sort(),
        // Fixed blocks are immutable authored data, so a draft can only ever
        // differ in DYNAMIC voxels: +N/-N intentionally counts those only.
        previewAdded: [...preview.dynamic].filter((k) => !w.dynamic.has(k)).sort(),
        previewRemoved: [...w.dynamic].filter((k) => !preview.dynamic.has(k)).sort(),
        conflicts: [...check.conflictCells].sort(),
        conflictReasons: session.draftBlockers(preview, check),
        ineffective,
        ineffectiveLocked,
        hasChanges: session.hasDraftChanges,
        draftEditCount: session.draftEditCount,
        canUndoDraft: session.canUndoDraft,
        residents: session.progress.residents.map((r) => {
          const def = level.residents.find((x) => x.id === r.id)!;
          return {
            id: r.id,
            color: residentColor(def.color),
            shape: residentShape(level.residents.findIndex((x) => x.id === r.id)),
            position: [...r.position] as [number, number, number],
            arrived: r.arrived,
          };
        }),
        // The commit's own BFS, run one step early against the draft world. The
        // rail uses it to say "this rewrite moves nobody" before a write is
        // spent; the 3D route markers are drawn from the same answer, so the
        // caller passes the one it already computed instead of running it twice.
        reach: reach.map((r) => ({
          id: r.id, steps: r.path.length, arrived: r.arrived,
        })),
        writes: session.progress.writes,
        complete: session.isComplete(),
        message,
        messageSeq,
        canUndo: session.canUndo,
      };
      port.postMessage(state);
    }

    /**
     * Official acceptance read projection. `forgeax project play` reads this
     * through `play.state('undrawn.session')`; it is a read-only view of the
     * committed session, never a test hook that mutates game logic. Registered
     * only on the development host (gameProjection is DEV-only).
     */
    function readSession() {
      const w = session.world;
      const level = session.level;
      return {
        levelId: level.id,
        levelTitle: level.title,
        writes: session.progress.writes,
        minWrites: level.minWrites,
        complete: session.isComplete(),
        hasDraftChanges: session.hasDraftChanges,
        draftEditCount: session.draftEditCount,
        canUndoDraft: session.canUndoDraft,
        canUndo: session.canUndo,
        voxels: w.voxels.size,
        dynamic: w.dynamic.size,
        presentation: {
          arrivalLights: anim?.lights.size ?? 0,
          arrivalZoom: arrivalZoom(),
          stages: [...visuals.values()].filter((v) => v.spec.mesh === 'plinth').length,
          blockContactShadows: [...visuals.keys()].filter((id) => id.startsWith('s:')).length,
          residentFigures: [...visuals.keys()].filter((id) => /^r:[^:]+$/.test(id)).length,
          figures: session.progress.residents.map(r => {
            const v = visuals.get(`r:${r.id}`);
            const spec = v?.spec;
            return { id: r.id, pos: spec?.pos ?? [], shape: spec?.mesh ?? '', scale: spec?.scale ?? 0,
              pose: v?.rig?.pose ?? null, joints: v?.rig?.joints.length ?? 0, gaze: v?.rig?.gaze ?? 0 };
          }),
          draftShells: [...visuals.values()].filter(v => v.spec.mesh === 'shell' && v.spec.kind !== 'hover' && v.spec.kind !== 'pin')
            .map(v => v.spec.kind),
          destinations: [...visuals.entries()].filter(([, v]) => v.spec.mesh === 'goal' || v.spec.mesh === 'checkpoint')
            .map(([id, v]) => ({ id, color: v.spec.color!, pos: v.spec.pos })),
          residentContactShadows: [...visuals.keys()].filter((id) => id.startsWith('r:') && id.endsWith(':contact')).length,
          /** Draft-time route pads: one per cell a resident would walk. */
          routePads: [...visuals.keys()].filter((id) => id.startsWith('p:')).length,
          materialVariants: [...new Set([...visuals.values()]
            .filter((v) => v.spec.variant !== undefined)
            .map((v) => `${v.spec.kind}:${v.spec.variant}`))].sort(),
          temporaryFades: anim?.vanishing.length ?? 0,
        },
        residents: session.progress.residents.map((r) => {
          const index = level.residents.findIndex((x) => x.id === r.id);
          return {
            id: r.id,
            position: [...r.position] as [number, number, number],
            checkpointIndex: r.checkpointIndex,
            arrived: r.arrived,
            /** What the 3D marker is coloured and shaped as right now. */
            color: residentColor(level.residents[index]!.color),
            shape: residentShape(index),
          };
        }),
        conflictReasons: [...session.draftBlockers()],
        // Acceptance reads for the two draft-time aids: what the draft would
        // make each resident do, and what a hint would ask for right now.
        reach: session.previewReach()
          .map((r) => ({ id: r.id, steps: r.path.length, arrived: r.arrived })),
        hint: (() => {
          const hint = currentHint();
          return hint
            ? {
              cells: hint.cells.map((c) => `${c.view}:${c.a},${c.b}:${c.on ? 'on' : 'off'}`),
              remaining: hint.remaining,
              effect: { advanced: [...hint.effect.advanced], arrived: [...hint.effect.arrived] },
            }
            : null;
        })(),
        animation: anim?.phase ?? 'settled',
        /** Seconds the current presentation animation has played. A pause must
         *  hold this number still, which is what the acceptance step reads. */
        animationTime: anim ? Math.round(anim.t * 1000) / 1000 : 0,
        /** The voxel the pick shows ("x,y,z"), or null. */
        pick: shownPick(),
        /** True when a tap holds that voxel rather than the pointer. */
        pickPinned: pinnedPick !== null,
        pinPosition: visuals.get('h:pin')?.spec.pos ?? null,
        pickFixed: w.fixed.has(shownPick() ?? ''),
        /** Colour-vision assistance is on (safe palette + silhouettes). */
        cvd: cvdMode,
        /**
         * The camera the player is holding right now. A gesture that reaches no
         * further than the UI would look identical here, so the touch
         * acceptance reads the engine instead of trusting the DOM.
         */
        camera: {
          yaw: Math.round(cam.yaw * 1000) / 1000,
          pitch: Math.round(cam.pitch * 1000) / 1000,
          /** The authored zoom; `fitted` is what the framing actually used. */
          distance: Math.round(cam.distance * 100) / 100,
          fitted: Math.round(fitDistance() * 100) / 100,
          /** How much of the canvas the 3D strip really shows. */
          visible: Math.round(cam.visible * 1000) / 1000,
          visibleY: Math.round(cam.visibleY * 1000) / 1000,
          target: cam.target.map((v) => Math.round(v * 1000) / 1000),
        },
        message,
      };
    }

    function refresh(msg = message, resumedHints?: number): void {
      setMessage(msg);
      // One draft-derived world, one validation and one reach preview per
      // refresh, shared by the 3D scene and the UI snapshot.
      const preview = session.previewWorld();
      const check = session.validateDraft(preview);
      const reach = session.previewReach(preview, check);
      syncScene(preview, check, reach);
      sendState(preview, check, reach, resumedHints);
    }

    function applyCommit(): void {
      // Capture the pre-commit presentation facts BEFORE commit() replaces
      // the world and advances every resident along its BFS path.
      const before = session.world;
      const beforePositions = new Map<string, Coord3>(
        session.progress.residents.map((r) => [r.id, [...r.position] as Coord3]),
      );
      const result: CommitResult = session.commit();
      if (result.noChange || !result.ok) {
        refresh(result.sameWorld
          ? '这次改写不会改变世界：换一处像素，让世界真的发生变化'
          : result.noChange
            ? '图纸没有变化，先点亮或熄灭一个像素'
            : result.check.reasons.join('；') || '此改写不满足关卡约束');
        return;
      }
      setMessage(session.isComplete() ? '所有居民已抵达' : '世界已重构');
      const preview = session.previewWorld();
      const check = session.validateDraft(preview);
      const reach = session.previewReach(preview, check);
      // Start first so disappearing blocks can adopt their old contact shadows
      // before reconciliation removes the committed visuals.
      if (!skipAnimation) startRebuild(before, beforePositions, result);
      syncScene(preview, check, reach);
      // Order matters: the animation phase reaches the UI BEFORE the new
      // state, so the completion beat can wait for the residents instead of
      // showing "arrived" while the figure is still standing at its start.
      sendState(preview, check, reach);
    }

    function centerCamera(): void {
      const [sx, sy, sz] = session.level.size;
      cam.target = [(sx - 1) * CELL / 2, (sy - 1) * CELL / 2 + TARGET_Y_OFFSET, (sz - 1) * CELL / 2];
      // Sy matters for the tall L03 (blocks reach y=4): framing only by the
      // floor plan used to crop the upper blocks.
      const span = Math.max(sx, sz, sy * 1.2);
      // Levels 01/02 are a single short row of blocks, but were framed at the
      // same distance as the 7x7 levels: a few cubes adrift in an empty field.
      // Bring the camera in and turn slightly toward the x axis so the row
      // spans more of the frame. Large levels keep the proven 1.85 spacing
      // (1.55 cropped their outer blocks), so the tighter framing is safe.
      const compact = span <= 3;
      cam.distance = compact ? 6.1 : Math.max(10, span * 1.85);
      cam.base = cam.distance;
      cam.yaw = compact ? 0.68 : Math.PI / 4;
      cam.pitch = compact ? 0.82 : 0.90;
    }

    /**
     * The authored distances were tuned on a wide viewport where the rail
     * covers about a third of the canvas. A phone-width strip shows less than
     * half of the canvas, so the same distance crops the level's left and
     * right corners. Pull the camera back by exactly the factor that makes the
     * footprint's projected width fit the VISIBLE strip, never closer than the
     * authored framing, and never more than MAX_PULLBACK (beyond that the
     * subject stops reading as a drawing).
     *
     * Two corrections the first version lacked:
     * - PERSPECTIVE. The strip's half-width in tan units is measured at the
     *   target depth, but the footprint's nearest corner is closer than the
     *   target, so it projects wider. The camera must first clear that depth
     *   (`nearDepth`) before the lateral fit can hold; without it the near
     *   blocks were still cropped on any viewport, wide or narrow.
     * - VERTICAL. The vertical fov is fixed, so vertical framing does not
     *   depend on the aspect, but it does depend on the pitch: the near corner
     *   drops below the target and the tallest block rises above it. Both are
     *   held inside the frame with the same margin.
     */
    function fitDistance(): number {
      const [sx, sy, sz] = session.level.size;
      const footprint = Math.max(sx, sz) * CELL;
      // A square footprint rotated by yaw projects to side * (|cos| + |sin|)
      // both across the view and along it, so one half extent serves both.
      const halfExtent =
        (footprint * (Math.abs(Math.cos(cam.yaw)) + Math.abs(Math.sin(cam.yaw)))) / 2;
      // tan of the half-angle the visible strip subtends: the vertical fov
      // spans the canvas height, so the strip's half-width in tan units is
      // tan(fov / 2) * visibleWidth / canvasHeight.
      const tanHalfFov = Math.tan(Math.PI / 8);
      const tanVisible = tanHalfFov * cam.aspect * Math.max(0.15, Math.min(1, cam.visible));
      // Ground depth of the nearest corner, measured along the view axis.
      const nearDepth = halfExtent * Math.cos(cam.pitch);
      const lateral = nearDepth + (halfExtent * FIT_MARGIN) / tanVisible;
      // The vertical fov spans the canvas height, so a phone whose editor
      // covers the bottom four fifths of it must fit the same field into the
      // strip that is left: without visibleY the near half of the level was
      // simply hidden behind the editor.
      //
      // FIT_MARGIN belongs in the numerator here, exactly as in `lateral`:
      // putting it in the strip's tan made the near corner land 12% OUTSIDE
      // the strip, which is what cut the bottom block off on a phone.
      const tanStripY = tanHalfFov * Math.max(0.15, Math.min(1, cam.visibleY));
      const vertical = nearDepth + (halfExtent * Math.sin(cam.pitch) * FIT_MARGIN) / tanStripY;
      // The camera targets the stack's centre, so only half the stack plus a
      // block's cap (and a resident's head) rises above it.
      const crown = ((((sy - 1) * CELL) / 2 + 0.75) * FIT_MARGIN) / tanStripY;
      let needed = Math.max(lateral, vertical, crown);
      // The plinth extends a cell past the playable grid. Project its four
      // corners independently so a short opening row keeps its close-up,
      // while the near edge stays above the editor in a shallow viewport.
      // Use the home centre, so deliberate panning and zooming still work.
      const halfX = (sx / 2 + FLOOR_PAD) * CELL;
      const halfZ = (sz / 2 + FLOOR_PAD) * CELL;
      const bottom = FLOOR_TOP - DECK_DEPTH - ((sy - 1) * CELL / 2 + TARGET_Y_OFFSET);
      const sinYaw = Math.sin(cam.yaw), cosYaw = Math.cos(cam.yaw);
      const sinPitch = Math.sin(cam.pitch), cosPitch = Math.cos(cam.pitch);
      for (let x = -halfX; x <= halfX; x += 2 * halfX) {
        for (let z = -halfZ; z <= halfZ; z += 2 * halfZ) {
          const along = x * sinYaw + z * cosYaw;
          const depth = along * cosPitch + bottom * sinPitch;
          const right = x * cosYaw - z * sinYaw;
          const up = bottom * cosPitch - along * sinPitch;
          needed = Math.max(needed, depth + 1.04 * Math.max(Math.abs(right) / tanVisible, Math.abs(up) / tanStripY));
        }
      }
      const factor = Math.min(MAX_PULLBACK, Math.max(1, needed / cam.base));
      return cam.distance * factor;
    }

    // A temporary lens change leaves player pan, orbit and zoom intact.
    function arrivalZoom(): number {
      if (anim?.cheerAt === undefined || anim.t <= anim.cheerAt) return 0;
      const progress = (anim.t - anim.cheerAt) / (anim.duration - anim.cheerAt);
      return 0.028 * Math.sin(Math.PI * progress) ** 2;
    }

    function applyCamera(notify = true): void {
      if (!cameraEntity) return;
      const { yaw, pitch, target } = cam;
      const distance = fitDistance() * (1 - arrivalZoom());
      const pos: [number, number, number] = [
        target[0] + distance * Math.cos(pitch) * Math.sin(yaw),
        target[1] + distance * Math.sin(pitch),
        target[2] + distance * Math.cos(pitch) * Math.cos(yaw),
      ];
      world.set(cameraEntity, Transform, {
        pos,
        quat: quat.fromLookAt(quat.create(), pos, target, [0, 1, 0]),
      }).unwrap();
      // Publish the heading on its own channel. Rotation/pan are live gestures
      // that intentionally skip the heavy world snapshot, so the compass needs
      // this small dedicated message to stay in sync with the actual camera.
      if (notify && port) {
        const heading: CameraHeading = {
          kind: 'heading', version: UNDRAWN_PROTOCOL_VERSION,
          yaw: Math.round(cam.yaw * 1000) / 1000,
          pitch: Math.round(cam.pitch * 1000) / 1000,
          distance: Math.round(distance * 100) / 100,
          aspect: Math.round(cam.aspect * 1000) / 1000,
        };
        port.postMessage(heading);
      }
    }

    function onMessage(event: MessageEvent): void {
      const msg = parseUiMessage(event.data);
      if (msg) handle(msg);
    }

    function handle(msg: UiToEngine): void {
      if (msg.kind === 'pause') { paused = msg.paused; return; }
      // A paused world takes no input. The one exception is a viewport resize,
      // which only keeps the projection honest while the player is away.
      if (paused && !(msg.kind === 'camera' && msg.action === 'aspect')) return;
      // A solved page remains inspectable. A late pointer or queued paint
      // must not create an invisible draft behind its completion card.
      if ((msg.kind === 'toggle' || msg.kind === 'paint' || msg.kind === 'commit') && session.isComplete()) return;
      // Queue world-changing input until the current walk/rebuild settles.
      // Hover and camera moves stay live: they only touch presentation.
      if (anim && STATE_CHANGES.has(msg.kind)) { pendingInput = msg; return; }
      switch (msg.kind) {
        case 'motion':
          if (skipAnimation === msg.reduced) break;
          skipAnimation = msg.reduced;
          if (skipAnimation && anim) settleAnimation();
          else idleFigures();
          break;
        case 'ready':
          telemetryEnabled = msg.telemetry === true;
          skipAnimation = msg.reducedMotion === true;
          centerCamera(); applyCamera(); sendStatic(); refresh('');
          break;
        case 'toggle':
          if (session.toggle(msg.view, [msg.a, msg.b])) refresh('');
          break;
        case 'paint':
          if (session.setPixel(msg.view, [msg.a, msg.b], msg.on)) refresh('');
          break;
        case 'hover':
          hover = msg.view ? { view: msg.view, cell: [msg.a, msg.b] } : undefined;
          syncHover();
          break;
        case 'hoverEnd':
          // A real "leave" message: no more fake null/0/0 coordinates.
          hover = undefined;
          syncHover();
          break;
        case 'commit': applyCommit(); break;
        case 'hint': sendHint(); break;
        case 'pick': sendPick(msg.u, msg.v, msg.pin === true); break;
        case 'pickEnd':
          // A real "leave": a hover must not outlive the pointer. A pin is the
          // player's own claim and stays until it is released.
          hoverPick = null;
          answerPick();
          break;
        case 'pickClear': clearPick(); break;
        case 'palette':
          if (cvdMode === msg.cvd) break;
          // The residents and their destination seals change colour, so this is a full
          // reconcile, not a material swap.
          cvdMode = msg.cvd;
          refresh();
          break;
        case 'undo':
          settleAnimation(false);
          if (session.canUndoDraft) { session.undoDraft(); refresh('已撤销上一笔草稿'); break; }
          if (session.hasDraftChanges) { session.clearDraft(); refresh('已还原草稿'); break; }
          refresh(session.undo() ? '已撤销上一次改写' : '没有可撤销的改写');
          break;
        case 'draftUndo':
          refresh(session.undoDraft() ? '已撤销上一笔草稿' : '没有可撤销的草稿');
          break;
        case 'draftClear':
          refresh(session.clearDraft({ undoable: true }) ? '草稿已清空，可撤销恢复' : '草稿已经是空的');
          break;
        case 'reset':
          settleAnimation(false);
          clearPick();
          session.reset(); centerCamera(); applyCamera(); refresh('关卡已重置');
          break;
        case 'level': {
          if (!getLevel(msg.id)) { refresh(`没有第 ${msg.id} 关`); break; }
          settleAnimation(false);
          // A pin names a block of the world it was made in; the next world has
          // its own blocks, so the claim must not travel with the player.
          clearPick();
          const restored = msg.resume && GameSession.resume(msg.id, msg.resume);
          session = restored ?? new GameSession(msg.id);
          hover = undefined;
          centerCamera(); applyCamera(); sendStatic();
          // Generated pages (daily / practice) have no chapter number to quote.
          if (msg.resume) {
            refresh(restored ? '已继续上次的对局' : '上次的对局无法恢复，已重新开始本关', restored ? msg.resume.hints : 0);
            break;
          }
          refresh(isCampaignLevelId(msg.id)
            ? `第 ${msg.id} 关 · ${session.level.title}`
            : session.level.title);
          break;
        }
        case 'next': {
          // A daily or practice page has no successor: the UI asks for a fresh
          // practice id instead of asking for "the next level".
          const idx = LEVELS.findIndex((l) => l.id === session.level.id);
          if (idx < 0) { refresh('这一页没有下一页 · 菜单里可以再来一题'); break; }
          const next = LEVELS[idx + 1];
          if (next) {
            settleAnimation(false);
            clearPick();
            session = new GameSession(next.id);
            hover = undefined;
            centerCamera(); applyCamera(); sendStatic(); refresh(`第 ${next.id} 关 · ${next.title}`);
          } else refresh('已经是最后一关');
          break;
        }
        case 'camera':
          if (msg.action === 'reset') {
            centerCamera();
          } else if (msg.action === 'rotate') {
            cam.yaw -= msg.dx * 0.005;
            cam.pitch = Math.min(1.45, Math.max(0.25, cam.pitch + msg.dy * 0.005));
          } else if (msg.action === 'zoom') {
            cam.distance = Math.min(40, Math.max(4, cam.distance + msg.zoom * 0.01));
          } else if (msg.action === 'pan') {
            const k = fitDistance() * 0.0015;
            const right: [number, number, number] = [Math.cos(cam.yaw), 0, -Math.sin(cam.yaw)];
            const up: [number, number, number] = [
              -Math.sin(cam.pitch) * Math.sin(cam.yaw),
              Math.cos(cam.pitch),
              -Math.sin(cam.pitch) * Math.cos(cam.yaw),
            ];
            for (let i = 0; i < 3; i += 1) {
              cam.target[i] += (-msg.dx * right[i] + msg.dy * up[i]) * k;
            }
            // Pan used to be unbounded: the world could be dragged completely
            // out of view with no way back but "复位视角". Keep the camera
            // target within one level span of the authored centre.
            const [sx, sy, sz] = session.level.size;
            const origin = [(sx - 1) * CELL / 2, (sy - 1) * CELL / 2 - 0.08, (sz - 1) * CELL / 2];
            const limit = Math.max(sx, sz) * CELL * 0.75;
            for (let i = 0; i < 3; i += 1) {
              cam.target[i] = Math.min(origin[i] + limit,
                Math.max(origin[i] - limit, cam.target[i]));
            }
          } else {
            setCameraAspect(msg.width / msg.height);
            // The rail's share of the canvas can change without the window
            // changing size, so this is reported independently of the aspect.
            if (msg.visible !== undefined) cam.visible = msg.visible;
            // Same for the editor that sits UNDER the strip on a phone.
            if (msg.visibleY !== undefined) cam.visibleY = msg.visibleY;
            // Sampling density: the buffer can be smaller than the display's
            // physical pixels even though the aspect matches.
            if (msg.dpr !== undefined) {
              const buffer = gameHost.drawingBufferSize?.();
              const expected = msg.width * msg.dpr;
              syncSky(!!buffer && buffer.width > 0 && buffer.width < expected * 0.75);
            }
            // Camera-only updates use the lightweight heading channel below;
            // resending the full world here made window drags rebuild the UI.
          }
          applyCamera();
          break;
      }
    }

    ctx.effect(function* () {
      sceneRoot = world.spawn(
        { component: Transform, data: {} },
        { component: Name, data: { value: 'undrawn/root' } },
      ).unwrap();
      // Procedural dusk sky. Runtime-created (no GUID / pack cook needed), one
      // handle shared with the SkyboxBackground entity and released on teardown.
      // The skybox draws behind every voxel, so the backdrop gains a soft
      // vertical gradient and one warm halo without touching clearColor (which
      // stays as the pre-first-frame fallback).
      const skyHandleLocal = makeSky(false);
      skyHandle = skyHandleLocal;
      skySoft = false;
      // Match the projection to the real render target from frame one.
      const buffer = gameHost.drawingBufferSize?.();
      if (buffer && buffer.height > 0 && Number.isFinite(buffer.width)) {
        setCameraAspect(buffer.width / buffer.height);
      }
      // Scene basics: camera, lights, and a neutral clear colour.
      const camera = world.spawn(
        { component: Transform, data: {} },
        { component: ChildOf, data: { parent: sceneRoot } },
        { component: Name, data: { value: 'undrawn/camera' } },
        { component: Camera, data: cameraData(cam.aspect) },
      ).unwrap();
      cameraEntity = camera;
      setActiveCamera(world, camera);
      world.spawn(
        { component: Transform, data: { pos: [8, 16, 6] } },
        { component: ChildOf, data: { parent: sceneRoot } },
        { component: Name, data: { value: 'undrawn/sun' } },
        // A warm key from one side and blue sky fill across the other.
        { component: DirectionalLight, data: { direction: [-0.73, -1, 0.22], color: [1, 0.914, 0.785], intensity: 2.30 } },
      ).unwrap();
      world.spawn(
        { component: Transform, data: { pos: [-8, 7, -6] } },
        { component: ChildOf, data: { parent: sceneRoot } },
        { component: Name, data: { value: 'undrawn/rim-light' } },
        // A shadow-free cool rim separates rounded edges and figure heads from
        // the dusk backdrop without reintroducing the costly shadow-map path.
        { component: DirectionalLight, data: { direction: [0.6, -0.5, -0.74], color: [0.56, 0.75, 1.0], intensity: 0.64 } },
      ).unwrap();
      world.spawn(
        { component: ChildOf, data: { parent: sceneRoot } },
        { component: Name, data: { value: 'undrawn/skylight' } },
        // Lower ambient fill deepens the side faces, giving each cube a clear
        // light/dark split instead of a flat white silhouette.
        { component: Skylight, data: { color: [0.72, 0.83, 1.0], groundColor: [0.27, 0.30, 0.39], intensity: 0.52 } },
      ).unwrap();
      // Background-only skybox: the equirect gives the flat field a graded
      // dusk + halo. Skylight above deliberately stays a plain colour so the
      // voxel lighting is unchanged — only what's BEHIND the world is new.
      skyboxEntity = world.spawn(
        { component: ChildOf, data: { parent: sceneRoot } },
        { component: Name, data: { value: 'undrawn/skybox' } },
        { component: SkyboxBackground, data: {
          equirect: skyHandleLocal,
          mode: SKYBOX_MODE_CUBEMAP,
          rotation: [0, 0, 0, 1],
        } },
      ).unwrap();

      // The App host advances ECS schedules with its measured frame delta.
      // This is the ONLY place where presentation animation advances time;
      // no timers in the UI realm can desync the scene from the frame loop.
      world.addSystem(Update, {
        name: 'undrawn/frame',
        queries: [],
        fn: () => stepAnimation(world.getResource(Time).delta),
      }).unwrap();

      port?.addEventListener('message', onMessage);
      port?.start();
      // DEV-only acceptance projection; the release host has no gameProjection.
      const unregisterRead = gameHost.gameProjection?.registerRead({
        id: 'undrawn.session',
        title: 'UNDRAWN session',
        description: 'Committed three-view world, draft changes, resident progress and conflict reasons.',
        read: readSession,
      });
      centerCamera();
      applyCamera();
      sendStatic();
      refresh('');

      yield () => {
        // Teardown owns the ENTIRE scene subtree exactly once. Despawning
        // children (camera, lights, voxels, fades) before worldDespawnScene
        // would ask the ECS to destroy the same handles twice.
        disposing = true;
        pendingInput = undefined;
        unregisterRead?.();
        port?.removeEventListener('message', onMessage);
        world.removeSystem(Update, 'undrawn/frame').unwrap();
        anim = undefined;
        if (sceneRoot) worldDespawnScene(world, sceneRoot).unwrap();
        if (skyHandle) assets.release(skyHandle).unwrap();
        skyHandle = undefined;
        skyboxEntity = undefined;
        for (const h of Object.values(pieces)) assets.release(h).unwrap();
        for (const h of customMeshes.values()) assets.release(h).unwrap();
        customMeshes.clear();
        for (const parts of rigs.values()) for (const part of parts) assets.release(part.mesh).unwrap();
        rigs.clear();
        for (const h of matHandles) assets.release(h).unwrap();
        // Route pads are created lazily per resident colour and are just as
        // runtime-owned as the resident materials; without this they leaked on
        // every teardown (level reload in a host that remounts the plugin).
        for (const h of routeMats.values()) assets.release(h).unwrap();
        routeMats.clear();
        hintCache = undefined;
      };
    }, 'undrawn/engine');
  },
};

export default definePack({
  schemaVersion: '2.0.0', plugins: true,
  packageId: definePackageId('019fb7ce-5500-7000-8000-000000000000'),
  build: () => ok({
    'plugin/engine': {
      kind: 'plugin',
      module: { specifier: './engine.pack.ts', export: 'undrawnEngine' },
      config: {},
    },
  }),
});
