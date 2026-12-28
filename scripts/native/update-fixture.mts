/** Exercise the real publisher with a throwaway key and a copy of the native payload. */
import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndex, buildManifest, keygen, type ReleaseConfig } from '@cujuju/electron-updates/node';
import { UPDATE_REPO, UPDATE_SIGNATURE_CONTEXT } from '../../src/shared/updateFeed.ts';
import { appVersion } from '../../appVersion.ts';
import { ROOT, updateSource, type ReleasePlatform } from '../releaseShared.mts';

const dist = process.argv[2]!;
const platform = process.platform as ReleasePlatform;
const version = appVersion(ROOT);
const file = updateSource(platform, process.arch, version);
const options: ReleaseConfig = {
  appName: 'LudyRudy', repo: UPDATE_REPO, signatureContext: UPDATE_SIGNATURE_CONTEXT, dist,
  keyFile: join(dist, 'private.pem'), publicKeyFile: join(dist, 'public.pem'),
  version: () => version, archs: { [platform]: [process.arch] }, updateSource,
};
keygen(options);
cpSync(join(ROOT, 'dist', file), join(dist, file), { recursive: true });
const index = await buildIndex(join(dist, file), platform, process.arch, dist);
// Published bundles pack chunks missing from the previous release first. Drop half to change the order.
const previous = { ...index, chunks: index.chunks.filter((_, i) => i % 2 === 0) };
const manifest = await buildManifest(options, platform, version, new Map([[process.arch, previous]]));
writeFileSync(join(dist, 'manifest.json'), JSON.stringify(manifest));
