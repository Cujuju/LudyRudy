import { describe, expect, it } from 'vitest';
import { createVirtualScroll, MAX_VIRTUAL_HEIGHT_PX, OVERSCAN_ROWS } from './virtualRange';

describe('uncompressed virtual scroll', () => {
  const rowHeight = 50;
  const viewportHeight = 200;
  const count = 100;
  const scroll = createVirtualScroll(count, viewportHeight, rowHeight);

  it('maps pixel-for-pixel and includes partial rows and overscan on both sides', () => {
    expect(scroll.toLogical(525.25)).toBe(525.25);
    expect(scroll.toPhysical(525.25)).toBe(525.25);
    expect(scroll.layout(525)).toEqual({ ranges: [{ start: 6, end: 19, before: 300 }], after: 4050 });
    const atCap = createVirtualScroll(MAX_VIRTUAL_HEIGHT_PX / rowHeight, viewportHeight, rowHeight);
    expect(atCap.toLogical(MAX_VIRTUAL_HEIGHT_PX / 2)).toBe(MAX_VIRTUAL_HEIGHT_PX / 2);
  });

  it('clamps negative offsets, past-the-end offsets and short listings', () => {
    expect(scroll.layout(-10)).toEqual({ ranges: [{ start: 0, end: 8, before: 0 }], after: 4600 });
    expect(scroll.layout(6000)).toEqual({ ranges: [{ start: 92, end: 100, before: 4600 }], after: 0 });
    expect(createVirtualScroll(2, viewportHeight, rowHeight).layout(100)).toEqual({
      ranges: [{ start: 0, end: 2, before: 0 }], after: 0,
    });
    expect(createVirtualScroll(0, viewportHeight, rowHeight).layout(100)).toEqual({ ranges: [], after: 0 });
  });

  it('keeps a focused row mounted without expanding the visible window', () => {
    const window = { start: 6, end: 19, before: 300 };
    expect(scroll.layout(525, 3)).toEqual({
      ranges: [{ start: 3, end: 4, before: 150 }, { ...window, before: 100 }], after: 4050,
    });
    expect(scroll.layout(525, 30)).toEqual({
      ranges: [window, { start: 30, end: 31, before: 550 }], after: 3450,
    });
    expect(scroll.layout(525, 10).ranges).toEqual([window]);
    expect(scroll.layout(525, count).ranges).toEqual([window]);
  });

  it('reveals rows with the shortest scroll in either direction', () => {
    const top = 50 * rowHeight;
    expect(scroll.rowScrollTop(1, top)).toBe(rowHeight);
    expect(scroll.rowScrollTop(99, top)).toBe(96 * rowHeight);
    expect(scroll.rowScrollTop(51, top)).toBe(top);
  });

  it('lists only fully visible rows, falling back to the top partial row', () => {
    expect(scroll.visibleRows(525)).toEqual({ first: 11, last: 13 });
    expect(scroll.visibleRows(500)).toEqual({ first: 10, last: 13 });
    expect(scroll.visibleRows(1e9)).toEqual({ first: 96, last: 99 });
    expect(createVirtualScroll(count, 30, rowHeight).visibleRows(525)).toEqual({ first: 10, last: 10 });
    expect(createVirtualScroll(0, viewportHeight, rowHeight).visibleRows(0)).toEqual({ first: 0, last: -1 });
  });
});

