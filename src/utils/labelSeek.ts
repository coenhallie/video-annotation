import type { PipelineReplay } from '@/composables/usePipelineReplay';

/**
 * Seconds of play before a label. The match tracker plays a labelled moment
 * only when playback runs into its label, never on a seek, so the jump lands
 * early and plays into it, and the animation can be seen coming in. A goal
 * comes later still: since tracker 0.33.0 it waits for its scorer's label, up
 * to 6 s of play after its own, as on the live stream.
 */
export const LABEL_LEAD_S = 5;

/**
 * Jump the replay to just before a label and play.
 *
 * Drawing mode ends first: playing moves the frame, and a stroke in progress
 * would be left on a frame it was not drawn on (the transport is inert while
 * drawing for the same reason). Play waits for the seek to land, so playback
 * starts from the new position rather than running on from the old one.
 */
export async function playFromLabel(
  replay: Pick<PipelineReplay, 'seek' | 'play'>,
  labelTime: number,
  endDrawing: () => void
): Promise<void> {
  endDrawing();
  await replay.seek(Math.max(0, labelTime - LABEL_LEAD_S));
  replay.play();
}

/**
 * End drawing before a jump to a label, the way the editor itself ends it.
 *
 * Drawing from the quick pick is left by closing the quick pick: as it closes
 * it reports leaving draw mode, and the editor (handleQuickPickDrawMode)
 * discards the strokes in progress before turning drawing off, then restores
 * the brush, as Esc does. Turning drawing off here instead would make the
 * canvas complete the session, so the strokes would land in the sidebar form
 * and the quick pick would stay open in draw mode over the playing replay.
 *
 * Any other drawing is the sidebar form's, which turning drawing off ends as
 * its own toggle does.
 */
export function endDrawingForLabel(o: {
  quickPickOpen: boolean;
  closeQuickPick: () => void;
  disableDrawingMode: () => void;
}): void {
  if (o.quickPickOpen) o.closeQuickPick();
  else o.disableDrawingMode();
}
