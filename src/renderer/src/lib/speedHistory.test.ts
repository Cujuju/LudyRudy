import { expect, it } from 'vitest';
import { HISTORY_MS, recordSpeed, visibleSamples } from './speedHistory';

it('keeps the latest observation per second within the last minute', () => {
  const first = recordSpeed([], 100, 5);
  const second = recordSpeed(first, 250, 10);
  expect(second).toEqual([{ time: 0, speed: 10 }]);
  expect(recordSpeed(second, HISTORY_MS, 0)).toHaveLength(2);
  expect(recordSpeed(second, HISTORY_MS + 1000, 0)).toEqual([{ time: HISTORY_MS + 1000, speed: 0 }]);
});

it('expires samples against wall time without another snapshot', () => {
  const history = recordSpeed(recordSpeed([], 0, 42), 2000, 0);
  expect(visibleSamples(history, HISTORY_MS + 1000)).toEqual([{ time: 2000, speed: 0 }]);
  expect(visibleSamples(history, HISTORY_MS + 3000)).toEqual([]);
});
