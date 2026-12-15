export function parseStableSemver(tag: string): [number, number, number] | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  if (!match) return null;
  const parts: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return parts.every(Number.isSafeInteger) ? parts : null;
}

export function isNewerVersion(current: string, candidate: string): boolean {
  const pinned = parseStableSemver(current);
  const latest = parseStableSemver(candidate);
  if (!pinned || !latest) return false;
  const [major, minor, patch] = latest;
  const [pinnedMajor, pinnedMinor, pinnedPatch] = pinned;
  if (major !== pinnedMajor) return major > pinnedMajor;
  if (minor !== pinnedMinor) return minor > pinnedMinor;
  return patch > pinnedPatch;
}
