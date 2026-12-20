import { quat } from '@forgeax/engine/math';
import type { Coord3 } from '../core/types';
import type { Figure, Joint } from './miniatures';

type V3 = [number, number, number];
export const REST_YAW = 0.73;
export const STEP_SECONDS = 0.19;
export const LAND_SECONDS = 0.26;
export const HOP_HEIGHT = 0.098;

const ease = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
export const CHEER_SECONDS = 0.72;
export const CHEER_DELAY = 0.06;

/** Anticipate, launch, land, and settle. The feet stay planted during
 * compression. The smaller rabbit gets a little more air than the bear. */
export function arrivalPose(shape: Figure, elapsed: number) {
  if (elapsed <= 0 || elapsed >= CHEER_SECONDS) return;
  const flight = Math.min(1, Math.max(0, (elapsed - 0.12) / 0.34));
  const arc = 4 * flight * (1 - flight);
  const wave = ease(elapsed / 0.18) * ease((CHEER_SECONDS - elapsed) / 0.21);
  const crouch = ease(elapsed / 0.09) * ease((0.15 - elapsed) / 0.06)
    + ease((elapsed - 0.43) / 0.07) * ease((0.64 - elapsed) / 0.14);
  return {
    hop: arc * (shape === 'rabbit' ? 0.23 : shape === 'cat' ? 0.16 : 0.095),
    wave, paw: wave * Math.sin(23 * elapsed), stretch: 0.048 * arc - 0.115 * crouch,
    light: Math.sin(Math.PI * elapsed / CHEER_SECONDS),
  };
}

const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const bearing = (a: Coord3, b: Coord3) => Math.atan2(b[0] - a[0], b[2] - a[2]);

/** Only glance at the first step of an already visible route. */
export function glance(from: Coord3, next: Coord3) {
  return Math.sign(turn(REST_YAW, bearing(from, next))) * 0.50;
}

/** A step begins and ends with a planted foot. Turn a little before each
 * bend and follow through after it, including across the ±pi seam. */
export function sampleWalk(path: readonly Coord3[], elapsed: number) {
  const local = elapsed / STEP_SECONDS;
  const last = path.length - 1;
  const i = Math.max(0, Math.min(last - 1, Math.floor(local)));
  const f = Math.max(0, Math.min(1, local - i));
  const a = path[i], b = path[i + 1];
  const heading = bearing(a, b);
  const approach = ease((elapsed + 0.32) / 0.32);
  const sinceLanding = elapsed - last * STEP_SECONDS;
  const release = ease(sinceLanding / LAND_SECONDS);
  let yaw = heading;
  if (i > 0 && f < 0.35) {
    yaw += turn(heading, bearing(path[i - 1], a)) * (1 - ease((f + 0.35) / 0.7));
  } else if (i + 1 < last && f > 0.65) {
    yaw += turn(heading, bearing(b, path[i + 2])) * ease((f - 0.65) / 0.7);
  }
  const active = approach * (1 - release);
  const bounce = f === 1 ? 0 : Math.sin(f * Math.PI);
  const t = ease(f);
  return {
    x: a[0] + (b[0] - a[0]) * t,
    y: a[1] + (b[1] - a[1]) * t,
    z: a[2] + (b[2] - a[2]) * t,
    hop: HOP_HEIGHT * bounce,
    yaw: yaw + turn(yaw, REST_YAW) * (1 - active),
    active, stride: (i % 2 ? -1 : 1) * bounce,
    crouch: Math.sin(approach * Math.PI) + Math.sin(release * Math.PI),
    landing: Math.sin(release * Math.PI),
  };
}

type Walk = ReturnType<typeof sampleWalk>;
const beat = (t: number, length: number, start: number, hold: number, rise: number, fall: number) => {
  const local = t % length - start;
  return ease(local / rise) * (1 - ease((local - rise - hold) / fall));
};

/** Times are absolute in the ECS presentation clock, never accumulated
 * rotations. A palette change or a new mesh at the same time gives the same
 * pose. Passing null disables even small idle gestures for reduced motion. */
