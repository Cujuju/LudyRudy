const MAX_ERROR_BODY_BYTES = 16 * 1024;
const RETRYABLE_MOUNT_STATUSES = new Set([408, 429, 502, 503, 504]);
const MOUNT_HTTP_STATUS = /\b(?:http(?:\/\d(?:\.\d)?)?|status(?:\s*code)?|googleapi: error)[\s:=]+(\d{3})\b/gi;
const PERMANENT_MOUNT_FAILURES = [
  /\b(?:invalid_grant|didn't find section in config file|missing config(?:uration)? section|config(?:uration)? section (?:not found|is missing))\b/i,
  /\b(?:invalid mount (?:option|type)|mount (?:option|type)[^\n]*(?:not registered|invalid|not supported)|daemon option not supported over the API)\b/i,
  /\b(?:object not found|directory not found|file does not exist)\b/i,
];
const TRANSIENT_MOUNT_FAILURES = [
  /\b(?:no such host|server misbehaving|temporary failure in name resolution|lookup [^\n]*(?:timeout|timed? out))\b/i,
  /\b(?:temporary error during hostname resolution|wsatry_again)\b/i,
  /\b(?:network is unreachable|no route to host|host is unreachable|unreachable network|connection (?:refused|reset|timed out))\b/i,
  /\b(?:i\/o timeout|tls handshake timeout|context deadline exceeded|unexpected eof|wsarecv|wsasend|connectex)\b/i,
];

export function fileSystemDiagnostic(error: string | undefined): string | undefined {
  switch (error) {
    case 'object not found':
      return 'The file was not found. Check the remote path.';
    case 'file does not exist':
      return 'The path was not found.';
    case 'directory not found':
    case 'error in ListJSON: directory not found':
      return 'The directory was not found. Check the remote path.';
  }
  if (error?.startsWith("didn't find section in config file (")) {
    return 'The remote is missing from the daemon configuration.';
  }
}

async function readRcError(response: Response): Promise<string | undefined> {
  const body = response.body;
  if (!body) return;
  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    await body.cancel().catch(() => undefined);
    return;
  }
  const reader = body.getReader();
  try {
    const bytes = new Uint8Array(MAX_ERROR_BODY_BYTES);
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.byteLength) return;
      bytes.set(value, length);
      length += value.byteLength;
    }
    const data: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
    if (data !== null && typeof data === 'object' && 'error' in data && typeof data.error === 'string') {
      return data.error;
    }
  } catch {
    return undefined;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function rcFailureDiagnostic(
  method: string, response: Response, noClobber: boolean,
): Promise<{ diagnostic?: string; transient: boolean }> {
  const status = response.status;
  if (status === 401 || status === 403) {
    await response.body?.cancel().catch(() => undefined);
    return { diagnostic: 'Check the rclone RC credentials and permissions.', transient: false };
  }
  // Error JSON can echo request parameters. Only fixed messages leave this module.
  const error = await readRcError(response);
  const diagnostic = rcDiagnostic(method, status, error, noClobber);
  const text = error ?? '';
  if (method !== 'mount/mount' || PERMANENT_MOUNT_FAILURES.some((pattern) => pattern.test(text))) return { diagnostic, transient: false };
  const statuses = [status, ...Array.from(text.matchAll(MOUNT_HTTP_STATUS), (match) => Number(match[1]))];
  const transient = !statuses.includes(401) && !statuses.includes(403)
    && (statuses.some((code) => RETRYABLE_MOUNT_STATUSES.has(code)) || TRANSIENT_MOUNT_FAILURES.some((pattern) => pattern.test(text)));
  return { diagnostic, transient };
}

export function rcJobFailure(method: string, error: string | undefined, noClobber: boolean) {
  const status = error === 'object not found' || error === 'directory not found' ? 404 : 500;
  return { status, diagnostic: rcDiagnostic(method, status, error, noClobber) };
}

function rcDiagnostic(method: string, status: number, error: string | undefined, noClobber: boolean): string | undefined {
  if (status === 500 && noClobber && (
    error === 'immutable file modified' || error === 'is a directory not a file' || error === 'is a file not a directory'
  )) return 'The destination already exists.';
  if (method.startsWith('operations/') || method.startsWith('sync/')) return fileSystemDiagnostic(error);
  if (method === 'mount/mount') {
    if (error === 'mount option specified is not registered, or is invalid') return 'Choose a mount type supported by the daemon.';
    if (error === 'daemon option not supported over the API') return 'Remove the daemon option from the mount profile.';
    return fileSystemDiagnostic(error);
  }
  if (method === 'mount/unmount' && error === 'mount not found') return 'The mount is no longer active.';
  if (method.startsWith('vfs/')) {
    if (error?.startsWith('no VFS found with name ')) return 'The mount cache is no longer active.';
    if (error?.startsWith('more than one VFS active with name ')) return 'More than one mount cache matches this filesystem.';
  }
  if (method.startsWith('job/') && error === 'job not found') return 'The daemon no longer has this job.';
}
