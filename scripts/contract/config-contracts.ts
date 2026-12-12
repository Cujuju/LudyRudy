import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { remoteFs } from '../../src/main/rcloneClient';
import {
  BUCKET, CRYPT_REMOTE, MEMORY_REMOTE, WRITE_OPTIONS, createConfig, createCrypt,
  remoteService, type ContractTarget,
} from './harness';

export function registerConfigContracts(target: () => ContractTarget) {
  const drive = { name: 'contract-offline-drive', type: 'drive', parameters: { scope: 'drive.readonly' } };

  it('config/providers exposes memory and the crypt password schema', async () => {
    const providers = await remoteService(target().rc).listProviders();
    expect(providers).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'memory', prefix: 'memory', isCrypt: false }),
      expect.objectContaining({ name: 'crypt', isCrypt: true, options: expect.arrayContaining([
        expect.objectContaining({ name: 'password', input: 'password', sensitive: true }),
      ]) }),
    ]));
  });

  it('config/create, update, get, dump, listremotes, and delete agree on persisted values', async () => {
    const { rc } = target();
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    const password = randomUUID();
    await expect(createCrypt(rc, password)).resolves.toEqual({ state: 'complete' });
    const parameters = { directory_name_encryption: false };
    await rc.call('config/update', { name: CRYPT_REMOTE, parameters, opt: WRITE_OPTIONS });
    const saved = await rc.call('config/get', { name: CRYPT_REMOTE });
    expect(saved).toMatchObject({
      type: 'crypt', remote: remoteFs(MEMORY_REMOTE, BUCKET), filename_encryption: 'standard', directory_name_encryption: 'false',
      password: expect.stringMatching(/\S/),
    });
    expect(saved.password).not.toBe(password);
    await expect(rc.call('config/dump')).resolves.toMatchObject({ [MEMORY_REMOTE]: { type: 'memory' }, [CRYPT_REMOTE]: saved });
    expect((await rc.call('config/listremotes')).remotes).toEqual(expect.arrayContaining([MEMORY_REMOTE, CRYPT_REMOTE]));
    await rc.call('config/delete', { name: CRYPT_REMOTE });
    await rc.call('config/delete', { name: MEMORY_REMOTE });
    const { remotes } = await rc.call('config/listremotes');
    const dump = await rc.call('config/dump');
    for (const name of [MEMORY_REMOTE, CRYPT_REMOTE]) {
      expect(remotes ?? []).not.toContain(name);
      expect(dump).not.toHaveProperty(name);
    }
  });

  it('creates an edited crypt template with inherited or replaced credentials', async () => {
    const { rc } = target();
    const service = remoteService(rc);
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await createCrypt(rc);
    await rc.call('config/update', { name: CRYPT_REMOTE, parameters: { password2: randomUUID(), suffix: '.vault' }, opt: WRITE_OPTIONS });
    const source = await rc.call('config/get', { name: CRYPT_REMOTE });
    const draft = {
      name: 'template-copy', template: CRYPT_REMOTE, targetRemote: MEMORY_REMOTE, targetPath: 'new-folder',
      password: '', filenameEncryption: 'off' as const, directoryNameEncryption: false,
    };
    await service.createCryptRemote(draft);
    const copy = await rc.call('config/get', { name: draft.name });
    expect(copy).toEqual({ ...source, remote: remoteFs(MEMORY_REMOTE, draft.targetPath), filename_encryption: 'off', directory_name_encryption: 'false' });
    const replacement = randomUUID();
    await service.createCryptRemote({ ...draft, name: 'another-copy', password: replacement });
    const changed = await rc.call('config/get', { name: 'another-copy' });
    expect(changed.password).toBeTruthy();
    expect(changed.password).not.toBe(replacement);
    expect(changed.password).not.toBe(copy.password);
    expect(changed.password2).toBe(copy.password2);
    await expect(service.createCryptRemote({ ...draft, name: CRYPT_REMOTE })).rejects.toThrow('already exists');
    await expect(rc.call('config/get', { name: CRYPT_REMOTE })).resolves.toEqual(source);
  });

  it('remoteInventory redacts passwords but fingerprints changes to them', async () => {
    const { rc } = target();
    await createConfig(rc, MEMORY_REMOTE, 'memory');
    await createCrypt(rc);
    const windows = process.platform === 'win32';
    const before = await rc.remoteInventory(windows);
    expect(before.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(before.remotes.find(({ name }) => name === CRYPT_REMOTE)).toEqual({
      name: CRYPT_REMOTE, source: 'file', type: 'crypt', isCrypt: true, targetRemote: MEMORY_REMOTE, targetPath: BUCKET,
      filenameEncryption: 'standard', directoryNameEncryption: true, usesSharedClient: false,
      config: { type: 'crypt', remote: remoteFs(MEMORY_REMOTE, BUCKET), filename_encryption: 'standard', directory_name_encryption: 'true' },
    });
    await expect(rc.remoteInventory(windows)).resolves.toEqual(before);
    await rc.call('config/update', { name: CRYPT_REMOTE, parameters: { password: randomUUID() }, opt: WRITE_OPTIONS });
    const after = await rc.remoteInventory(windows);
    expect(after.remotes).toEqual(before.remotes);
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it.each(['create', 'update'] as const)('remoteService resumes %s configuration prompts without cloud OAuth', async (action) => {
    const { rc } = target();
    const { name, type } = drive;
    const token = JSON.stringify({ access_token: randomUUID() });
    const service = remoteService(rc);
    if (action === 'update') await createConfig(rc, name, type, { token });
    let result = action === 'create'
      ? await service.createRemote({ ...drive, parameters: { ...drive.parameters, token } })
      : await service.updateRemote(drive);
    for (const [question, answer] of [['shared-client', true], ['refresh-token', false], ['shared-drive', false]] as const) {
      expect(result).toMatchObject({ state: 'pending', question, id: expect.stringMatching(/\S/) });
      if (result.state !== 'pending') throw new Error(`Missing ${question} continuation.`);
      await expect(service.remoteEditor(drive)).resolves.toMatchObject({ configuration: result });
      const { id } = result;
      result = await service.continueRemoteConfig(id, answer);
      await expect(service.continueRemoteConfig(id, answer)).resolves.toMatchObject({ state: 'incomplete', message: expect.stringContaining('expired') });
    }
    expect(result).toEqual({ state: 'complete' });
    await expect(rc.call('config/get', { name })).resolves.toMatchObject({ type, token, ...drive.parameters });
    expect(await service.remoteEditor(drive)).not.toHaveProperty('configuration');
  });

  it('Drive with custom OAuth credentials skips token refresh when a token is passed', async () => {
    const { rc } = target();
    const { name, type } = drive;
    const token = JSON.stringify({ access_token: randomUUID() });
    const parameters = { ...drive.parameters, client_id: randomUUID(), client_secret: randomUUID(), token };
    const sharedDrive = { State: 'teamdrive_ok', Option: { Name: 'config_change_team_drive', Type: 'bool' } };
    const refreshToken = { State: '*oauth-confirm,teamdrive,oauth,', Option: { Name: 'config_refresh_token', Type: 'bool' } };
    await expect(createConfig(rc, name, type, parameters)).resolves.toMatchObject(sharedDrive);
    await expect(rc.call('config/update', { name, parameters: drive.parameters, opt: WRITE_OPTIONS })).resolves.toMatchObject(refreshToken);
    await expect(rc.call('config/update', { name, parameters: { ...drive.parameters, token }, opt: WRITE_OPTIONS })).resolves.toMatchObject(sharedDrive);
  });

  it('config/update stops at an unsupported continuation without changing the saved remote', async () => {
    const { rc } = target();
    const { name, type } = drive;
    await createConfig(rc, name, type);
    const service = remoteService(rc);
    const step = await service.updateRemote(drive);
    expect(step).toMatchObject({ state: 'pending', question: 'shared-client' });
    if (step.state !== 'pending') throw new Error('Missing shared client continuation.');
    const saved = await rc.call('config/get', { name });
    expect(saved).toEqual({ type, ...drive.parameters });
    await expect(service.continueRemoteConfig(step.id, true)).resolves.toMatchObject({
      state: 'incomplete', message: expect.stringContaining('cannot display'),
    });
    await expect(rc.call('config/get', { name })).resolves.toEqual(saved);
    await expect(service.remoteEditor(drive)).resolves.not.toHaveProperty('configuration');
  });
}
