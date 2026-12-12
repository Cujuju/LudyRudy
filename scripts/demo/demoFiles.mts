import { hash } from 'node:crypto';
import { posix } from 'node:path';
import type { RcItem } from '../../src/main/rcloneResponses.ts';
import {
  asString, DEMO_CONFIG_PATH, DemoOperationError, GIB, item, JOURNAL, LISTINGS, PROVIDERS, REMOTES, type DemoRcMethods,
} from './demoRcData.mts';
import type { createDemoJobs } from './demoJobs.mts';

interface DemoPath {
  name: string;
  entries: Map<string, RcItem>;
  key: string;
  pinnedRoot?: string;
}

export function children(entries: Map<string, RcItem>, path: string): RcItem[] {
  const prefix = path.endsWith('/') ? path : `${path}/`;
  return [...entries.values()].filter(({ Path }) => Path === path || !path || Path.startsWith(prefix));
}

function isRoot(key: string): boolean {
  return key === '' || key === '/';
}

function makeDir(entries: Map<string, RcItem>, path: string): void {
  for (let dir = path; dir && dir !== '.' && dir !== '/'; ) {
    if (!entries.has(dir)) entries.set(dir, item(dir));
    const parent = posix.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
}

function configPrompt(config: Record<string, unknown>, opt: unknown, passedToken = false) {
  if (config.type !== 'drive') return {};
  const continuing = opt !== null && typeof opt === 'object' && 'continue' in opt && opt.continue === true;
  if (!continuing && !config.client_id) {
    return { State: 'client_id_warning', Option: { Name: 'config_shared_client_id', Type: 'bool' } };
  }
  if (!continuing && passedToken && config.token) {
    return { State: 'teamdrive_ok', Option: { Name: 'config_change_team_drive', Type: 'bool' } };
  }
  if (!continuing || ('state' in opt && opt.state === 'client_id_warning' && 'result' in opt && opt.result === 'true')) {
    return config.token
      ? { State: '*oauth-confirm,teamdrive,oauth,', Option: { Name: 'config_refresh_token', Type: 'bool' } }
      : { State: '*oauth-islocal,teamdrive,oauth,', Option: { Name: 'config_is_local', Type: 'bool' } };
  }
  if ('state' in opt && opt.state === '*oauth-confirm,teamdrive,oauth,' && 'result' in opt && opt.result === 'false') {
    return { State: 'teamdrive_ok', Option: { Name: 'config_change_team_drive', Type: 'bool' } };
  }
  if (!('state' in opt) || opt.state !== 'teamdrive_ok' || !('result' in opt) || opt.result !== 'false') {
    return { Error: 'Unexpected demo continuation.' };
  }
  return {};
}

export function createDemoFiles(recordCopy: (name: string, bytes: number, srcFs: string, dstFs: string) => void, runJob: ReturnType<typeof createDemoJobs>['run']) {
  const remotes: Record<string, Record<string, unknown>> = Object.assign(Object.create(null), structuredClone(REMOTES));
  const listings = new Map(Object.entries(structuredClone(LISTINGS)).map(([name, dirs]) => [
    name, new Map(Object.values(dirs).flatMap((entries) => entries.map((entry) => [entry.Path, entry] as const))),
  ]));
  let listingFailure: { file: string; deleted: boolean } | undefined;
  let largeListing: { path: string; count: number } | undefined;

  function configValues(parameters: unknown, opt: unknown): Record<string, string> {
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error('Expected config parameters.');
    const noObscure = opt && typeof opt === 'object' && 'noObscure' in opt && opt.noObscure === true;
    return Object.fromEntries(Object.entries(parameters).map(([key, value]) => [
      key, !noObscure && /^(password2?|pass)$/.test(key) ? hash('sha256', String(value)) : String(value),
    ]));
  }

  function fsPath(fs: unknown, path: unknown = ''): DemoPath {
    const pinned = fs && typeof fs === 'object' && '_name' in fs && 'root_folder_id' in fs ? fs : undefined;
    const filesystem = pinned ? `${asString(pinned._name)}:` : asString(fs);
    const name = filesystem.split(':')[0] ?? '';
    const entries = listings.get(name);
    if (!entries) throw new Error('Unknown remote.');
    const root = pinned
      ? [...entries.values()].find((entry) => entry.IsDir && entry.ID === pinned.root_folder_id)?.Path
      : filesystem.slice(name.length + 1);
    if (root === undefined) throw new DemoOperationError('Directory not found.');
    const base = remotes[name]?.type === 'local' && root === '/' ? root : root.replace(/\/$/, '');
    const key = posix.join(base, asString(path)).replace(/^\.\/?$/, '');
    return { name, entries, key, pinnedRoot: pinned ? root : undefined };
  }

  function encryptedPath(name: string, key: string, isDir: boolean, config: Record<string, unknown>): string {
    if (name === 'gdrive-vault' && key === JOURNAL.name && !isDir) return JOURNAL.encrypted;
    return key.split('/').map((part, index, parts) => {
      const directory = isDir || index < parts.length - 1;
      if (config.filename_encryption === 'off') return directory ? part : `${part}.bin`;
      if (directory && config.directory_name_encryption === 'false') return part;
      return `encrypted-${hash('sha256', part)}`;
    }).join('/');
  }

  function entryPaths(path: DemoPath, isDir: boolean): DemoPath[] {
    const paths = [path];
    const visited = new Set([path.name]);
    let config = remotes[path.name];
    while (config?.type === 'crypt') {
      path = fsPath(config.remote, encryptedPath(path.name, path.key, isDir, config));
      if (visited.has(path.name)) throw new Error('Circular crypt remote chain.');
      visited.add(path.name);
      paths.push(path);
      config = remotes[path.name];
    }
    return paths;
  }

  function writeEntry(path: DemoPath, entry: RcItem): void {
    if (isRoot(path.key)) return;
    for (const { entries, key } of entryPaths(path, entry.IsDir)) {
      makeDir(entries, posix.dirname(key));
      entries.set(key, { ...entry, Path: key, Name: posix.basename(key) });
    }
  }

  function deleteCryptAliases({ name, key }: DemoPath): void {
    for (const [alias, entries] of listings) {
      const config = remotes[alias];
      if (config?.type !== 'crypt' || typeof config.remote !== 'string' || !config.remote.startsWith(`${name}:`)) continue;
      for (const entry of entries.values()) {
        if (entry.IsDir || fsPath(config.remote, encryptedPath(alias, entry.Path, false, config)).key !== key) continue;
        entries.delete(entry.Path);
        deleteCryptAliases({ name: alias, entries, key: entry.Path });
      }
    }
  }

  function deleteEntry(path: DemoPath, isDir: boolean): void {
    for (const target of entryPaths(path, isDir)) {
      target.entries.delete(target.key);
      if (!isDir) deleteCryptAliases(target);
    }
  }

  const vault = fsPath('gdrive-vault:');
  for (const entry of vault.entries.values()) writeEntry({ ...vault, key: entry.Path }, entry);

  function noClobber(input: Record<string, unknown>): boolean {
    const config = input._config as { NoClobber?: boolean; Immutable?: boolean; IgnoreTimes?: boolean } | undefined;
    return config?.NoClobber === true || (config?.Immutable === true && config.IgnoreTimes === true);
  }

  function transfer(input: Record<string, unknown>, move = false) {
    const source = fsPath(input.srcFs, input.srcRemote);
    const target = fsPath(input.dstFs, input.dstRemote);
    const entry = source.entries.get(source.key);
    if (!entry || entry.IsDir) throw new Error('Source file does not exist.');
    if (move && noClobber(input) && target.entries.has(target.key)) {
      throw new DemoOperationError(target.entries.get(target.key)?.IsDir ? 'is a directory not a file' : 'immutable file modified');
    }
    if (source.entries === target.entries && source.key === target.key) return {};
    writeEntry(target, entry);
    if (move) deleteEntry(source, false);
    else recordCopy(asString(input.srcRemote), entry.Size, asString(input.srcFs), asString(input.dstFs));
    return {};
  }

  function sync(input: Record<string, unknown>, mode: 'copy' | 'sync' | 'move') {
    const source = fsPath(input.srcFs);
    const target = fsPath(input.dstFs);
    const dryRun = (input._config as { DryRun?: boolean } | undefined)?.DryRun;
    const immutableMove = mode === 'move' && noClobber(input);
    const rules = (input._filter as { ExcludeRule?: string[] } | undefined)?.ExcludeRule ?? [];
    const excluded = (name: string) => rules.some((rule) => posix.matchesGlob(name, rule) || posix.matchesGlob(posix.basename(name), rule));
    const relative = (root: string, path: string) => (!root ? path : root.endsWith('/') ? path.slice(root.length) : path.slice(root.length + 1));
    const work = () => {
      if (dryRun || (source.entries === target.entries && source.key === target.key)) return;
      const registry = new Set<string>();
      const sourceEntries = children(source.entries, source.key);
      if (immutableMove && target.entries.get(target.key)?.IsDir === false) throw new DemoOperationError('is a file not a directory');
      if (mode === 'move') writeEntry(target, item(target.key));
      for (const entry of sourceEntries) {
        const name = relative(source.key, entry.Path);
        if (!name || excluded(name)) continue;
        const key = posix.join(target.key, name);
        registry.add(key);
        const existing = target.entries.get(key);
        if (immutableMove && existing && (!entry.IsDir || !existing.IsDir)) {
          throw new DemoOperationError(entry.IsDir ? 'is a file not a directory'
            : existing.IsDir ? 'is a directory not a file' : 'immutable file modified');
        }
        writeEntry({ ...target, key }, entry);
        if (mode === 'move' && !entry.IsDir) deleteEntry({ ...source, key: entry.Path }, false);
      }
      if (mode === 'move' && input.deleteEmptySrcDirs === true) {
        for (const { Path, IsDir } of sourceEntries.toReversed()) {
          if (!IsDir || excluded(relative(source.key, Path))) continue;
          if (children(source.entries, Path).length === 1) deleteEntry({ ...source, key: Path }, true);
        }
      }
      if (mode === 'sync') {
        for (const entry of children(target.entries, target.key)) {
          const name = relative(target.key, entry.Path);
          if (name && !excluded(name) && !registry.has(entry.Path)) deleteEntry({ ...target, key: entry.Path }, entry.IsDir);
        }
      }
    };
    return runJob(input._async === true, work);
  }

  const methods: DemoRcMethods = {
    '/core/obscure': ({ clear }) => ({ obscured: hash('sha256', asString(clear)) }),
    '/config/listremotes': () => ({ remotes: Object.keys(remotes) }),
    '/config/dump': () => remotes,
    '/config/get': ({ name }) => remotes[asString(name)] ?? {},
    '/config/paths': () => ({ config: DEMO_CONFIG_PATH, cache: '/demo/cache', temp: '/demo/tmp' }),
    '/config/providers': () => ({ providers: PROVIDERS }),
    '/config/create': ({ name: value, type, parameters, opt }) => {
      const name = asString(value);
      if (listings.has(name) || !PROVIDERS.some(({ Name }) => Name === type)) throw new Error('Invalid remote configuration.');
      const values = configValues(parameters, opt);
      remotes[name] = { ...values, type };
      listings.set(name, new Map());
      return configPrompt(remotes[name], opt, Object.hasOwn(values, 'token'));
    },
    '/config/update': ({ name: value, parameters, opt }) => {
      const name = asString(value);
      if (!listings.has(name)) throw new Error('Unknown remote.');
      const values = configValues(parameters, opt);
      remotes[name] = { ...remotes[name], ...values };
      return configPrompt(remotes[name], opt, Object.hasOwn(values, 'token'));
    },
    '/config/delete': ({ name }) => {
      delete remotes[asString(name)];
      listings.delete(asString(name));
      return {};
    },
    '/operations/list': ({ fs, remote, opt }) => {
      const { name, entries, key, pinnedRoot } = fsPath(fs, remote);
      const { recurse, showEncrypted } = (opt ?? {}) as { recurse?: boolean; showEncrypted?: boolean };
      const listPath = (path: string) => pinnedRoot ? posix.relative(pinnedRoot, path) : path;
      if (name === 'gdrive' && listingFailure?.deleted && (key || '.') === posix.dirname(listingFailure.file)) {
        listingFailure = undefined;
        throw new DemoOperationError('Listing unavailable.');
      }
      if (name === 'gdrive' && largeListing && key === largeListing.path) {
        const { count } = largeListing;
        const digits = String(count).length;
        return { list: Array.from({ length: count }, (_, index) =>
          item(listPath(`${key}/file-${String(index + 1).padStart(digits, '0')}.txt`), 'text/plain', 1)) };
      }
      if (!isRoot(key) && !entries.get(key)?.IsDir) {
        throw new DemoOperationError('error in ListJSON: directory not found', 404);
      }
      const config = remotes[name];
      const list = children(entries, key).filter(({ Path }) => Path !== key && (recurse || posix.dirname(Path) === (key || '.')));
      if (!showEncrypted || config?.type !== 'crypt') {
        return { list: pinnedRoot ? list.map((entry) => ({ ...entry, Path: listPath(entry.Path) })) : list };
      }
      return { list: list.map((entry) => ({ ...entry, Encrypted: posix.basename(encryptedPath(name, entry.Path, entry.IsDir, config)) })) };
    },
    '/operations/fsinfo': ({ fs }) => {
      const { name } = fsPath(fs);
      const type = asString(remotes[name]?.type);
      return { Name: name, Root: '', Features: {
        CaseInsensitive: false, BucketBased: ['b2', 's3', 'smb'].includes(type), BucketBasedRootOK: ['b2', 's3'].includes(type),
      } };
    },
    '/operations/stat': ({ fs, remote }) => {
      const { entries, key } = fsPath(fs, remote);
      return { item: isRoot(key) ? item('') : entries.get(key) ?? null };
    },
    '/operations/mkdir': ({ fs, remote }) => {
      const path = fsPath(fs, remote);
      if (!path.entries.has(path.key)) writeEntry(path, item(path.key));
      return {};
    },
    '/operations/deletefile': ({ fs, remote }) => {
      const path = fsPath(fs, remote);
      if (path.entries.get(path.key)?.IsDir !== false) throw new Error('File does not exist.');
      deleteEntry(path, false);
      if (path.name === 'gdrive' && path.key === listingFailure?.file) listingFailure.deleted = true;
      return {};
    },
    '/operations/purge': ({ fs, remote, _async }) => runJob(_async === true, () => {
      const path = fsPath(fs, remote);
      for (const { Path, IsDir } of children(path.entries, path.key)) deleteEntry({ ...path, key: Path }, IsDir);
    }),
    '/operations/copyfile': (input) => runJob(input._async === true, () => transfer(input)),
    '/operations/movefile': (input) => runJob(input._async === true, () => transfer(input, true)),
    '/operations/about': ({ fs }) => {
      const filesystem = asString(fs);
      const remote = /^([^:]+):/.exec(filesystem)?.[1];
      if (remote && remotes[remote]?.type === 'memory') {
        throw new DemoOperationError(`Memory root '${filesystem.slice(remote.length + 1)}' doesn't support about`);
      }
      return { total: 100 * GIB, used: 42 * GIB, free: 58 * GIB, trashed: 0, other: 0 };
    },
    '/sync/copy': (input) => sync(input, 'copy'),
    '/sync/sync': (input) => sync(input, 'sync'),
    '/sync/move': (input) => sync(input, 'move'),
  };

  return {
    fsPath,
    methods,
    replaceBrowserListing() {
      remotes.gdrive = { ...remotes.gdrive, root_folder_id: 'new-root' };
      const entry = item('Documents/new-root-file.txt', 'text/plain');
      listings.get('gdrive')?.set(entry.Path, entry);
    },
    failBrowserListingAfterDelete(file: string) { listingFailure = { file, deleted: false }; },
    setLargeBrowserListing(path: string, count: number) {
      listings.get('gdrive')?.set(path, item(path));
      largeListing = { path, count };
    },
  };
}
