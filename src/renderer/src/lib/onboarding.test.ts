import { describe, expect, it } from 'vitest';
import type { AppSnapshot } from '@shared/ipc';
import { defaultProfileMountType } from '@shared/mountCapabilities';
import type { RemoteSummary } from '@shared/types';
import { daemonSourceLabel, deriveOnboarding } from './onboarding';

const snapshot: AppSnapshot = {
  remoteRevision: 0,
  daemon: {
    state: 'running', endpoint: null, pid: null, version: 'v1.73.0', binaryPath: null,
    binarySource: 'managed', configPath: null, configEncrypted: null, attached: false, mode: 'managed', hostPlatform: 'win32', error: null,
    configId: null, sessionId: null,
    mountTypes: ['cmount'],
  },
  prereqs: {
    platform: 'win32', rcloneInstalled: true, rcloneVersion: null, rclonePath: null,
    mountBackend: { available: true, name: 'WinFsp', details: '', installUrl: 'https://winfsp.dev/' },
  },
  remotes: [], mounts: [], stats: null, logs: [], stale: {}, jobRuns: [],
};

const remote: RemoteSummary = {
  name: 'drive', source: 'file', type: 'drive', isCrypt: false, usesSharedClient: true, targetRemote: null, targetPath: null,
  filenameEncryption: null, directoryNameEncryption: null, config: {},
};

describe('daemonSourceLabel', () => {
  it.each([
    ['managed', 'Managed rclone v1.73.0'],
    ['path', 'System rclone (PATH) v1.73.0'],
    ['override', 'Custom rclone v1.73.0'],
    ['missing', 'rclone binary missing'],
  ] as const)('labels the managed %s source', (binarySource, label) => {
    expect(daemonSourceLabel({ ...snapshot.daemon, binarySource })).toBe(label);
  });

  it('labels the external daemon regardless of the local binary source', () => {
    const daemon = { ...snapshot.daemon, mode: 'attached', binarySource: 'missing' } as const;
    expect(daemonSourceLabel(daemon)).toBe('External rclone daemon v1.73.0');
    expect(daemonSourceLabel({ ...daemon, version: null })).toBe('External rclone daemon');
  });
});

