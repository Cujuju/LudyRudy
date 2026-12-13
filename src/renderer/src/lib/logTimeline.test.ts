import { expect, it } from 'vitest';
import { logTimeline, markerForEntry } from './logTimeline';

const event = { ts: '2026-01-01T00:00:00Z', message: 'Mounted', source: 'app', level: 'info' } as const;

it('keeps simultaneous entries together by level, including the newest event', () => {
  const { lanes, ticks } = logTimeline([event, { ...event, level: 'error' }, event]);
  expect(lanes[0]!.markers).toEqual([{ position: 1, entries: [event, event] }]);
  expect(lanes[2]!.count).toBe(1);
  expect(ticks[0]).toBeLessThan(ticks[2]!);
});

it('scales by timestamp and keeps undated entries out of the time axis', () => {
  const { lanes } = logTimeline([event, { ...event, ts: '2026-01-01T00:00:20Z' }, { ...event, ts: '' }]);
  expect(lanes[0]!.markers.map((marker) => marker.position)).toEqual([0, 1]);
  expect(logTimeline([]).ticks).toEqual([]);
});

it('tracks the focused event when a later log merges two adjacent markers', () => {
  const focused = { ...event, ts: '2026-01-01T00:00:00.170Z' };
  const latest = { ...event, ts: '2026-01-01T00:00:09Z' };
  const before = logTimeline([focused, event]);
  expect(markerForEntry(before.lanes, focused)?.index).toBe(1);
  const after = logTimeline([latest, focused, event]);
  expect(markerForEntry(after.lanes, focused)).toEqual({ level: 'info', index: 0, entry: focused });
  expect(markerForEntry(after.lanes, event)?.entry).toBe(event);
  expect(markerForEntry(logTimeline([latest]).lanes, focused)?.entry).toBe(latest);
  expect(markerForEntry(logTimeline([]).lanes, focused)).toBeUndefined();
});
