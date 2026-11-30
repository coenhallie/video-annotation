import { describe, it, expect, vi } from 'vitest';
import { LABEL_LEAD_S, playFromLabel } from '@/utils/labelSeek';

function fakeReplay() {
  const calls: string[] = [];
  let resolveSeek: () => void = () => undefined;
  const replay = {
    seek: vi.fn((t: number) => {
      calls.push(`seek ${t}`);
      return new Promise<void>((resolve) => {
        resolveSeek = resolve;
      });
    }),
    play: vi.fn(() => {
      calls.push('play');
    }),
  };
  return { replay, calls, finishSeek: () => resolveSeek() };
}

describe('playFromLabel', () => {
  it('leads by 5 seconds', () => {
    expect(LABEL_LEAD_S).toBe(5);
  });

  it('ends drawing, seeks 5 s before the label, and plays once the seek has landed', async () => {
    const { replay, calls, finishSeek } = fakeReplay();
    const endDrawing = vi.fn(() => calls.push('end drawing'));

    const done = playFromLabel(replay, 42, endDrawing);
    await Promise.resolve();
    expect(calls).toEqual(['end drawing', 'seek 37']);
    expect(replay.play).not.toHaveBeenCalled();

    finishSeek();
    await done;
    expect(calls).toEqual(['end drawing', 'seek 37', 'play']);
  });

  it('seeks to the start for a label in the first 5 seconds', async () => {
    const { replay, finishSeek } = fakeReplay();
    const done = playFromLabel(replay, 3, () => undefined);
    finishSeek();
    await done;
    expect(replay.seek).toHaveBeenCalledWith(0);
  });
});
