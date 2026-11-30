const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * A byte count as people read it: three significant figures, decimal units
 * (1 GB = 1000 MB), which is what the browser's download list and Finder
 * show, so the size quoted before a download matches the one after it.
 */
export function formatByteSize(bytes: number): string {
  let unit = 0;
  let value = bytes;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  let shown = Number(value.toPrecision(3));
  // 999.6 MB rounds to 1000: say 1 GB instead.
  if (shown >= 1000 && unit < UNITS.length - 1) {
    shown = 1;
    unit += 1;
  }
  return `${shown} ${UNITS[unit]}`;
}
