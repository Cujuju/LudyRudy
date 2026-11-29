import { describe, expect, it } from 'vitest';
import { rowScrollTop, virtualRanges } from './virtualRange';

describe('virtualRanges', () => {
  const rowHeight = 50;
  const viewportHeight = 200;
  const count = 100;

  it('includes partial rows and overscan on both sides', () => {
    expect(virtualRanges(count, 525, viewportHeight, rowHeight)).toEqual([{ start: 6, end: 19 }]);
  });

  it('clamps negative offsets, past-the-end offsets and short listings', () => {
    expect(virtualRanges(count, -10, viewportHeight, rowHeight)).toEqual([{ start: 0, end: 8 }]);
    expect(virtualRanges(count, 6000, viewportHeight, rowHeight)).toEqual([{ start: 92, end: 100 }]);
    expect(virtualRanges(2, 100, viewportHeight, rowHeight)).toEqual([{ start: 0, end: 2 }]);
    expect(virtualRanges(0, 100, viewportHeight, rowHeight)).toEqual([]);
  });

  it('keeps a focused row mounted without expanding the visible window', () => {
    const window = { start: 6, end: 19 };
    expect(virtualRanges(count, 525, viewportHeight, rowHeight, 3)).toEqual([{ start: 3, end: 4 }, window]);
    expect(virtualRanges(count, 525, viewportHeight, rowHeight, 30)).toEqual([window, { start: 30, end: 31 }]);
    expect(virtualRanges(count, 525, viewportHeight, rowHeight, 10)).toEqual([window]);
    expect(virtualRanges(count, 525, viewportHeight, rowHeight, count)).toEqual([window]);
  });
});

describe('rowScrollTop', () => {
  const rowHeight = 53;
  const viewportHeight = 3 * rowHeight;

  it('reveals the adjacent logical row with the shortest scroll in either direction', () => {
    const top = 100 * rowHeight;
    expect(rowScrollTop(1, top, viewportHeight, rowHeight)).toBe(rowHeight);
    expect(rowScrollTop(199, top, viewportHeight, rowHeight)).toBe(197 * rowHeight);
    expect(rowScrollTop(101, top, viewportHeight, rowHeight)).toBe(top);
  });
});
