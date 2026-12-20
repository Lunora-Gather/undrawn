/** Pack assembly contract: forge.json#roots must point at the UNDRAWN packs. */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { AssetGuid } from '@forgeax/engine/pack/guid';
import { EngineContent } from '@forgeax/engine/content';
import enginePack from '../engine.pack.ts';
import startupPack from '../startup.pack.ts';
import uiPack from '../ui.pack.ts';

describe('UNDRAWN pack assembly', () => {
  it('mounts the build, engine and frontend roots of this game', async () => {
    const manifest = JSON.parse(
      await readFile(new URL('../../../forge.json', import.meta.url), 'utf8'),
    );
    expect(manifest).toMatchObject({
      schemaVersion: '3.0.0',
      roots: {
        build: AssetGuid.format(AssetGuid.derive(startupPack.packageId, 'plugin/startup')),
        engine: AssetGuid.format(AssetGuid.derive(enginePack.packageId, 'plugin/engine')),
        frontend: AssetGuid.format(AssetGuid.derive(uiPack.packageId, 'plugin/host')),
      },
      assetLibraries: ['@forgeax/engine/content'],
    });
  });

  it('uses real Engine Content GUIDs for the procedural geometry', () => {
    expect(AssetGuid.parse(EngineContent.materials.default).ok).toBe(true);
    expect(AssetGuid.parse(EngineContent.meshes.cube).ok).toBe(true);
  });
});
