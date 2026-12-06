import { randomUUID } from 'node:crypto';
import type { RcItem, RcResponse } from '../../src/main/rcloneResponses.ts';

export type DemoRcMethods = Record<string, (input: Record<string, unknown>) => object>;

export const KIB = 1024;
export const MIB = KIB ** 2;
export const GIB = KIB ** 3;
export const DEMO_CONFIG_PATH = '/demo/rclone.conf';
export const DEMO_TIMESTAMP = '2026-11-20T18:45:00Z';
export const JOURNAL = { name: 'journal.txt', encrypted: 'encrypted-journal' };
export const RELEASE_MOUNTS: Partial<Record<string, string[]>> = {
  'win32-x64': ['cmount'],
  'linux-x64': ['mount', 'mount2', 'nfsmount'],
  'darwin-x64': ['cmount', 'mount2', 'nfsmount'],
  'darwin-arm64': ['cmount', 'nfsmount'],
};
export const REMOTES = {
  gdrive: { type: 'drive', token: JSON.stringify({ access_token: randomUUID() }) },
  'gdrive-vault': { type: 'crypt', remote: 'gdrive:vault', password: randomUUID(), filename_encryption: 'standard', directory_name_encryption: 'true' },
  'b2-backups': { type: 'b2' },
  's3-media': { type: 's3', provider: 'AWS', region: 'us-west-2' },
  'nas-sftp': { type: 'sftp', host: 'nas.example.test', port: '2222', key_use_agent: 'true' },
};

export function item(path: string, type?: string, size = 0): RcItem {
  return { Path: path, Name: path.split('/').at(-1)!, Size: type ? size : -1, MimeType: type ?? 'inode/directory', ModTime: DEMO_TIMESTAMP, IsDir: !type,
    ID: randomUUID() };
}

export const LISTINGS: Record<string, Record<string, RcItem[]>> = {
  gdrive: {
    '': [item('Documents'), item('Photos'), item('schedule.pdf', 'application/pdf', 850_000)],
    Photos: [item('Photos/reports.zip', 'application/zip', 512 * MIB)],
    Documents: [item('Documents/field-notes.txt', 'text/plain', 12_000)],
  },
  'gdrive-vault': { '': [item('Archive'), item('Private'), item(JOURNAL.name, 'text/plain', 14_100)] },
  'b2-backups': { '': [item('laptop-backups'), item('photo-backups')] },
  's3-media': { '': [item('media-library'), item('raw-uploads')] },
  'nas-sftp': { '': [item('home'), item('shared')] },
};
export const PROVIDERS = [
  ['drive', 'Google Drive'], ['crypt', 'Encrypt and decrypt a remote'], ['b2', 'Backblaze B2'], ['s3', 'Amazon S3'],
  ['sftp', 'SSH File Transfer Protocol'], ['onedrive', 'Microsoft OneDrive'], ['dropbox', 'Dropbox'], ['webdav', 'WebDAV'],
  ['box', 'Box'], ['pcloud', 'pCloud'], ['mega', 'MEGA'], ['local', 'Local filesystem'], ['memory', 'In-memory storage'],
  ['smb', 'SMB / CIFS'],
].map(([Name, Description]) => ({
  Name, Prefix: Name, Description, Options: Name === 'crypt' ? [
    { Name: 'remote', Required: true }, { Name: 'password', IsPassword: true, Required: true },
    { Name: 'filename_encryption', Default: 'standard', Exclusive: true, Examples: [
      { Value: 'standard', Help: 'Encrypt filenames' }, { Value: 'obfuscate', Help: 'Obfuscate filenames' },
      { Value: 'off', Help: 'Keep filenames visible' },
    ] }, { Name: 'directory_name_encryption', Default: true, Type: 'bool' },
  ] : Name === 'sftp' ? [
    { Name: 'host', Required: true, Sensitive: true }, { Name: 'user', Sensitive: true }, { Name: 'pass', IsPassword: true },
    { Name: 'key_use_agent', Default: false, Type: 'bool' },
    { Name: 'port', Default: 22, Advanced: true }, { Name: 'key_file', Advanced: true },
  ] : ['drive', 'onedrive', 'dropbox', 'box', 'pcloud'].includes(Name ?? '') ? [{ Name: 'token' }] : [],
}));
export const TRANSFER = {
  name: 'Photos/field-trip.zip', size: 512 * MIB, bytes: 256 * MIB, speed: 8 * MIB, eta: 32,
  srcFs: 'gdrive:Photos', dstFs: 'gdrive-vault:Archive',
};
export const EMPTY_STATS: RcResponse<'core/stats'> = {
  bytes: 0, totalBytes: 0, speed: 0, eta: null, transfers: 0, totalTransfers: 0, checks: 0, errors: 0,
};

export class DemoOperationError extends Error {
  readonly status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.status = status;
  }
}

export function asString(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a string.');
  return value;
}
