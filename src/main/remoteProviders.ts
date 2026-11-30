import type { ProviderInfo, ProviderOptionSpec, RemoteEditorData } from '@shared/types';
import { describeFs } from './rcloneClient';

const POPULAR = ['drive', 'crypt', 's3', 'b2', 'onedrive', 'dropbox', 'sftp', 'webdav', 'box', 'pcloud', 'mega', 'local'];
export const OPTION_NAME = /^[a-z][a-z0-9_]*$/i;
const PASSWORD_NAME = /secret|password|token|pass$|private_key|key_pem|(?:api_key|sse_customer_key)$/i;
const CREDENTIAL_CONTAINERS = new Set(['headers', 'upstreams']);

function optionSpec(raw: unknown): ProviderOptionSpec[] {
  if (!raw || typeof raw !== 'object') return [];
  const option = raw as Record<string, unknown>;
  const { Name, Help, Type, Required, Advanced, Provider, Default, DefaultStr, Exclusive, Examples, Sensitive, IsPassword } = option;
  if (typeof Name !== 'string' || !OPTION_NAME.test(Name)) return [];
  const password = IsPassword === true || PASSWORD_NAME.test(Name);
  const sensitive = password || Sensitive === true || CREDENTIAL_CONTAINERS.has(Name);
  const boolean = Type === 'bool' || typeof Default === 'boolean';
  const result: ProviderOptionSpec = {
    name: Name,
    input: password ? 'password' : boolean ? 'boolean' : 'text',
    ...(typeof Help === 'string' && Help ? { help: Help } : {}),
    ...(Required === true ? { required: true } : {}),
    ...(Advanced === true ? { advanced: true } : {}),
    ...(typeof Provider === 'string' && Provider ? { provider: Provider } : {}),
  };
  if (sensitive) return [{ ...result, sensitive: true }];
  if (typeof Default === 'boolean') result.defaultValue = Default;
  else if (typeof DefaultStr === 'string') result.defaultValue = DefaultStr;
  else if (typeof Default === 'string' || typeof Default === 'number') result.defaultValue = Default;
  if (Exclusive === true && !boolean && Array.isArray(Examples)) {
    result.choices = Examples.flatMap((raw: unknown) => {
      if (!raw || typeof raw !== 'object') return [];
      const { Value, Help, Provider } = raw as Record<string, unknown>;
      if (typeof Value !== 'string' || typeof Help !== 'string') return [];
      return [{ value: Value, help: Help, ...(typeof Provider === 'string' && Provider ? { provider: Provider } : {}) }];
    });
  }
  return [result];
}

function providerInfo(raw: Record<string, unknown>): ProviderInfo[] {
  if (!raw || typeof raw !== 'object') return [];
  const { Name, Description, Prefix, Options } = raw;
  if (typeof Name !== 'string' || typeof Description !== 'string' || typeof Prefix !== 'string') return [];
  const options = (Array.isArray(Options) ? Options : []).flatMap(optionSpec);
  return [{ name: Name, prefix: Prefix, description: Description, options, popular: POPULAR.includes(Name),
    isOAuth: options.some((option) => option.name === 'token'), isCrypt: Name === 'crypt' }];
}

export function projectRemoteEditor(provider: ProviderInfo, config: Record<string, unknown>, windows: boolean): RemoteEditorData {
  const sensitive = new Set(provider.options.filter((option) => option.sensitive).map(({ name }) => name));
  const values = Object.fromEntries(provider.options.flatMap(({ name }) => {
    if (sensitive.has(name) || !Object.hasOwn(config, name)) return [];
    const value = config[name];
    if (typeof value !== 'string') return [];
    // Connection strings can carry inline credentials even on options rclone doesn't mark sensitive.
    const url = URL.parse(value);
    if (url?.username || url?.password || url?.search || url?.hash ||
      (name === 'remote' && value && describeFs(value, windows).path === null)) {
      sensitive.add(name);
      return [];
    }
    return [[name, value]];
  }));
  const options = provider.options.map((option) => sensitive.has(option.name) && !option.sensitive
    ? { ...option, sensitive: true, defaultValue: undefined, choices: undefined }
    : option);
  return { providers: [{ ...provider, options }], values };
}

export function projectRemoteProviders(providers: Record<string, unknown>[]): ProviderInfo[] {
  if (!Array.isArray(providers)) throw new Error('rclone returned an invalid provider catalog.');
  const rank = (name: string) => POPULAR.includes(name) ? POPULAR.indexOf(name) : POPULAR.length;
  return providers.flatMap(providerInfo).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}
