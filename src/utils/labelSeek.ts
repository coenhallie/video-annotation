import type { PipelineReplay } from '@/composables/usePipelineReplay';

/**
 * Seconds of play before a label. The match tracker plays a labelled moment
 * only when playback runs into its label, never on a seek, so the jump lands
 * early and plays into it, and the animation can be seen coming in.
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
