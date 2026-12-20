import { describe, expect, it } from 'vitest';
import type { Coord3 } from '../../core/types';
import {
  arrivalPose, CHEER_SECONDS, glance, HOP_HEIGHT, jointTransform, LAND_SECONDS, residentPose, REST_YAW, sampleWalk, STEP_SECONDS,
} from '../resident-motion';

const route: Coord3[] = [[0, 2, 0], [1, 2, 0], [2, 2, 0]];

describe('resident motion', () => {
  it('launches from the floor and lands before the arrival wave finishes', () => {
    for (const shape of ['cat', 'rabbit', 'bear'] as const) {
      expect(arrivalPose(shape, 0)).toBeUndefined();
      expect(arrivalPose(shape, 0.09)).toMatchObject({ hop: 0 });
      expect(arrivalPose(shape, 0.09)!.stretch).toBeLessThan(0);
      expect(arrivalPose(shape, 0.29)!.hop).toBeGreaterThan(0.09);
      expect(arrivalPose(shape, 0.5)).toMatchObject({ hop: 0, wave: 1 });
      expect(arrivalPose(shape, CHEER_SECONDS)).toBeUndefined();
    }
  });


  it('blinks briefly at different times and separates the three gestures', () => {
    const times = Array.from({ length: 900 }, (_, i) => i / 100);
    const [cat, rabbit, bear] = (['cat', 'rabbit', 'bear'] as const)
      .map(shape => times.map(t => residentPose(shape, t)));
    for (const poses of [cat, rabbit, bear]) {
      expect(poses.filter(p => p.eye < 0.5).length).toBeGreaterThan(10);
      expect(poses.filter(p => p.eye < 0.5).length).toBeLessThan(70);
      expect(poses.every(p => p.eye > 0 && p.eye <= 1 && p.yaw === REST_YAW)).toBe(true);
      expect(poses.some(p => p.stretch > 1.02)).toBe(true);
      expect(poses.some(p => p.stretch < 0.98)).toBe(true);
    }
    expect(cat.some((p, i) => p.eye < 0.2 && rabbit[i].eye === 1 && bear[i].eye === 1)).toBe(true);
    expect(cat.some(p => p.swish > 0.3)).toBe(true);
    expect(rabbit.some(p => p.earL > 0.3 && p.earR === 0)).toBe(true);
    expect(bear.some(p => p.wave === 1)).toBe(true);
  });

  it('keeps an alert face and planted feet while previewing a legal path', () => {
    const right = glance(route[0], route[1]);
    const left = glance(route[1], route[0]);
    const pose = residentPose('cat', 2, right);
    expect(pose.look).toBeGreaterThan(0.4);
    expect(residentPose('cat', 2, left).look).toBeLessThan(-0.4);
    expect(jointTransform('footL', pose, [-1, 0, 0]).pos).toEqual([-1, 0, 0]);
    expect(pose.yaw).toEqual(REST_YAW);
  });

  it('looks ahead at rest, down at a route and forward while walking', () => {
    const right = glance(route[0], route[1]);
    const halfStep = sampleWalk(route, STEP_SECONDS / 2);
    for (const shape of ['cat', 'rabbit', 'bear'] as const) {
      const still = residentPose(shape, null);
      expect(still.pitch).toBeGreaterThanOrEqual(0);
      expect(still.pitch).toBeLessThan(0.04);
      const idle = Array.from({ length: 600 }, (_, i) => residentPose(shape, i / 30).pitch);
      expect(idle.filter(p => Math.abs(p) < 0.14).length).toBeGreaterThan(510);
      expect(Math.min(...idle)).toBeGreaterThan(-0.3);
      expect(Math.max(...idle) - Math.min(...idle)).toBeGreaterThan(0.1);
      for (const t of [0, 1.1, 2.7, 5.9]) {
        const watching = residentPose(shape, t, right);
        expect(watching.pitch).toBeGreaterThan(0.06);
        expect(watching.pitch).toBeLessThan(0.2);
        const walking = residentPose(shape, t, right, halfStep);
        expect(walking.pitch).toBeGreaterThanOrEqual(0);
        expect(walking.pitch).toBeLessThan(0.12);
      }
    }
  });

  it('plants at every waypoint, turns into travel, alternates paws and settles', () => {
    for (const [i, [x, y, z]] of route.entries()) {
      const step = sampleWalk(route, i * STEP_SECONDS);
      expect(step).toMatchObject({ x, y, z, hop: 0 });
      expect(Math.abs(step.stride)).toBe(0);
    }
    const first = sampleWalk(route, 0.5 * STEP_SECONDS);
    const second = sampleWalk(route, 1.5 * STEP_SECONDS);
    expect(first.yaw).toBeCloseTo(Math.PI / 2);
    expect(first.hop).toBeCloseTo(HOP_HEIGHT);
    expect(first.stride).toBeCloseTo(-second.stride);
    const pose = residentPose('cat', 2.1, 0, first);
    expect(jointTransform('footR', pose, [0, 0, 0]).pos[2]).toBeGreaterThan(0);
    expect(jointTransform('footL', pose, [0, 0, 0]).pos[2]).toBeLessThan(0);
    const done = sampleWalk(route, 2 * STEP_SECONDS + LAND_SECONDS);
    expect(done.yaw).toBeCloseTo(REST_YAW);
    expect(done.crouch).toBeCloseTo(0);
    expect(done.stride).toBeCloseTo(0);
    expect(done.hop).toBe(0);
  });

  it('turns through the shortest arc on a bend crossing the angle seam', () => {
    const bend: Coord3[] = [[1, 1, 1], [1, 1, 0], [0, 1, 0]];
    const at = (t: number) => sampleWalk(bend, STEP_SECONDS * t).yaw;
    expect(Math.sin(at(1))).toBeCloseTo(-Math.SQRT1_2);
    expect(Math.cos(at(1))).toBeCloseTo(-Math.SQRT1_2);
    expect(Math.cos(at(0.999) - at(1.001))).toBeCloseTo(1, 3);
  });

  it('keeps the reduced-motion rig neutral even with a draft', () => {
    for (const shape of ['cat', 'rabbit', 'bear'] as const) {
      const still = residentPose(shape, null, 0.5);
      expect(still).toMatchObject({ eye: 1, stretch: 1, look: 0, yaw: REST_YAW, tilt: 0, wave: 0, swish: 0 });
      expect(still).toEqual(residentPose(shape, null));
    }
  });
});
