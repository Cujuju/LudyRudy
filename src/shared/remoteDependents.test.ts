import { expect, it } from 'vitest';
import { dependentsMessage, remoteDependents } from './remoteDependents';
import type { MountProfile, RemoteSummary, SyncJob } from './types';

function remote(name: string, targetRemote: string | null = null): RemoteSummary {
  return {
    name, source: 'file', type: targetRemote === null ? 'sftp' : 'crypt', isCrypt: targetRemote !== null,
    usesSharedClient: false, targetRemote, targetPath: null, filenameEncryption: null, directoryNameEncryption: null,
    config: {},
  };
}

function profile(name: string, configId: string | null): MountProfile {
  return {
    id: name, name, configId, remote: 'drive', remotePath: '', mountPoint: '/mnt/drive', autoMount: false,
    vfsCacheMode: 'off', vfsCacheMaxSize: '', vfsCacheMaxAge: '', readOnly: false, extraFlags: [],
  };
}

function job(name: string, configId: string | null, source: string, destination: string): SyncJob {
  return {
    id: name, name, configId, source, destination, mode: 'copy', excludes: [], dryRunDefault: false, enabled: true,
  };
}

it('finds direct vaults, current and unscoped saved references, and mounts with overridden remotes', () => {
  expect(remoteDependents('drive', {
    remotes: [remote('drive'), remote('vault', 'drive'), remote('nested', 'vault')],
    mounts: [{ fs: 'drive{abc}:path', mountPoint: '/mnt/drive' }],
    profiles: [profile('Desktop', 'current'), profile('Different config', 'other'), profile('Legacy', null)],
    jobs: [
      job('Export', 'current', 'drive:', 'backup:drive'),
      job('Import', null, 'backup:', 'drive:restored'),
      job('Different config', 'other', 'drive:', 'backup:'),
    ],
    configId: 'current',
  })).toEqual({
    vaults: ['vault'],
    mountProfiles: ['Desktop', 'Legacy'],
    mounts: ['/mnt/drive'],
    jobs: ['Export', 'Import'],
  });
});

it('finds config-bound profiles when the current config is unknown', () => {
  expect(remoteDependents('drive', {
    remotes: [], mounts: [], profiles: [profile('Desktop', 'cfg-a')], jobs: [], configId: null,
  }).mountProfiles).toEqual(['Desktop']);
});

it('formats the blocker groups in order and returns null when empty', () => {
  const empty = { vaults: [], mountProfiles: [], mounts: [], jobs: [] };
  expect(dependentsMessage('drive', empty)).toBeNull();
  expect(dependentsMessage('drive', { ...empty, mounts: ['/mnt/drive'] }))
    .toBe('Remove what uses drive first: mounted drives /mnt/drive.');
  expect(dependentsMessage('drive', {
    vaults: ['a', 'b'], mountProfiles: ['Desktop'], mounts: ['/mnt/drive'], jobs: ['Import'],
  })).toBe('Remove what uses drive first: vaults a, b; mount profiles Desktop; mounted drives /mnt/drive; jobs Import.');
});
