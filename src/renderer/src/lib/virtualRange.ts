export const OVERSCAN_ROWS = 4;
// Leave headroom below Chromium's layout height limit for the header and surrounding UI.
export const MAX_VIRTUAL_HEIGHT_PX = 8_000_000;

type RowRange = { start: number; end: number; before: number };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

export function createVirtualScroll(count: number, viewportHeight: number, rowHeight: number) {
  const viewport = Math.max(0, viewportHeight);
  const logicalHeight = count * rowHeight;
  const physicalHeight = Math.min(logicalHeight, MAX_VIRTUAL_HEIGHT_PX);
  const logicalMax = Math.max(0, logicalHeight - viewport);
  const physicalMax = Math.max(0, physicalHeight - viewport);
  const compressed = physicalHeight < logicalHeight;
  // Keep enough unscaled space at either end for overscan, a partial row, and a pinned row.
  const edge = (OVERSCAN_ROWS + 2) * rowHeight;
  const unscaledEdge = physicalMax > 2 * edge ? edge : 0;

  function project(top: number, from: number, to: number): number {
    const offset = clamp(top, 0, from);
    if (!compressed || offset <= unscaledEdge) return offset;
    if (offset >= from - unscaledEdge) return to - (from - offset);
    return unscaledEdge + (offset - unscaledEdge) * (to - 2 * unscaledEdge) / (from - 2 * unscaledEdge);
  }

  const toLogical = (top: number) => project(top, physicalMax, logicalMax);
  const toPhysical = (top: number) => project(top, logicalMax, physicalMax);

  function splitGap(height: number, rowsBefore: number, rowsAfter: number): number {
    if (!compressed) return rowsBefore * rowHeight;
    return rowsBefore === 0 ? 0 : Math.round(height * rowsBefore / (rowsBefore + rowsAfter));
  }

  function layout(top: number, pinnedIndex = -1): { ranges: RowRange[]; after: number } {
    if (!count) return { ranges: [], after: 0 };
    const physicalTop = clamp(top, 0, physicalMax);
    const logicalTop = toLogical(physicalTop);
    const start = Math.max(0, Math.floor(logicalTop / rowHeight) - OVERSCAN_ROWS);
    const end = Math.min(count, Math.ceil((logicalTop + viewport) / rowHeight) + OVERSCAN_ROWS);
    const pinBefore = pinnedIndex >= 0 && pinnedIndex < start;
    const pinAfter = pinnedIndex >= end && pinnedIndex < count;
    const gapHeight = physicalHeight - (end - start) * rowHeight;
    const logicalBefore = start * rowHeight;
    const logicalAfter = (count - end) * rowHeight;
    // Align the full-height window with the viewport. Round spacers as a group to keep the scroll extent stable.
    const before = compressed ? clamp(Math.round(physicalTop + logicalBefore - logicalTop),
      Math.max(pinBefore ? rowHeight : 0, gapHeight - logicalAfter),
      Math.min(logicalBefore, gapHeight - (pinAfter ? rowHeight : 0))) : logicalBefore;
    const after = gapHeight - before;

    if (pinBefore) {
      const first = splitGap(before - rowHeight, pinnedIndex, start - pinnedIndex - 1);
      return { ranges: [{ start: pinnedIndex, end: pinnedIndex + 1, before: first },
        { start, end, before: before - rowHeight - first }], after };
    }
    if (pinAfter) {
      const between = splitGap(after - rowHeight, pinnedIndex - end, count - pinnedIndex - 1);
      return { ranges: [{ start, end, before }, { start: pinnedIndex, end: pinnedIndex + 1, before: between }],
        after: after - rowHeight - between };
    }
    return { ranges: [{ start, end, before }], after };
  }

  function rowScrollTop(index: number, top: number): number {
    const logicalTop = toLogical(top);
    const rowTop = index * rowHeight;
    const reveal = Math.min(rowTop, Math.max(logicalTop, rowTop + rowHeight - viewport));
    if (reveal === logicalTop) return clamp(top, 0, physicalMax);
    const next = toPhysical(reveal);
    if (!compressed) return next;
    return reveal < logicalTop ? Math.floor(next) : Math.min(physicalMax, Math.ceil(next));
  }

  /** Rows fully inside the viewport, or the top partial row when none fit. `last` is inclusive; empty when count is 0. */
  function visibleRows(top: number): { first: number; last: number } {
    if (!count) return { first: 0, last: -1 };
    const logicalTop = toLogical(clamp(top, 0, physicalMax));
    const first = Math.min(count - 1, Math.ceil(logicalTop / rowHeight));
    const last = Math.min(count - 1, Math.floor((logicalTop + viewport) / rowHeight) - 1);
    return last < first ? { first: Math.floor(logicalTop / rowHeight), last: Math.floor(logicalTop / rowHeight) } : { first, last };
  }

  return { toLogical, toPhysical, layout, rowScrollTop, visibleRows };
}
