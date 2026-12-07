import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { dependentsMessage, remoteDependents } from '@shared/remoteDependents';
import { remotePath } from '@shared/remotePath';
import type { CryptDraft, MountProfile, PendingRemoteConfig, ProviderInfo, RemoteAuthDraft, RemoteConfigResult, RemoteDraft, RemoteEditorData, RemoteParameters, RemoteRootFeatures, RemoteSummary, SyncJob } from '@shared/types';
import type { AuthorizationConfig, RcloneAuth } from './rcloneAuth';
import { DUPLICATE_REMOTE, remoteNameProblem } from '@shared/remoteName';
import { describeFs, RcloneClient, remoteFs } from './rcloneClient';
import type { RcloneSupervisor } from './rcloneSupervisor';
import { OPTION_NAME, projectRemoteEditor, projectRemoteProviders } from './remoteProviders';
import { createSerialQueue } from './serialQueue';

const DEFAULT_SECRET_BITS = 256;
const MAX_SECRET_BITS = 4096;
const BITS_PER_BYTE = 8;
const WRITE_OPTIONS = { obscure: true, nonInteractive: true };
const QUESTIONS = new Map<string, PendingRemoteConfig['question']>([
  ['config_shared_client_id', 'shared-client'],
  ['config_refresh_token', 'refresh-token'],
  ['config_change_team_drive', 'shared-drive'],
]);

interface ConfigContinuation {
  client: RcloneClient;
  type: string;
  identity: string;
  state: string;
  configFingerprint: string;
  prompt: PendingRemoteConfig;
}

function configQuestion(raw: unknown) {
  if (!raw || typeof raw !== 'object') return undefined;
  const { Name, Type, Default, IsPassword, Sensitive } = raw as Record<string, unknown>;
  if (typeof Name !== 'string' || IsPassword === true || Sensitive === true || (Type !== 'bool' && typeof Default !== 'boolean')) return undefined;
  return QUESTIONS.get(Name);
}

async function configIdentity(rc: RcloneClient): Promise<string | undefined> {
  try {
    const [{ executeId }, { config }] = await Promise.all([rc.call('job/list'), rc.call('config/paths')]);
    if (typeof executeId === 'string' && executeId && typeof config === 'string' && config) return JSON.stringify([executeId, config]);
  } catch {
    return undefined;
  }
}

function configFingerprint(config: Record<string, unknown>): string {
  const entries = Object.keys(config).sort().map((key) => [key, config[key]]);
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

function incompleteConfig(reason: string): RemoteConfigResult {
  return { state: 'incomplete', message: `${reason} rclone may have saved partial changes. Open the remote’s editor to retry or finish configuration in rclone.` };
}

export function requireRemoteName(name: unknown, windows: boolean): asserts name is string {
  const problem = remoteNameProblem(name, windows);
  if (problem) throw new Error(`Invalid rclone remote name. ${problem}`);
}

export function generateSecret(bits = DEFAULT_SECRET_BITS): string {
  if (!Number.isSafeInteger(bits) || bits < BITS_PER_BYTE || bits > MAX_SECRET_BITS || bits % BITS_PER_BYTE) {
    throw new Error('Secret size must be a multiple of 8 between 8 and 4096 bits.');
  }
  return randomBytes(bits / BITS_PER_BYTE).toString('hex');
}

function parameters(raw: RemoteParameters): RemoteParameters {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid remote parameters.');
  const values = Object.entries(raw);
  if (values.some(([key, value]) => !OPTION_NAME.test(key) || key.toLowerCase() === 'type'
    || (typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))
    && !(typeof value === 'string' && !/[\r\n\0]/.test(value))))) {
    throw new Error('Invalid remote parameter.');
  }
  return Object.fromEntries(values);
}

function requireWritableRemote(remote: RemoteSummary | undefined): void {
  if (remote?.source === 'environment') throw new Error('This remote is defined by environment variables. Change it where rclone is started.');
}

async function cryptRootToProbe(
  rc: RcloneClient, remotes: RemoteSummary[], target: string, windows: boolean, path = '', source?: string,
): Promise<string | null> {
  const visited = new Set(source === undefined ? [] : [source]);
  let current = target;
  let backingCrypt: RemoteSummary | undefined;
  for (;;) {
    if (visited.has(current)) throw new Error('Circular crypt remote chain.');
    visited.add(current);
    const remote = remotes.find((entry) => entry.name === current);
    if (backingCrypt?.targetPath === null) {
      if (remote?.isCrypt) return null;
      const { remote: fs } = await rc.call('config/get', { name: backingCrypt.name });
      if (!fs) throw new Error('Missing crypt target remote.');
      return fs;
    }
    if (!remote) throw new Error('Unknown crypt target remote.');
    if (!remote.isCrypt) {
      const savedPath = backingCrypt?.targetPath ?? path;
      const backingPath = windows ? savedPath.replaceAll('\\', '/') : savedPath;
      return posix.resolve('/', backingPath) === '/' ? remoteFs(current) : null;
    }
    if (remote.targetRemote === null) return null;
    backingCrypt = remote;
    current = remote.targetRemote;
  }
}