describe('compressed virtual scroll', () => {
  const count = 650_000;
  const rowHeight = 53;
  const viewportHeight = 4 * rowHeight;
  const physicalMax = MAX_VIRTUAL_HEIGHT_PX - viewportHeight;
  const logicalMax = count * rowHeight - viewportHeight;
  const middle = physicalMax / 2;
  const edge = (OVERSCAN_ROWS + 2) * rowHeight;
  const scroll = createVirtualScroll(count, viewportHeight, rowHeight);

  it('reaches the first, middle and final rows', () => {
    expect(scroll.layout(0).ranges[0]?.start).toBe(0);
    expect(scroll.toLogical(middle)).toBe(logicalMax / 2);
    expect(scroll.layout(middle).ranges[0]).toMatchObject({
      start: count / 2 - OVERSCAN_ROWS - 2, end: count / 2 + OVERSCAN_ROWS + 2,
    });
    expect(scroll.toLogical(physicalMax)).toBe(logicalMax);
    expect(scroll.layout(physicalMax)).toEqual({
      ranges: [{ start: count - OVERSCAN_ROWS - 4, end: count, before: MAX_VIRTUAL_HEIGHT_PX - (OVERSCAN_ROWS + 4) * rowHeight }],
      after: 0,
    });
  });

  it('round-trips scroll positions monotonically across both edges and the interior', () => {
    let previous = -1;
    for (const top of [0, edge - 0.5, edge, edge + 0.5, middle + 0.25, physicalMax - edge - 0.5,
      physicalMax - edge, physicalMax - edge + 0.5, physicalMax]) {
      const logical = scroll.toLogical(top);
      expect(logical).toBeGreaterThan(previous);
      expect(scroll.toPhysical(logical)).toBeCloseTo(top, 7);
      previous = logical;
    }
    const saved = scroll.toLogical(middle + 13);
    const resized = createVirtualScroll(count, viewportHeight * 2, rowHeight);
    expect(resized.toLogical(resized.toPhysical(saved))).toBeCloseTo(saved, 7);
    expect(scroll.toLogical(-1)).toBe(0);
    expect(scroll.toPhysical(logicalMax + 1)).toBe(physicalMax);
  });

  it('reveals rows in physical coordinates without rounding them outside the viewport', () => {
    expect(scroll.rowScrollTop(0, middle)).toBe(0);
    expect(scroll.rowScrollTop(count - 1, middle)).toBe(physicalMax);
    expect(scroll.rowScrollTop(count / 2, middle)).toBe(middle);
    const above = Math.floor(count / 3);
    const below = count - above;
    const top = scroll.toLogical(scroll.rowScrollTop(above, middle));
    const bottom = scroll.toLogical(scroll.rowScrollTop(below, middle)) + viewportHeight;
    expect(top).toBeLessThanOrEqual(above * rowHeight);
    expect(top + viewportHeight).toBeGreaterThanOrEqual((above + 1) * rowHeight);
    expect(bottom).toBeGreaterThanOrEqual((below + 1) * rowHeight);
    expect(bottom - viewportHeight).toBeLessThanOrEqual(below * rowHeight);
  });

  it('lists fully visible rows from the logical position across the interior', () => {
    for (const top of [0, edge + 1, middle + 17, physicalMax - edge + 1, physicalMax]) {
      const logicalTop = scroll.toLogical(top);
      const { first, last } = scroll.visibleRows(top);
      expect(first * rowHeight).toBeGreaterThanOrEqual(logicalTop);
      expect((last + 1) * rowHeight).toBeLessThanOrEqual(logicalTop + viewportHeight);
      expect((first - 1) * rowHeight).toBeLessThan(logicalTop);
      expect((last + 2) * rowHeight).toBeGreaterThan(logicalTop + viewportHeight);
    }
  });

  it('keeps the visible window aligned and the body height fixed with a pin on either side', () => {
    for (const top of [0, edge - 1, edge + 1, middle + 17, physicalMax - edge - 1, physicalMax - edge + 1, physicalMax]) {
      const window = scroll.layout(top).ranges[0]!;
      for (const pin of [-1, 0, window.start - 1, window.end, count - 1]) {
        const { ranges, after } = scroll.layout(top, pin);
        let physicalOffset = 0;
        for (const range of ranges) {
          expect(range.before).toBeGreaterThanOrEqual(0);
          physicalOffset += range.before;
          if (range.start === window.start) {
            const windowTop = top + window.start * rowHeight - scroll.toLogical(top);
            expect(Math.abs(physicalOffset - windowTop)).toBeLessThanOrEqual(0.5);
          }
          physicalOffset += (range.end - range.start) * rowHeight;
        }
        expect(after).toBeGreaterThanOrEqual(0);
        expect(physicalOffset + after).toBe(MAX_VIRTUAL_HEIGHT_PX);
        if (pin >= 0 && pin < count) expect(ranges.some(({ start, end }) => start <= pin && pin < end)).toBe(true);
      }
    }
  });
});