describe('deriveOnboarding', () => {
  it('guides a connected first-time user to add a remote', () => {
    expect(deriveOnboarding(snapshot)).toEqual({
      show: true,
      canDismiss: false,
      steps: [
        {
          id: 'engine', title: 'rclone engine', state: 'done',
          detail: 'Managed rclone v1.73.0 is running in the background.',
        },
        {
          id: 'remote', title: 'Connect a cloud remote', state: 'current',
          detail: 'Link Google Drive, S3, Dropbox, SFTP, or any rclone storage provider.',
          action: { kind: 'add-remote', label: 'Add remote' },
        },
        {
          id: 'use', title: 'Mount a drive or browse files', state: 'upcoming',
          detail: 'After adding a remote, wrap it with client-side encryption, browse files, or mount it as a local drive.',
        },
      ],
    });
  });

  it('stays active after adding a remote when no mounts exist yet', () => {
    const model = deriveOnboarding({ ...snapshot, remotes: [remote] }, 0);
    expect(model.show).toBe(true);
    expect(model.canDismiss).toBe(true);
    expect(model.steps[1]).toMatchObject({ state: 'done', detail: '1 remote configured.' });
    expect(model.steps[2]).toMatchObject({
      state: 'current',
      action: { kind: 'new-mount', label: 'New mount' },
    });
  });

  it('hides once a remote and a mount profile or active mount exist', () => {
    expect(deriveOnboarding({ ...snapshot, remotes: [remote] }, 1)).toEqual({ show: false, canDismiss: false, steps: [] });
    expect(deriveOnboarding({
      ...snapshot,
      remotes: [remote],
      mounts: [{ id: 'external', profileId: null, fs: 'drive:', mountPoint: 'Z:\\', mountedOn: null, status: 'mounted' }],
    }, 0)).toEqual({ show: false, canDismiss: false, steps: [] });
  });

  it.each(['stopped', 'starting', 'error'] as const)('hides the guide while the managed engine is %s', (state) => {
    const daemon = { ...snapshot.daemon, state, version: null };
    expect(deriveOnboarding({ ...snapshot, daemon })).toEqual({ show: false, canDismiss: false, steps: [] });
  });

  it('hides the guide when remotes could not be loaded', () => {
    expect(deriveOnboarding({ ...snapshot, stale: { remotes: 'Failed to list remotes.' } })).toEqual({ show: false, canDismiss: false, steps: [] });
  });

  it('shows progress during provisioning and a retry route after failure', () => {
    const daemon = { ...snapshot.daemon, state: 'stopped', binarySource: 'missing' } as const;
    const prereqs = { ...snapshot.prereqs, rcloneInstalled: false };
    const step = (rcloneUpdate: AppSnapshot['prereqs']['rcloneUpdate']) =>
      deriveOnboarding({ ...snapshot, daemon, prereqs: { ...prereqs, rcloneUpdate } }).steps[0];
    expect(step({ state: 'downloading' })).toEqual(expect.objectContaining({ state: 'current' }));
    expect(step({ state: 'error', message: 'Offline' })).toMatchObject({ state: 'attention', action: { kind: 'open-settings' } });
  });

  it('does not hide the guide when only mounts are stale', () => {
    expect(deriveOnboarding({ ...snapshot, stale: { mounts: 'x' } }).show).toBe(true);
  });

  it.each(['stopped', 'starting', 'error'] as const)('offers settings when the managed binary is missing while %s', (state) => {
    const daemon = { ...snapshot.daemon, state, binarySource: 'missing', error: 'rclone unavailable' } as const;
    const model = deriveOnboarding({ ...snapshot, daemon });
    expect(model.show).toBe(true);
    expect(model.steps[0]).toMatchObject({
      state: 'attention', detail: 'Install rclone or choose a custom binary in Settings → Daemon & Security.',
      action: { kind: 'open-settings', label: 'Open settings' },
    });
    expect(model.steps[1]).toMatchObject({
      state: 'upcoming', detail: 'Start the rclone engine first, then connect a cloud storage provider.',
    });
  });

  it.each([
    ['stopped', null],
    ['error', 'Could not reach the external daemon.'],
  ] as const)('hides the guide while the external daemon is %s', (state, error) => {
    const daemon = { ...snapshot.daemon, mode: 'attached', attached: true, binarySource: 'missing', state, error } as const;
    expect(deriveOnboarding({ ...snapshot, daemon })).toEqual({ show: false, canDismiss: false, steps: [] });
  });

  it('offers the mount backend installer when a remote exists without a mount backend', () => {
    const mountBackend = { ...snapshot.prereqs.mountBackend, available: false };
    const prereqs = { ...snapshot.prereqs, mountBackend };
    const model = deriveOnboarding({ ...snapshot, prereqs, remotes: [remote] }, 0);
    expect(model.steps[2]).toMatchObject({
      state: 'current',
      action: { kind: 'install-mount-backend', label: 'Install WinFsp' },
    });
  });

  it('offers a mount profile when managed macOS advertises built-in NFS without FUSE', () => {
    const daemon = { ...snapshot.daemon, hostPlatform: 'darwin', mountTypes: ['cmount', 'nfsmount'] };
    const prereqs = { ...snapshot.prereqs, mountBackend: { ...snapshot.prereqs.mountBackend, available: false } };
    expect(deriveOnboarding({ ...snapshot, daemon, prereqs, remotes: [remote] }).steps[2]?.action?.kind).toBe('new-mount');
    expect(defaultProfileMountType(daemon, false)).toBe('nfsmount');
    expect(defaultProfileMountType(daemon, true)).toBeUndefined();
    expect(defaultProfileMountType({ ...daemon, mode: 'attached', mountTypes: ['nfsmount'] }, false)).toBe('nfsmount');
  });

  it('falls back to Open browser when a remote exists and no mount installer URL is available', () => {
    const mountBackend = { ...snapshot.prereqs.mountBackend, available: false, installUrl: '' };
    const prereqs = { ...snapshot.prereqs, mountBackend };
    const model = deriveOnboarding({ ...snapshot, prereqs, remotes: [remote] }, 0);
    expect(model.steps[2]).toMatchObject({
      state: 'current',
      action: { kind: 'open-browser', label: 'Open browser' },
    });
  });
});
