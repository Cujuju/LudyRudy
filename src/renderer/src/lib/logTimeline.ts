import type { LogLine } from '@shared/types';

export const LEVEL_NAMES = { info: 'Info', warn: 'Warning', error: 'Error' };
export const LOG_LEVELS = ['info', 'warn', 'error'] as const;
const INTERVALS = 24;
const MINIMUM_SPAN_MS = 2_000;

export function logTimeline(lines: LogLine[]) {
  const dated = lines.map((line) => ({ line, time: Date.parse(line.ts) })).filter(({ time }) => Number.isFinite(time));
  const times = dated.map(({ time }) => time);
  const end = Math.max(...times);
  const start = Math.min(...times, end - MINIMUM_SPAN_MS);
  const duration = end - start;
  const lanes = LOG_LEVELS.map((level) => {
    const groups = new Map<number, LogLine[]>();
    for (const { line, time } of dated) {
      if (line.level !== level) continue;
      const slot = Math.round((time - start) * INTERVALS / duration);
      const bucket = groups.get(slot) ?? [];
      bucket.push(line);
      groups.set(slot, bucket);
    }
    const markers = Array.from(groups, ([slot, entries]) => ({ position: slot / INTERVALS, entries }))
      .sort((a, b) => a.position - b.position);
    return { level, markers, count: lines.filter((line) => line.level === level).length };
  });
  return { lanes, ticks: times.length ? [start, start + duration / 2, end] : [] };
}

export function markerForEntry(lanes: ReturnType<typeof logTimeline>['lanes'], entry: LogLine) {
  const lane = lanes.find(({ level, markers }) => level === entry.level && markers.length)
    ?? lanes.find(({ markers }) => markers.length);
  if (!lane) return;
  const match = lane.markers.findIndex(({ entries }) => entries.includes(entry));
  const index = match >= 0 ? match : lane.markers.length - 1;
  return { level: lane.level, index, entry: match >= 0 ? entry : lane.markers[index]!.entries[0] };
}
