// Zaohua platform entry for UNDRAWN.
//
// Non-Pack runtime entry: Game Builder compiles this module, awaits it, then
// dynamically imports the engine bundle. `initialize()` must stay here (a Pack
// only applies after `app.start()`), and so does the lifecycle adapter: the
// host's registration check starts counting the moment the SDK is up, while the
// game itself cannot pause anything until its UI exists. The adapter therefore
// reaches the game through one small seam both sides can see.
import { game, initialize, lifecycle } from 'zaohua-platform-sdk';

/** Pause seam shared with the game; typed in assets/undrawn/platform.ts. */
const bridge = { paused: false, apply: null };
window.__undrawnPlatform = bridge;

await initialize({
  capabilities: [
    'game.loading',
    'game.lifecycle',
    'user.current',
    'storage',
    'studio.logging',
  ],
});

// The engine bundle is imported next: that is the meaningful loading work.
// Defer the event by one short turn: the validator arms `gameLoadingCalled`
// only after it observes `sdkInitialized`, and an event emitted in the same
// microtask can otherwise be missed even though the SDK received it.
setTimeout(() => game.loading({ stage: 'engine' }), 150);

// As with game.loading above, let the host observe sdkInitialized before the
// registration notification. Registering in the same microtask can otherwise
// leave the adapter working in-game but invisible to the lifecycle check.
setTimeout(() => lifecycle.register({
  pause() {
    bridge.paused = true;
    bridge.apply?.(true);
  },
  resume() {
    bridge.paused = false;
    bridge.apply?.(false);
  },
  getState() {
    return { paused: bridge.paused };
  },
}), 150);
