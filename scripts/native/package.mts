/** Build a native payload, then use the existing installer targets in prepackaged mode. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Arch, build, Platform } from 'electron-builder';
import config from '../../electron-builder.ts';
import { APP_ID, APP_NAME } from '../../src/shared/app.ts';
import { RELEASE_ARCHS, ROOT, installerFiles, type ReleasePlatform } from '../releaseShared.mts';

const platform = process.platform as ReleasePlatform;
const version = config.extraMetadata!.version!;
const dist = join(ROOT, 'dist');
const cargo = '+1.100.1';
const windows = platform === 'win32';
const mac = platform === 'darwin';
const rustName = windows ? 'ludyrudy-gpui.exe' : 'ludyrudy-gpui';
const identifier = `${APP_NAME} ${version} (GPUI)`;
const env = { ...process.env, LUDYRUDY_BUILD_VERSION: version };

function run(command: string, ...args: string[]) {
  execFileSync(command, args, { cwd: ROOT, stdio: 'inherit', env });
}

function licenses(dest: string, target: string) {
  mkdirSync(dest, { recursive: true });
  copyFileSync(join(ROOT, 'LICENSE'), join(dest, 'LudyRudy.txt'));
  copyFileSync(join(ROOT, 'node_modules/lucide-solid/LICENSE'), join(dest, 'lucide.txt'));
  for (const file of ['README.md', 'LICENSE-dashboard-icons.txt']) {
    copyFileSync(join(ROOT, 'src/renderer/src/assets/providers', file), join(dest, file));
  }
  const metadata = JSON.parse(execFileSync('cargo', [cargo, 'metadata', '--locked', '--format-version', '1', '--filter-platform', target], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: Infinity,
  })) as { packages: { name: string; version: string; source: string | null; license: string | null; manifest_path: string }[] };
  const notices = metadata.packages.filter((pkg) => pkg.source).map((pkg) => {
    const root = dirname(pkg.manifest_path);
    const files = readdirSync(root, { withFileTypes: true }).filter((file) => file.isFile() && /^(licen[cs]e|notice|copying)([.-]|$)/i.test(file.name));
    const texts = files.map((file) => readFileSync(join(root, file.name), 'utf8'));
    return [`${pkg.name} ${pkg.version} · ${pkg.license ?? 'See crate license'}`, ...texts].join('\n');
  });
  writeFileSync(join(dest, 'rust.txt'), notices.join('\n\n'));
}

function macBundle(root: string, binary: string, scratch: string) {
  const contents = join(root, 'Contents');
  const resources = join(contents, 'Resources');
  const icons = join(scratch, 'LudyRudy.iconset');
  mkdirSync(icons);
  mkdirSync(resources, { recursive: true });
  mkdirSync(join(contents, 'MacOS'));
  copyFileSync(binary, join(contents, 'MacOS', APP_NAME));
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const px = String(size * scale);
      const file = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      run('sips', '-z', px, px, join(ROOT, 'resources/icon-1024.png'), '--out', join(icons, file));
    }
  }
  run('iconutil', '-c', 'icns', icons, '-o', join(resources, 'LudyRudy.icns'));
  const keys = {
    CFBundleExecutable: APP_NAME, CFBundleIdentifier: APP_ID, CFBundleName: APP_NAME, CFBundleDisplayName: APP_NAME,
    CFBundleVersion: version, CFBundleShortVersionString: version, CFBundlePackageType: 'APPL',
    CFBundleIconFile: 'LudyRudy.icns', LSApplicationCategoryType: 'public.app-category.utilities',
    NSPrincipalClass: 'NSApplication', LSMinimumSystemVersion: '13.0',
  };
  const values = Object.entries(keys).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join('\n');
  const plist = join(contents, 'Info.plist');
  writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${values}<key>NSHighResolutionCapable</key><true/></dict></plist>`);
  run('plutil', '-lint', plist);
}

async function packageArch(arch: string) {
  const triple = mac ? `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin` : windows ? 'x86_64-pc-windows-msvc' : 'x86_64-unknown-linux-gnu';
  const cross = arch !== process.arch;
  if (cross && !mac) throw new Error(`Unsupported build host for ${triple}`);
  const target = join(ROOT, 'target');
  const args = cross ? ['--target', triple] : [];
  run('cargo', cargo, 'build', '--release', '--locked', '-p', 'ludyrudy-gpui', '--target-dir', target, ...args);
  const binary = join(target, cross ? triple : '', 'release', rustName);
  const scratch = mkdtempSync(join(target, 'native-'));
  try {
    const app = join(scratch, mac ? 'LudyRudy.app' : 'payload');
    const exe = mac ? 'Contents/MacOS/LudyRudy' : windows ? 'LudyRudy.exe' : 'ludyrudy';
    mkdirSync(app);
    if (mac) macBundle(app, binary, scratch);
    else copyFileSync(binary, join(app, exe));
    if (windows) {
      mkdirSync(join(app, 'resources'));
      cpSync(join(ROOT, 'resources/tiles'), join(app, 'tiles'), { recursive: true });
      copyFileSync(join(ROOT, 'resources/ludyRudy.VisualElementsManifest.xml'), join(app, 'LudyRudy.VisualElementsManifest.xml'));
    }
    licenses(join(app, mac ? 'Contents/Resources/licenses' : 'licenses'), triple);
    if (mac) {
      const identity = process.env.MAC_SIGN_IDENTITY;
      run('codesign', '--force', '--sign', identity || '-', ...(identity ? ['--options', 'runtime', '--timestamp'] : []), app);
      run('codesign', '--verify', '--strict', app);
    }
    if (!cross) {
      const actual = execFileSync(join(app, exe), ['--version'], { encoding: 'utf8', timeout: 30000 }).trim();
      if (actual !== identifier) throw new Error(`Expected ${identifier}, got ${actual}`);
    }
    const targetPlatform = mac ? Platform.MAC : windows ? Platform.WINDOWS : Platform.LINUX;
    const targets = mac ? ['dmg', 'zip'] : windows ? ['nsis'] : ['AppImage'];
    const nsis = { ...config.nsis, include: join(ROOT, 'scripts/native/seed.nsh') };
    await build({ projectDir: ROOT, prepackaged: app, publish: 'never', config: { ...config, nsis, publish: null },
      targets: targetPlatform.createTarget(targets, arch === 'arm64' ? Arch.arm64 : Arch.x64) });
    const unpacked = join(dist, mac ? (arch === 'arm64' ? 'mac-arm64/LudyRudy.app' : 'mac/LudyRudy.app') : windows ? 'win-unpacked' : 'linux-unpacked');
    mkdirSync(dirname(unpacked), { recursive: true });
    rmSync(unpacked, { recursive: true, force: true });
    renameSync(app, unpacked);
    console.log(`Native ${arch} payload: ${join(unpacked, exe)}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

for (const arch of RELEASE_ARCHS[platform]) await packageArch(arch);
for (const file of installerFiles(platform, version)) {
  if (!readdirSync(dist).includes(basename(file))) throw new Error(`Missing native installer ${file}`);
}
