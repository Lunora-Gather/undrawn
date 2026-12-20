import type {} from '@forgeax/engine/app';
import { definePack, definePackageId } from '@forgeax/engine/pack/source';
import type { Plugin } from '@forgeax/engine/plugin';
import { ok } from '@forgeax/engine/types';
import { createUndrawnUi } from './ui-controller.ts';

export const undrawnUi: Plugin = {
  name: 'undrawn/ui',
  inject: ['gameHost'],
  apply(ctx) {
    const host = ctx.gameHost;
    if (!host) throw new Error('undrawn/ui requires the App-owned GameHost');
    ctx.effect(() => {
      const ui = createUndrawnUi(host);
      return () => ui.dispose();
    }, 'undrawn/ui');
  },
};

export default definePack({
  schemaVersion: '2.0.0', plugins: true,
  packageId: definePackageId('019fb7ce-5600-7000-8000-000000000000'),
  build: () => ok({
    'plugin/host': {
      kind: 'plugin',
      module: { specifier: './ui.pack.ts', export: 'undrawnUi' },
      config: {},
    },
  }),
});
