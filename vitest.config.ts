import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'undrawn',
    environment: 'node',
    // Only UNDRAWN's own tests count. The game-3d template carried ~50 tests
    // of its own; keeping them in discovery diluted the acceptance signal and
    // made template cleanup impossible. Split reporting: core logic under
    // assets/core/, realm contracts under assets/undrawn/.
    include: [
      'assets/core/**/__tests__/**/*.test.ts',
      'assets/undrawn/**/__tests__/**/*.test.ts',
    ],
  },
});
