/** Runtime guard contract: malformed realm messages must never reach the engine. */
import { describe, it, expect } from 'vitest';
import {
  UNDRAWN_CHANNEL, UNDRAWN_PROTOCOL_VERSION, parseUiMessage,
} from '../protocol';

const V = UNDRAWN_PROTOCOL_VERSION;
const wrap = (msg: unknown) => ({ channel: UNDRAWN_CHANNEL, version: V, ...(msg as object) });

describe('parseUiMessage', () => {
  it('only accepts explicit boolean motion preferences', () => {
    for (const reduced of [true, false]) {
      const message = wrap({ kind: 'motion', reduced });
      expect(parseUiMessage(message)).toEqual(message);
    }
    expect(parseUiMessage(wrap({ kind: 'motion', reduced: 'false' }))).toBeUndefined();
  });

  it('accepts every valid UI message', () => {
    expect(parseUiMessage(wrap({ kind: 'ready' })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'ready' });
    expect(parseUiMessage(wrap({ kind: 'commit' }))?.kind).toBe('commit');
    expect(parseUiMessage(wrap({ kind: 'hover', view: null, a: 0, b: 0 }))?.kind).toBe('hover');
    expect(parseUiMessage(wrap({ kind: 'hoverEnd' }))?.kind).toBe('hoverEnd');
    expect(parseUiMessage(wrap({ kind: 'toggle', view: 'S', a: 3, b: 2 }))?.kind).toBe('toggle');
    expect(parseUiMessage(wrap({ kind: 'level', id: '06' }))?.kind).toBe('level');
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'zoom', zoom: -3 }))?.kind).toBe('camera');
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.25, v: 0.5 })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'pick', u: 0.25, v: 0.5 });
    expect(parseUiMessage(wrap({ kind: 'pickEnd' }))?.kind).toBe('pickEnd');
    expect(parseUiMessage(wrap({ kind: 'pickClear' }))?.kind).toBe('pickClear');
    expect(parseUiMessage(wrap({ kind: 'palette', cvd: true })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'palette', cvd: true });
  });

  it('carries the background pause only as a real boolean', () => {
    // A pause with no flag would freeze the world for good (or not at all), so
    // the guard is as strict as the palette's.
    expect(parseUiMessage(wrap({ kind: 'pause', paused: true })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'pause', paused: true });
    expect(parseUiMessage(wrap({ kind: 'pause', paused: false })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'pause', paused: false });
    expect(parseUiMessage(wrap({ kind: 'pause' }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'pause', paused: 'yes' }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'pause', paused: 1 }))).toBeUndefined();
  });

  it('refuses a palette message without a real boolean', () => {
    // A missing or stringy flag must not silently switch the world to the
    // other palette; the mode is a promise to the player, not a default.
    expect(parseUiMessage(wrap({ kind: 'palette' }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'palette', cvd: 'yes' }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'palette', cvd: 1 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'palette', cvd: false })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'palette', cvd: false });
  });

  it('carries a pinned pick and refuses a non-boolean pin', () => {
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.25, v: 0.5, pin: true })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'pick', u: 0.25, v: 0.5, pin: true });
    // A hover keeps no `pin` key at all, so the engine cannot mistake it for a tap.
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.25, v: 0.5 }))).not.toHaveProperty('pin');
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.25, v: 0.5, pin: false }))).not.toHaveProperty('pin');
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.25, v: 0.5, pin: 'yes' }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.25, v: 0.5, pin: 1 }))).toBeUndefined();
  });

  it('rejects foreign channels, unknown kinds and version mismatches', () => {
    expect(parseUiMessage({ channel: 'other', version: V, kind: 'commit' })).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'explode' }))).toBeUndefined();
    expect(parseUiMessage({ channel: UNDRAWN_CHANNEL, version: 1, kind: 'commit' })).toBeUndefined();
    expect(parseUiMessage({ channel: UNDRAWN_CHANNEL, kind: 'commit' })).toBeUndefined();
    expect(parseUiMessage(null)).toBeUndefined();
    expect(parseUiMessage('commit')).toBeUndefined();
  });

  it('rejects an invalid view before it can index world.locked[view]', () => {
    expect(parseUiMessage(wrap({ kind: 'toggle', view: 'Q', a: 1, b: 0 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'hover', view: {}, a: 1, b: 0 }))).toBeUndefined();
  });

  it('rejects a pick outside the canvas or with a missing coordinate', () => {
    expect(parseUiMessage(wrap({ kind: 'pick', u: 1.5, v: 0.5 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'pick', u: -0.1, v: 0.5 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.5, v: 2 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.5 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'pick', u: 0.5, v: NaN }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'pick', u: '0.5', v: 0.5 }))).toBeUndefined();
  });

  it('rejects NaN / non-finite numeric fields', () => {
    expect(parseUiMessage(wrap({ kind: 'toggle', view: 'F', a: NaN, b: 0 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'rotate', dx: Infinity, dy: 0 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'zoom', zoom: 'a lot' }))).toBeUndefined();
  });

  it('requires the fields each camera action actually needs', () => {
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'rotate', dx: 1 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'pan', dy: 1 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'zoom' }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'reset' }))?.kind).toBe('camera');
  });

  it('accepts an aspect report only with positive finite dimensions', () => {
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'aspect', width: 1440, height: 900 })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'camera', action: 'aspect', width: 1440, height: 900 });
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'aspect', width: 0, height: 900 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'aspect', width: NaN, height: 900 }))).toBeUndefined();
  });

  it('accepts a visible share on an aspect report and rejects a malformed one', () => {
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'aspect', width: 480, height: 820, visible: 0.465 })))
      .toEqual({
        channel: UNDRAWN_CHANNEL, version: V, kind: 'camera', action: 'aspect',
        width: 480, height: 820, visible: 0.465,
      });
    // Omitted stays omitted: an older UI must not gain a field it never sent.
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'aspect', width: 480, height: 820 })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'camera', action: 'aspect', width: 480, height: 820 });
    // A bad share would either crop the level or push the camera to infinity.
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'aspect', width: 480, height: 820, visible: 0 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'aspect', width: 480, height: 820, visible: 1.4 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'camera', action: 'aspect', width: 480, height: 820, visible: NaN }))).toBeUndefined();
  });

  it('bounds level ids', () => {
    expect(parseUiMessage(wrap({ kind: 'level', id: '' }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'level', id: 6 }))).toBeUndefined();
    expect(parseUiMessage(wrap({ kind: 'level', id: 'x'.repeat(40) }))).toBeUndefined();
  });

  it('only opts into debug telemetry with an explicit boolean', () => {
    expect(parseUiMessage(wrap({ kind: 'ready', telemetry: true })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'ready', telemetry: true });
    expect(parseUiMessage(wrap({ kind: 'ready', telemetry: false })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'ready' });
    expect(parseUiMessage(wrap({ kind: 'ready', telemetry: 'yes' }))).toBeUndefined();
  });

  it('carries the reduced-motion preference as an explicit opt-in', () => {
    expect(parseUiMessage(wrap({ kind: 'ready', telemetry: true, reducedMotion: true })))
      .toEqual({
        channel: UNDRAWN_CHANNEL, version: V, kind: 'ready',
        telemetry: true, reducedMotion: true,
      });
    expect(parseUiMessage(wrap({ kind: 'ready', reducedMotion: 'yes' }))).toBeUndefined();
  });

  it('treats hoverEnd as a coordinate-free leave message', () => {
    expect(parseUiMessage(wrap({ kind: 'hoverEnd' })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'hoverEnd' });
    // Extra fields on a leave message are ignored, never trusted.
    expect(parseUiMessage(wrap({ kind: 'hoverEnd', view: null, a: 0, b: 0 })))
      .toEqual({ channel: UNDRAWN_CHANNEL, version: V, kind: 'hoverEnd' });
  });
});