function requiresBucket({ bucketBased, bucketBasedRootOk, root }: Awaited<ReturnType<RcloneClient['fsFeatures']>>): boolean {
  return bucketBased && !bucketBasedRootOk && !root;
}

async function validateCryptParameters(rc: RcloneClient, remotes: RemoteSummary[], name: string, config: RemoteParameters, windows: boolean): Promise<void> {
  const target = typeof config.remote === 'string' ? describeFs(config.remote, windows) : undefined;
  if (!target?.remote || target.path === null) throw new Error('Invalid rclone remote name.');
  requireRemoteName(target.remote, windows);
  const normalized = remotePath(target.path, true, null);
  const path = normalized.trim() ? normalized : '';
  const fs = await cryptRootToProbe(rc, remotes, target.remote, windows, path, name);
  if (fs !== null && requiresBucket(await rc.fsFeaturesAt(fs))) {
    throw new Error('Choose a bucket or share subfolder for this storage remote.');
  }
  config.remote = remoteFs(target.remote, path);
}

type RemoteContext = Pick<RcloneSupervisor, 'client' | 'isCurrentClient'> & {
  platform: () => string | null;
  references: () => { profiles: MountProfile[]; jobs: SyncJob[]; configId: string | null };
};

export function openRemotes({ client, isCurrentClient, platform, references }: RemoteContext, auth: Pick<RcloneAuth, 'token'>) {
  const write = createSerialQueue();
  const usesWindowsPaths = () => platform() === 'win32';
  const continuations = new Map<string, ConfigContinuation>();

  async function configResult(rc: RcloneClient, name: string, type: string, identity: string | undefined, response: Record<string, unknown>): Promise<RemoteConfigResult> {
    const { State, Option, Error: failure } = response;
    if (failure !== undefined && failure !== '') return incompleteConfig('rclone reported a configuration error.');
    if ((State === undefined || State === '') && Option == null) return { state: 'complete' };
    const question = configQuestion(Option);
    if (typeof State !== 'string' || !State || !question) {
      return incompleteConfig('rclone requested a configuration step that LudyRudy cannot display.');
    }
    const [config, currentIdentity] = await Promise.all([
      rc.call('config/get', { name }).catch(() => undefined), configIdentity(rc),
    ]);
    if (!identity || identity !== currentIdentity || config?.type !== type || !isCurrentClient(rc)) {
      return incompleteConfig('The configuration step could not be resumed.');
    }
    const prompt: PendingRemoteConfig = { state: 'pending', id: randomUUID(), question };
    continuations.set(name, { client: rc, type, identity, state: State, configFingerprint: configFingerprint(config), prompt });
    return prompt;
  }

  async function listProviders(rc = client()): Promise<ProviderInfo[]> {
    const { providers } = await rc.call('config/providers');
    return projectRemoteProviders(providers);
  }

  async function authorization(rc: RcloneClient, draft: RemoteAuthDraft, identity: string | undefined, knownProvider?: ProviderInfo): Promise<AuthorizationConfig> {
    if (!identity) throw new Error('Could not identify the rclone daemon and config. Reconnect before authorizing.');
    const changes = parameters(draft.parameters);
    const remote = draft.name;
    if (remote !== undefined) requireRemoteName(remote, usesWindowsPaths());
    const [provider, saved] = await Promise.all([
      knownProvider ?? listProviders(rc).then((items) => items.find(({ name }) => name === draft.type)),
      remote === undefined ? undefined : rc.call('config/get', { name: remote }),
    ]);
    if (!provider?.isOAuth) throw new Error('Unknown OAuth provider.');
    if (!isCurrentClient(rc) || (remote !== undefined && saved?.type !== provider.name)) {
      throw new Error('The remote changed. Reopen the editor before authorizing.');
    }
    const source = { ...saved, ...changes };
    const values = Object.fromEntries(provider.options.flatMap(({ name }) => {
      if (name === 'token' || name.startsWith('config_') || !Object.hasOwn(source, name)) return [];
      const value = source[name];
      if (typeof value !== 'string' && typeof value !== 'boolean' && typeof value !== 'number') return [];
      const text = String(value);
      if (text.includes('\0')) throw new Error('Invalid OAuth configuration value.');
      return text === '' ? [] : [[name, text]];
    }));
    return { client: rc, provider: provider.name, prefix: provider.prefix, remote, daemonIdentity: identity, values };
  }

  async function configFor(rc: RcloneClient, draft: RemoteDraft, identity: string | undefined, editing: boolean, provider?: ProviderInfo): Promise<RemoteParameters> {
    const config = parameters(draft.parameters);
    if (draft.authSessionId !== undefined) {
      if (typeof draft.authSessionId !== 'string') throw new Error('Invalid authorization session.');
      const effective = await authorization(rc, { type: draft.type, name: editing ? draft.name : undefined, parameters: config }, identity, provider);
      config.token = auth.token(draft.authSessionId, effective);
    }
    return config;
  }

  function createRemote(draft: RemoteDraft, template?: string): Promise<RemoteConfigResult> {
    return write(async () => {
      const windows = usesWindowsPaths();
      requireRemoteName(draft?.name, windows);
      const rc = client();
      const remotes = await rc.listRemotes(windows);
      if (remotes.some(({ name }) => name === draft.name)) throw new Error(DUPLICATE_REMOTE);
      const provider = (await listProviders(rc)).find(({ name }) => name === draft.type);
      if (!provider) throw new Error('Unknown rclone provider.');
      const identity = await configIdentity(rc);
      let config = await configFor(rc, draft, identity, false, provider);
      if (template !== undefined) {
        requireRemoteName(template, windows);
        const { type, ...saved } = await rc.call('config/get', { name: template });
        if (type !== 'crypt' || !provider.isCrypt) throw new Error('The template vault is unavailable.');
        for (const key of ['password', 'password2']) {
          const replacement = config[key];
          if (typeof replacement === 'string' && replacement) {
            config[key] = (await rc.call('core/obscure', { clear: replacement })).obscured;
          }
        }
        config = { ...saved, ...config };
        if (!config.password) throw new Error('Enter a vault password. The template has no saved password.');
      }
      if (provider.isCrypt) await validateCryptParameters(rc, remotes, draft.name, config, windows);
      if (!isCurrentClient(rc)) throw new Error('The rclone connection changed.');
      continuations.delete(draft.name);
      const result = await rc.call('config/create', { name: draft.name, type: provider.name, parameters: config,
        opt: template === undefined ? WRITE_OPTIONS : { nonInteractive: true, noObscure: true } });
      return configResult(rc, draft.name, provider.name, identity, result);
    });
  }

  return {
    listProviders,
    async remoteFeatures(remote: string): Promise<RemoteRootFeatures> {
      const windows = usesWindowsPaths();
      requireRemoteName(remote, windows);
      const rc = client();
      const remotes = await rc.listRemotes(windows);
      if (!remotes.some(({ name }) => name === remote)) throw new Error('Unknown rclone remote.');
      const fs = await cryptRootToProbe(rc, remotes, remote, windows);
      const features = await rc.fsFeaturesAt(fs ?? remoteFs(remote));
      const { bucketBased, bucketBasedRootOk } = features;
      return { bucketBased, bucketBasedRootOk, requiresBucket: fs !== null && requiresBucket(features) };
    },
    async authorization(draft: RemoteAuthDraft): Promise<AuthorizationConfig> {
      if (!draft || typeof draft !== 'object' || typeof draft.type !== 'string') throw new Error('Invalid authorization request.');
      const rc = client();
      return authorization(rc, draft, await configIdentity(rc));
    },
    async remoteEditor(remote?: Pick<RemoteSummary, 'name' | 'type'>): Promise<RemoteEditorData> {
      const rc = client();
      if (!remote) return { providers: await listProviders(rc), values: {} };
      const windows = usesWindowsPaths();
      requireRemoteName(remote.name, windows);
      const [providers, config] = await Promise.all([listProviders(rc), rc.call('config/get', { name: remote.name })]);
      if (!isCurrentClient(rc) || config.type !== remote.type) throw new Error('The remote changed. Reopen the editor to reload its settings.');
      const provider = providers.find(({ name }) => name === config.type);
      if (!provider) throw new Error('Unknown rclone provider.');
      const data = projectRemoteEditor(provider, config, windows);
      const current = continuations.get(remote.name);
      if (current?.client === rc && current.configFingerprint === configFingerprint(config)
        && current.identity === await configIdentity(rc) && isCurrentClient(rc)
        && continuations.get(remote.name) === current) {
        data.configuration = current.prompt;
      }
      return data;
    },
    createRemote: (draft: RemoteDraft) => createRemote(draft),
    createCryptRemote(draft: CryptDraft): Promise<RemoteConfigResult> {
      requireRemoteName(draft?.targetRemote, usesWindowsPaths());
      if (typeof draft.targetPath !== 'string' || typeof draft.password !== 'string' || (!draft.password && draft.template === undefined) ||
        (draft.salt !== undefined && typeof draft.salt !== 'string') ||
        !['standard', 'obfuscate', 'off'].includes(draft.filenameEncryption) || typeof draft.directoryNameEncryption !== 'boolean') {
        throw new Error('Invalid crypt remote settings.');
      }
      return createRemote({ name: draft.name, type: 'crypt', parameters: {
        remote: remoteFs(draft.targetRemote, draft.targetPath), ...(draft.password ? { password: draft.password } : {}),
        ...(draft.salt ? { password2: draft.salt } : {}), filename_encryption: draft.filenameEncryption,
        directory_name_encryption: draft.directoryNameEncryption,
      } }, draft.template);
    },
    updateRemote(draft: RemoteDraft): Promise<RemoteConfigResult> {
      return write(async () => {
        const windows = usesWindowsPaths();
        requireRemoteName(draft?.name, windows);
        const rc = client();
        const remotes = await rc.listRemotes(windows);
        const existing = remotes.find(({ name }) => name === draft.name);
        if (!existing) throw new Error('Unknown rclone remote.');
        requireWritableRemote(existing);
        if (draft.type !== existing.type) throw new Error('The remote provider cannot be changed.');
        const identity = await configIdentity(rc);
        const config = await configFor(rc, draft, identity, true);
        if (existing.isCrypt && 'remote' in config) await validateCryptParameters(rc, remotes, draft.name, config, windows);
        if (!isCurrentClient(rc)) throw new Error('The rclone connection changed.');
        continuations.delete(draft.name);
        const result = await rc.call('config/update', { name: draft.name, parameters: config, opt: WRITE_OPTIONS });
        return configResult(rc, draft.name, existing.type, identity, result);
      });
    },
    continueRemoteConfig(id: string, answer: boolean): Promise<RemoteConfigResult> {
      return write(async () => {
        const entry = [...continuations].find(([, step]) => step.prompt.id === id);
        if (!entry) return incompleteConfig('This configuration step expired.');
        const [name, current] = entry;
        const rc = current.client;
        if (answer !== (current.prompt.question === 'shared-client')) {
          throw new Error('Invalid configuration answer.');
        }
        continuations.delete(name);
        if (!isCurrentClient(rc)) return incompleteConfig('The rclone connection changed.');
        const [config, identity] = await Promise.all([
          rc.call('config/get', { name }).catch(() => undefined), configIdentity(rc),
        ]);
        if (!isCurrentClient(rc) || identity !== current.identity || config?.type !== current.type
          || configFingerprint(config) !== current.configFingerprint) {
          return incompleteConfig('The remote changed while configuration was paused.');
        }
        const result = await rc.call('config/update', {
          name, parameters: {},
          opt: { ...WRITE_OPTIONS, continue: true, state: current.state, result: String(answer) },
        });
        return configResult(rc, name, current.type, identity, result);
      });
    },
    deleteRemote(name: string): Promise<void> {
      return write(async () => {
        const windows = usesWindowsPaths();
        requireRemoteName(name, windows);
        const rc = client();
        const remotes = await rc.listRemotes(windows);
        requireWritableRemote(remotes.find((remote) => remote.name === name));
        const mounts = (await rc.observeMounts(windows)).map(({ source, view }) => ({ fs: source, mountPoint: view.mountPoint }));
        if (!isCurrentClient(rc)) throw new Error('The rclone connection changed.');
        const message = dependentsMessage(name, remoteDependents(name, { ...references(), remotes, mounts }));
        if (message !== null) throw new Error(message);
        await rc.call('config/delete', { name });
        continuations.delete(name);
      });
    },
    async testRemote(name: string): Promise<void> {
      requireRemoteName(name, usesWindowsPaths());
      const rc = client();
      const { remotes } = await rc.call('config/listremotes');
      if (!remotes?.includes(name)) throw new Error('Unknown rclone remote.');
      await rc.call('operations/stat', { fs: remoteFs(name), remote: '' });
    },
  };
}
