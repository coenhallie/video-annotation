import { describe, it, expect, vi } from 'vitest';
import { endDrawingForLabel, LABEL_LEAD_S, playFromLabel } from '@/utils/labelSeek';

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

describe('endDrawingForLabel', () => {
  // The quick pick's own exit discards the strokes in progress BEFORE drawing
  // goes off (EditorView's handleQuickPickDrawMode). Turning drawing off first
  // makes the canvas complete the session, so the strokes land in the sidebar
  // form and the quick pick stays open in draw mode.
  it('closes the quick pick rather than turning drawing off under it', () => {
    const closeQuickPick = vi.fn();
    const disableDrawingMode = vi.fn();
    endDrawingForLabel({ quickPickOpen: true, closeQuickPick, disableDrawingMode });
    expect(closeQuickPick).toHaveBeenCalledTimes(1);
    expect(disableDrawingMode).not.toHaveBeenCalled();
  });

  it('turns drawing off when the quick pick is not open', () => {
    const closeQuickPick = vi.fn();
    const disableDrawingMode = vi.fn();
    endDrawingForLabel({ quickPickOpen: false, closeQuickPick, disableDrawingMode });
    expect(disableDrawingMode).toHaveBeenCalledTimes(1);
    expect(closeQuickPick).not.toHaveBeenCalled();
  });
});
