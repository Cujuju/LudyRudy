import type { ActiveMount, MountProfile, RemoteSummary, SyncJob } from './types';

export interface RemoteDependents {
  vaults: string[];
  mountProfiles: string[];
  mounts: string[];
  jobs: string[];
}

export function remoteDependents(name: string, input: {
  remotes: readonly RemoteSummary[];
  mounts: readonly Pick<ActiveMount, 'fs' | 'mountPoint'>[];
  profiles: readonly MountProfile[];
  jobs: readonly SyncJob[];
  configId: string | null;
}): RemoteDependents {
  const inConfig = (configId: string | null) =>
    input.configId === null || configId === null || configId === input.configId;
  const jobPathPrefix = `${name}:`;
  return {
    vaults: input.remotes.filter(({ isCrypt, targetRemote }) => isCrypt && targetRemote === name)
      .map((remote) => remote.name),
    mountProfiles: input.profiles.filter(({ remote, configId }) => remote === name && inConfig(configId))
      .map((profile) => profile.name),
    mounts: input.mounts.filter(({ fs }) => {
      const separator = fs.indexOf(':');
      return separator !== -1 && fs.slice(0, separator).replace(/\{[^{}]*\}$/, '') === name;
    }).map(({ mountPoint }) => mountPoint),
    jobs: input.jobs.filter(({ configId, source, destination }) =>
      inConfig(configId) && (source.startsWith(jobPathPrefix) || destination.startsWith(jobPathPrefix)))
      .map((job) => job.name),
  };
}

export function dependentsMessage(name: string, dependents: RemoteDependents): string | null {
  const groups: [label: string, names: string[]][] = [
    ['vaults', dependents.vaults],
    ['mount profiles', dependents.mountProfiles],
    ['mounted drives', dependents.mounts],
    ['jobs', dependents.jobs],
  ];
  const listed = groups.filter(([, names]) => names.length).map(([label, names]) => `${label} ${names.join(', ')}`);
  return listed.length ? `Remove what uses ${name} first: ${listed.join('; ')}.` : null;
}
