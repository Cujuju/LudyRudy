export const OVERSCAN_ROWS = 4;

type RowRange = { start: number; end: number };

export function virtualRanges(count: number, scrollTop: number, viewportHeight: number, rowHeight: number, pinnedIndex = -1): RowRange[] {
  if (!count) return [];
  const height = Math.max(0, viewportHeight);
  const top = Math.max(0, Math.min(scrollTop, count * rowHeight - height));
  const start = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN_ROWS);
  const end = Math.min(count, Math.ceil((top + height) / rowHeight) + OVERSCAN_ROWS);
  const window = { start, end };
  if (pinnedIndex >= 0 && pinnedIndex < start) return [{ start: pinnedIndex, end: pinnedIndex + 1 }, window];
  if (pinnedIndex >= end && pinnedIndex < count) return [window, { start: pinnedIndex, end: pinnedIndex + 1 }];
  return [window];
}

export function rowScrollTop(index: number, scrollTop: number, viewportHeight: number, rowHeight: number): number {
  const rowTop = index * rowHeight;
  const rowBottom = rowTop + rowHeight;
  return Math.min(rowTop, Math.max(scrollTop, rowBottom - viewportHeight));
}
