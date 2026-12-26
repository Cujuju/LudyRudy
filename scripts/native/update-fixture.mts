/** Exercise the real publisher with a throwaway key and a copy of the native payload. */
import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildManifest, keygen, type ReleaseConfig } from '@cujuju/electron-updates/node';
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
const manifest = await buildManifest(options, platform, version);
writeFileSync(join(dist, 'manifest.json'), JSON.stringify(manifest));
