import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { RcResponse } from '../../src/main/rcloneResponses.ts';
import { children, createDemoFiles } from './demoFiles.mts';
import { createDemoJobs } from './demoJobs.mts';
import {
  asString, DEMO_CONFIG_PATH, DEMO_TIMESTAMP, DemoOperationError, EMPTY_STATS, GIB, KIB, MIB, RELEASE_MOUNTS, TRANSFER, type DemoRcMethods,
} from './demoRcData.mts';
import { VAULT_MOUNT } from './fixtures.mts';

const BANDWIDTH_UNITS = ['B', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei'];
const MAX_BANDWIDTH_EXCLUSIVE = 2 ** 63;
const DECIMAL_DIGITS = String.raw`\d(?:_?\d)*`;
const HEX_DIGITS = String.raw`[0-9a-f](?:_?[0-9a-f])*`;
const BANDWIDTH_DECIMAL = new RegExp(`^[+-]?(?:${DECIMAL_DIGITS}(?:\\.(?:${DECIMAL_DIGITS})?)?|\\.${DECIMAL_DIGITS})(?:e[+-]?${DECIMAL_DIGITS})?$`, 'i');
const BANDWIDTH_HEX = new RegExp(`^([+-]?)0x(?:_?(${HEX_DIGITS})(?:\\.(${HEX_DIGITS})?)?|\\.(${HEX_DIGITS}))p([+-]?${DECIMAL_DIGITS})$`, 'i');
const UNLIMITED_BANDWIDTH = { rate: 'off', bytes: -1 };

function parseBandwidthAmount(input: string): number {
  if (BANDWIDTH_DECIMAL.test(input)) return Number(input.replaceAll('_', ''));
  const hex = BANDWIDTH_HEX.exec(input);
  if (!hex) return NaN;
  const [, sign, integer = '', fractional, leadingFractional, exponent] = hex;
  const fraction = (fractional ?? leadingFractional ?? '').replaceAll('_', '');
  const digits = (integer.replaceAll('_', '') + fraction).replace(/^0+/, '');
  if (!digits) return 0;

  // Keep enough mantissa bits for float64 rounding without overflowing before scaling.
  const hexDigitsForFloat64 = 16;
  const bitsPerHexDigit = 4;
  const significant = digits.slice(0, hexDigitsForFloat64);
  const sticky = /[1-9a-f]/i.test(digits.slice(hexDigitsForFloat64)) ? '1' : '0';
  const power = Number(exponent?.replaceAll('_', '')) + bitsPerHexDigit * (digits.length - significant.length - fraction.length - 1);
  const minimumNormalExponent = -1022;
  const scale = Math.max(power, minimumNormalExponent);
  const value = Number('0x' + significant + sticky) * 2 ** (power - scale) * 2 ** scale;
  return sign === '-' ? -value : value;
}

function parseBandwidthRate(input: string) {
  if (input.toLowerCase() === 'off') return UNLIMITED_BANDWIDTH;
  const suffix = /(?:[kKmMgGtTpPeE](?:i[bB]|[iI])?|[bB])$/.exec(input)?.[0] ?? '';
  const amount = parseBandwidthAmount(input.slice(0, input.length - suffix.length));
  const unit = suffix[0]?.toLowerCase() ?? 'k';
  const power = BANDWIDTH_UNITS.findIndex((suffix) => suffix[0]?.toLowerCase() === unit);
  const scaled = amount * KIB ** power;
  if (!Number.isFinite(scaled) || scaled < 0 || scaled >= MAX_BANDWIDTH_EXCLUSIVE) throw new DemoOperationError('Invalid bandwidth rate.');
  const bytes = Math.trunc(scaled);
  if (bytes === 0) return UNLIMITED_BANDWIDTH;
  const displayPower = BANDWIDTH_UNITS.findLastIndex((_, index) => bytes >= KIB ** index);
  const value = bytes / KIB ** displayPower;
  const normalized = (Number.isInteger(value) ? String(value) : value.toFixed(3)) + BANDWIDTH_UNITS[displayPower];
  return { rate: normalized, bytes };
}

function parseBandwidth(rate: unknown): RcResponse<'core/bwlimit'> {
  if (typeof rate !== 'string') throw new Error('Expected a bandwidth rate string.');
  const [txRate = '', rxRate = txRate, extra] = rate.split(':');
  if (extra !== undefined) throw new DemoOperationError('Invalid bandwidth rate.');
  const tx = parseBandwidthRate(txRate);
  const rx = rxRate === txRate ? tx : parseBandwidthRate(rxRate);
  return {
    rate: tx.bytes === rx.bytes ? tx.rate : tx.rate + ':' + rx.rate,
    bytesPerSecondTx: tx.bytes,
    bytesPerSecondRx: rx.bytes,
  };
}

/** Port 0 lets the OS pick a free port. */
export async function startDemoRclone(port = 0) {
  const auth = `demo:${randomUUID()}`;
  const executeId = randomUUID();
  const authorization = `Basic ${Buffer.from(auth).toString('base64')}`;
  const mountPoints = new Map([[VAULT_MOUNT, { Fs: 'gdrive-vault:', MountPoint: VAULT_MOUNT, MountedOn: DEMO_TIMESTAMP }]]);
  let bandwidth = parseBandwidth(UNLIMITED_BANDWIDTH.rate);
  let stats = {
    ...EMPTY_STATS, bytes: 768 * MIB, totalBytes: GIB, speed: TRANSFER.speed, eta: TRANSFER.eta,
    transfers: 2, totalTransfers: 3, checks: 12, transferring: [TRANSFER],
  } as RcResponse<'core/stats'>;
  const demoCompleted = {
    name: 'Photos/reports.zip', srcFs: 'gdrive:', dstFs: 'gdrive-vault:Archive', size: 512 * MIB, bytes: 512 * MIB, checked: false,
    started_at: DEMO_TIMESTAMP, completed_at: DEMO_TIMESTAMP,
  };
  const history = [demoCompleted];
  let malformedHistory = false;
  let closing: Promise<void> | undefined;

  const jobs = createDemoJobs(executeId);
  const { fsPath, methods: fileMethods, replaceBrowserListing, failBrowserListingAfterDelete, setLargeBrowserListing } =
    createDemoFiles(recordCopy, jobs.run);

  function vfsSource(fs: unknown): string {
    const mounts = [...mountPoints.values()];
    if (fs === undefined) {
      if (mounts.length === 1) return mounts[0]!.Fs;
      throw new DemoOperationError(mounts.length ? 'more than one VFS active - need "fs" parameter' : 'no VFS active and "fs" parameter not supplied');
    }
    const name = asString(fs);
    const matches = mounts.filter(({ Fs }) => Fs === name);
    if (!matches.length) throw new DemoOperationError(`no VFS found with name ${JSON.stringify(name)}`);
    if (matches.length > 1) throw new DemoOperationError(`more than one VFS active with name ${JSON.stringify(name)}`);
    return name;
  }

  function recordCopy(name: string, bytes: number, srcFs: string, dstFs: string): void {
    const timestamp = new Date().toISOString();
    stats.bytes += bytes;
    stats.totalBytes += bytes;
    stats.transfers++;
    stats.totalTransfers++;
    history.push({ name, srcFs, dstFs, size: bytes, bytes, checked: false, started_at: timestamp, completed_at: timestamp });
  }

  const methods: DemoRcMethods = {
    '/rc/noop': (input) => input,
    '/core/version': () => ({ version: 'v1.76.1', os: process.platform === 'win32' ? 'windows' : process.platform }),
    '/core/pid': () => ({ pid: process.pid }),
    '/core/quit': () => { setImmediate(() => { void close().catch((error) => console.error('[demo]', error)); }); return {}; },
    '/core/stats-reset': () => { stats = { ...EMPTY_STATS }; history.length = 0; return {}; },
    '/core/stats': () => stats,
    '/core/transferred': () => {
      if (malformedHistory) {
        malformedHistory = false;
        return { transferred: {} };
      }
      return { transferred: history };
    },
    '/core/bwlimit': ({ rate }) => {
      if (rate !== undefined) bandwidth = parseBandwidth(rate);
      return bandwidth;
    },
    '/fscache/clear': () => ({}),
    '/mount/types': () => ({ mountTypes: RELEASE_MOUNTS[`${process.platform}-${process.arch}`] ?? ['mount'] }),
    '/mount/unmountall': () => { mountPoints.clear(); return {}; },
    '/mount/listmounts': () => ({ mountPoints: [...mountPoints.values()] }),
    '/mount/mount': ({ fs, mountPoint }) => {
      if (typeof fs !== 'string' || typeof mountPoint !== 'string') throw new Error('fs and mountPoint are required.');
      fsPath(fs);
      if (mountPoints.has(mountPoint)) throw new Error('Mount point is already in use.');
      mountPoints.set(mountPoint, { Fs: fs, MountPoint: mountPoint, MountedOn: new Date().toISOString() });
      return { mountPoint };
    },
    '/mount/unmount': ({ mountPoint }) => {
      if (typeof mountPoint !== 'string' || !mountPoints.delete(mountPoint)) throw new Error('Unknown mount point.');
      return {};
    },
    '/vfs/list': () => ({ vfses: [...new Set([...mountPoints.values()].map(({ Fs }) => Fs))] }),
    '/vfs/stats': ({ fs }) => {
      const { entries, key } = fsPath(vfsSource(fs));
      const mounted = children(entries, key);
      return { inUse: 0, metadataCache: { files: mounted.filter((entry) => !entry.IsDir).length, dirs: mounted.filter((entry) => entry.IsDir).length } };
    },
    '/vfs/refresh': ({ fs, dir }) => {
      const directory = typeof dir === 'string' ? dir : '';
      const { entries, key } = fsPath(vfsSource(fs), directory);
      return { result: { [directory]: !directory || entries.get(key)?.IsDir ? 'OK' : 'file does not exist' } };
    },
    '/vfs/forget': ({ fs, dir }) => {
      vfsSource(fs);
      return { forgotten: typeof dir === 'string' ? [dir] : [] };
    },
    ...fileMethods,
    ...jobs.methods,
  };

  const server = createServer(async (req, res) => {
    function reply(status: number, payload: object): void {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
    }
    if (req.headers.authorization !== authorization) { reply(401, { error: 'Authentication required' }); return; }
    if (req.method !== 'POST') { reply(405, { error: 'Expected POST' }); return; }
    const method = methods[req.url ?? ''];
    if (!method) { reply(404, { error: 'Unknown RC method' }); return; }
    try {
      const body: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) body.push(chunk);
      reply(200, method(JSON.parse(Buffer.concat(body).toString('utf8') || '{}')));
    } catch (error) {
      reply(error instanceof DemoOperationError ? error.status : 400, { error: (error as Error).message });
    }
  }).listen(port, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Demo server did not bind a port.');
  function close(): Promise<void> {
    closing ??= new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
    return closing;
  }
  return {
    endpoint: `http://127.0.0.1:${address.port}`, auth, configPath: DEMO_CONFIG_PATH,
    close,
    replaceBrowserListing,
    failBrowserListingAfterDelete,
    setLargeBrowserListing,
    replaceTransferHistory(name: string) { demoCompleted.name = name; malformedHistory = true; },
  };
}
