import { describe, expect, it } from 'vitest';
import { formatByteSize } from '@/utils/byteSize';

describe('formatByteSize', () => {
  it.each([
    [0, '0 B'],
    [999, '999 B'],
    [1_000, '1 KB'],
    [1_234_567, '1.23 MB'],
    [12_345_678, '12.3 MB'],
    // The two real exports: Manchester City vs PSG and Arsenal vs Man City.
    [893_000_000, '893 MB'],
    [2_670_000_000, '2.67 GB'],
  ])('shows %i bytes as %s, in decimal units as browsers and Finder do', (bytes, want) => {
    expect(formatByteSize(bytes)).toBe(want);
  });

  it('moves up a unit when rounding reaches 1000 rather than showing "1000 MB"', () => {
    expect(formatByteSize(999_600_000)).toBe('1 GB');
    expect(formatByteSize(999_960)).toBe('1 MB');
  });
});