export function residentPose(shape: Figure, clock: number | null, gaze = 0, walk?: Walk) {
  const cat = shape === 'cat', rabbit = shape === 'rabbit';
  const t = clock === null ? 0 : clock + (cat ? 0 : rabbit ? 1.63 : 3.17);
  const active = walk?.active ?? 0;
  const stride = walk?.stride ?? 0;
  const crouch = walk?.crouch ?? 0;
  const land = walk?.landing ?? 0;
  const attention = clock === null ? 0 : gaze * (1 - active);
  const idle = (1 - active) * (1 - Math.abs(attention) * 1.8);
  const breath = Math.sin(t * (cat ? 2.9 : rabbit ? 3.46 : 2.35));
  const blink = Math.max(
    beat(t, 7.47, 1.35, 0.055, 0.073, 0.115),
    beat(t, 7.47, 5.61, 0.04, 0.064, 0.105),
    beat(t, 14.94, 5.95, 0.04, 0.064, 0.105),
  ) * (1 - active);
  const peek = idle * (beat(t, 8.7, 0.36, 0.57, 0.39, 0.54) - beat(t, 8.7, 4.3, 0.69, 0.51, 0.46));
  // Head pitch is relative to the horizon, independent of the camera.
  // Positive tips the nose down. Follow the path with a small nod on each step.
  const rest = cat ? 0.018 : rabbit ? 0.03 : 0.008;
  const glanceUp = beat(t, 9.4, 2.28, 0.19, 0.38, 0.47);
  const idlePitch = rest + 0.024 * breath - 0.115 * glanceUp + 0.035 * peek;
  const travelPitch = 0.03 + 0.056 * Math.abs(stride);
  const watching = Math.abs(attention) * 2;
  const pitch = (1 - active - watching) * idlePitch + active * travelPitch + watching * 0.1 - 0.045 * land;
  const flick = (side: number) => {
    const time = t + (side === 1 ? -0.19 : 0);
    const twitch = beat(time, 4.76, 0.73, 0.025, 0.1, 0.19) + 0.55 * beat(time, 4.76, 1.10, 0, 0.09, 0.15);
    return twitch * (rabbit ? 0.37 : cat ? 0.25 : 0.09) * idle;
  };
  const wave = shape === 'bear' ? beat(t, 7.2, 3.55, 0.76, 0.32, 0.35) * idle : 0;
  return {
    yaw: walk?.yaw ?? REST_YAW,
    stretch: 1 + 0.029 * breath * (1 - active) - 0.071 * crouch,
    pitch,
    look: 0.26 * peek + attention,
    tilt: -0.19 * peek + 0.08 * stride + 0.13 * wave,
    eye: 1 - 0.84 * blink,
    earL: flick(-1), earR: flick(1),
    flop: (rabbit ? -0.25 : 0) + (rabbit ? 0.18 : 0.077) * (breath * 0.25 - Math.abs(stride) + 1.4 * land),
    swish: (cat ? 0.34 : 0.12) * Math.sin(3.6 * t + 0.48 * Math.sin(t)) + 0.22 * stride,
    wave, paw: wave * Math.sin(13 * t), stride, land,
  };
}
export type Pose = ReturnType<typeof residentPose>;

/** All joints are local to their parent. Scaling the eyes in the face's
 * coordinate system keeps both catchlights attached through a full blink. */
export function jointTransform(joint: Joint, p: Pose, origin: V3, size = 1) {
  const [x, y, z] = origin;
  const side = joint.endsWith('L') ? -1 : 1;
  const swing = p.stride * side;
  const rotate = (pitch: number, yaw = 0, roll = 0) =>
    quat.fromEuler(quat.create(), pitch, yaw, roll, 'YXZ');
  switch (joint) {
    case 'body':
      return { pos: origin, quat: rotate(0, p.yaw), scale: [size, size * p.stretch, size] as V3 };
    case 'head':
      return { pos: origin, quat: rotate(p.pitch, p.look, p.tilt) };
    case 'eyes':
      return { pos: origin, scale: [1, p.eye, 0.5 + p.eye * 0.5] as V3 };
    case 'earL': case 'earR': {
      const flick = p[joint];
      return { pos: origin, quat: rotate(p.flop + flick * 0.58, 0, -side * flick) };
    }
    case 'footL': case 'footR':
      return { pos: [x, y + 0.034 * Math.max(0, swing), z + 0.084 * swing] as V3, quat: rotate(-swing * 0.32) };
    case 'pawL': case 'pawR': {
      const wave = side > 0 ? p.wave : 0;
      return { pos: origin, quat: rotate(0.95 * swing - 0.65 * wave - 0.55 * p.land, 0,
        side * (0.35 * p.land + 0.34 * Math.abs(swing)) + wave * 1.42 + (side > 0 ? 0.29 * p.paw : 0)) };
    }
    case 'tail':
      return { pos: origin, quat: rotate(p.swish * 0.42, p.swish, 0.08 * p.swish) };
  }
}
