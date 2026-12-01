<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import {
  createMatchTracker,
  type MatchTrackerInstance,
  type MatchTrackerOptions,
  type MomentAvailability,
  type ReplayMoment,
  type TeamId,
} from '@coenhallie/match-tracker';
import type { PipelineReplay } from '@/composables/usePipelineReplay';
import { replayDrawingFrame } from '@/utils/timelineBinding';

/**
 * The 2D replay: the match tracker widget (@coenhallie/match-tracker) in
 * replay mode, fed the replay's clock and records, so this app and the
 * match share site draw the same, versioned picture.
 *
 * Since 0.33.0 the widget's replay mode follows its live mode's rules, and
 * match share's live page is the reference: the same match looks and behaves
 * the same here as it did there, and only the data may differ. So the records
 * are the widget's own (its `parseRecord`, on the whole stored line: see
 * frameWindow.ts), and the options are the ones match share passes (below).
 *
 * The widget owns the pitch and everything on it: the moments, the
 * attacking/defending row above it, the view (which only its animations zoom:
 * there is no zoom or pan by hand since 0.12.0), sizing and the pixel ratio,
 * and its fonts and icons. It has no layers menu since 0.32.0, so every layer
 * shows, as on match share. This component keeps what the widget leaves to its
 * host: loading, the empty and error states, the transport and the frame
 * badge, the drawing layer over the pitch, and the context menu.
 *
 * The transport, the frame badge and the drawing layer all go in the
 * tracker's overlay, which lies exactly over the pitch. Top to bottom:
 *
 *   the drawing layer, in drawing mode (DrawingCanvas: z-index 100)
 *   the drawing layer, otherwise (z-index 40, and no pointer events)
 *   the widget's phase row and, in developer mode, its badge
 *   this HUD (the transport, the frame badge)
 *   the pitch
 *
 * In the overlay, the drawing layer and this HUD share the widget's stacking
 * context, so while drawing the layer covers the transport and takes its
 * presses.
 */

const props = defineProps<{
  replay: PipelineReplay;
  /**
   * The teams the match title names, first-named first (pipelineTeamNames),
   * or null when it names none. Team 0 is taken to be the first-named.
   */
  teamNames?: [string, string] | null;
  /**
   * Whether the drawing layer is in drawing mode. The transport is inert
   * while it is: the layer already covers it, and a play or a step mid-stroke
   * would change the frame under the stroke.
   */
  drawing?: boolean;
  /**
   * The tracker's developer mode, as match share's `?mode=developer` is (its
   * debug and aiLabels options): a badge over the pitch while the pipeline has
   * lost track of players, while the frame on screen is invalid and while a
   * replay of an earlier moment plays, and the AI's labels in the bottom-left
   * text beside the human ones. On while the replay's Demo controls are.
   */
  debug?: boolean;
}>();

const emit = defineEmits<{ (e: 'context-menu', ev: MouseEvent): void }>();

/** The language of the page, which the tracker's own text follows. */
const LOCALE = 'en';

/**
 * The language of the words the moments write on the pitch ("GOAL", "FOUL"
 * and the rest), as match share works it out: English for viewers until the
 * translation is approved, the page's language in developer mode.
 */
const momentLocale = (language: string, developer: boolean) => (developer ? language : 'en');

/**
 * What follows developer mode, as match share passes it: the badge, the AI's
 * labels, and the moments' language. Match share reads its developer mode
 * once; Demo is turned on and off while the replay is up, so these are set
 * again when it changes.
 */
function developerOptions(developer: boolean) {
  return {
    momentLocale: momentLocale(LOCALE, developer),
    debug: developer,
    aiLabels: developer,
  } satisfies Partial<MatchTrackerOptions>;
}

const NOTHING_AVAILABLE: MomentAvailability = {
  goal: false,
  defensiveRecovery: false,
  buildUpPlay: false,
  inPossession: false,
  attackingThreat: false,
  pushingToScore: false,
  corner: false,
  freeKick: false,
  throwIn: false,
  varCheck: false,
  goalDisallowed: false,
  goalKick: false,
  halfTime: false,
  secondHalf: false,
  fullTime: false,
  foul: false,
  shotOnGoal: false,
  headerOnGoal: false,
  yellowCard: false,
  redCard: false,
  substitution: false,
  penalty: false,
  penaltyScored: false,
  penaltyMissed: false,
};

/**
 * The teams as the tracker takes them. Without a match in the title, the
 * tracker names them after the colours they are drawn in.
 */
function teamsFor(
  names: [string, string] | null | undefined
): NonNullable<MatchTrackerOptions['teams']> {
  return {
    home: names ? { name: names[0] } : {},
    away: names ? { name: names[1] } : {},
  };
}

// ── The tracker ─────────────────────────────────────────────────────────────

const hostRef = ref<HTMLElement | null>(null);
const tracker = shallowRef<MatchTrackerInstance | null>(null);
/** Which moments can be played by hand on the frame on screen. */
const momentAvailability = shallowRef<MomentAvailability>(NOTHING_AVAILABLE);

// The host is only in the stage while the replay is ready, so the tracker is
// made when it appears and destroyed when it goes: on unmount, on an error,
// and on a reload.
watch(
  hostRef,
  (host, _old, onCleanup) => {
    if (!host) return;
    // Match share's options (its PitchView.vue), but for the mode. No
    // formatAction: the tracker writes the bottom-left action text in words
    // by itself, as match share's own function did.
    const made = createMatchTracker(host, {
      mode: 'replay',
      locale: LOCALE,
      teams: teamsFor(props.teamNames),
      ...developerOptions(props.debug ?? false),
    });
    made.on('availability', (next) => {
      momentAvailability.value = next;
    });
    momentAvailability.value = made.availability();
    tracker.value = made;
    onCleanup(() => {
      tracker.value = null;
      momentAvailability.value = NOTHING_AVAILABLE;
      // Takes the overlay out of the host, with the drawing layer in it.
      made.destroy();
    });
  },
  { flush: 'post' }
);

watch(
  () => props.debug,
  (debug) => tracker.value?.setOptions(developerOptions(debug ?? false))
);

// Compared name by name: the editor hands over a new array on every render.
watch(
  [() => props.teamNames?.[0], () => props.teamNames?.[1]],
  () => tracker.value?.setOptions({ teams: teamsFor(props.teamNames) })
);

// The replay at its clock, on every tick, pause and seek, and to a tracker as
// soon as it is made. Not 'sync': the replay's clock runs in an animation
// frame, and presenting in the microtask after it, rather than inside it,
// lets the tracker draw this tick in the same display frame as the overlay.
watch(
  [
    tracker,
    () => props.replay.currentTime.value,
    () => props.replay.isPlaying.value,
    () => props.replay.record.value,
    () => props.replay.lookback.value,
  ],
  ([target, time, playing, record, lookback]) => {
    target?.present({ time, playing, record, lookback });
  },
  { flush: 'post' }
);

/** Play `moment` now, for `team` where the moment names one. False when it cannot be played on this frame. */
function triggerMoment(moment: ReplayMoment, team: TeamId = 0): boolean {
  return tracker.value?.trigger(moment, team) ?? false;
}

defineExpose({ triggerMoment, momentAvailability });

// ── The overlay and the HUD ─────────────────────────────────────────────────

/**
 * Not replay.currentFrame: that is the pipeline's own frame_count, which does
 * not start at zero, while drawings are stamped with the zero-based frame for
 * the replay's time. See replayDrawingFrame.
 */
const overlayFrame = computed(() =>
  replayDrawingFrame({
    currentTime: props.replay.currentTime.value,
    fps: props.replay.fps.value,
  })
);

// ── Transport ───────────────────────────────────────────────────────────────
//
// The replay has no video element, so it has no native controls either. These
// mirror the ones SingleVideoPlayer overlays on the video (VideoControls.vue):
// same gestures, same reveal rule, drawn in the pitch HUD's own vocabulary
// rather than reusing that component, whose props and reveal CSS are all about
// a video (volume, mute, speed, `.video-wrapper:hover`).

const hovering = ref(false);

/**
 * Visible while paused, so arriving on the tab shows the controls without
 * having to discover them, and while the pointer is over the stage. Hidden
 * only during playback with the pointer elsewhere, which is exactly when the
 * pitch should be unobstructed.
 *
 * Keyboard focus reveals the bar too, but through a `:has(:focus-visible)`
 * rule rather than this flag. A focusin listener cannot tell the two apart,
 * and clicking play leaves DOM focus on the button, which would pin the bar
 * open for the rest of the session.
 */
const controlsVisible = computed(
  () => !props.replay.isPlaying.value || hovering.value
);

/**
 * `inert` on the transport while drawing, and no attribute at all otherwise.
 * Bound as an object because `:inert="false"` renders `inert="false"` where
 * the element has no `inert` property (jsdom), which an attribute check
 * reads as inert.
 */
const transportInert = computed(() => (props.drawing ? { inert: true } : {}));

function togglePlay() {
  if (props.replay.isPlaying.value) props.replay.pause();
  else props.replay.play();
}

/**
 * Step one frame.
 *
 * Snapped to the frame grid rather than added to the raw clock: seeking
 * resolves to the last record at or before the target, so a bare
 * `currentTime + 1 / fps` can land a float's width short of the next record
 * and show the same frame twice. The millisecond of slack is far inside one
 * frame at any plausible rate, so it cannot skip past the intended record.
 *
 * Stepping stops playback first. Nudging the clock under a running rAF loop
 * technically works, but the frame you stepped to is gone again immediately.
 */
function step(frames: number) {
  const { replay } = props;
  replay.pause();
  const fps = replay.fps.value;
  const grid = Math.round(replay.currentTime.value * fps) + frames;
  void replay.seek(grid / fps + 0.001);
}

onMounted(() => {
  void props.replay.load();
});

onUnmounted(() => {
  props.replay.dispose();
});
</script>

<template>
  <div
    data-testid="pipeline-stage"
    class="relative flex h-full w-full items-center justify-center overflow-hidden bg-black"
    @contextmenu.prevent="emit('context-menu', $event)"
    @pointerenter="hovering = true"
    @pointerleave="hovering = false"
  >
    <div
      v-if="replay.state.value === 'loading' || replay.state.value === 'idle'"
      data-testid="pipeline-loading"
      class="flex flex-col items-center text-center"
    >
      <div
        class="mb-3 h-6 w-6 animate-spin rounded-full border-2 border-gray-700 border-t-gray-300"
      />
      <p class="text-[12px] text-gray-400">
        Loading pipeline data
      </p>
    </div>

    <div
      v-else-if="replay.state.value === 'empty'"
      data-testid="pipeline-empty"
      class="flex flex-col items-center text-center"
    >
      <svg
        class="mb-3 h-8 w-8 text-gray-600"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"
        />
      </svg>
      <p class="text-[12px] text-gray-400">
        No pipeline data for this project
      </p>
      <p class="mt-1 text-[11px] text-gray-600">
        Annotations you add here stay separate from the video's.
      </p>
    </div>

    <div
      v-else-if="replay.state.value === 'error'"
      data-testid="pipeline-error"
      class="flex max-w-sm flex-col items-center text-center"
    >
      <p class="text-[12px] text-gray-300">
        Could not load pipeline data
      </p>
      <p class="mt-1 text-[11px] text-gray-500">
        {{ replay.error.value }}
      </p>
      <button
        type="button"
        class="mt-3 rounded border border-white/15 px-3 py-1 text-[11px] text-gray-300 hover:bg-white/5"
        @click="replay.load()"
      >
        Try again
      </button>
    </div>

    <template v-else>
      <!-- The tracker fills the stage and letterboxes the pitch in it. -->
      <div
        ref="hostRef"
        data-testid="pipeline-tracker"
        class="absolute inset-0"
      />

      <!--
        The HUD and the drawing layer go in the tracker's overlay, which lies
        exactly over the pitch and is in the page's DOM, so the app's CSS
        reaches them. Its pointer events are off unless an element turns them
        on for itself, so the pitch is pressed through it. One Teleport, so the
        HUD stays before the drawing layer.
      -->
      <Teleport
        v-if="tracker"
        :to="tracker.overlay"
      >
        <!--
          On the pitch, not in the black bands either side of it. A press in
          the overlay stops every moment, except inside an element marked
          data-match-tracker-keep: pressing Play must not stop a moment
          played by hand while paused.
        -->
        <div
          class="pointer-events-none absolute inset-0"
          data-testid="pipeline-hud"
          data-match-tracker-keep
        >
          <div
            data-testid="pipeline-frame"
            class="absolute bottom-2 left-2 flex items-center gap-1.5 rounded bg-black/60 px-2.5 py-1 font-mono text-[11px] text-white"
          >
            F{{ replay.currentFrame.value }}
            <!--
              The replay holds its clock while data is on its way, so the
              playhead stops. This says why, beside the frame it is holding.
            -->
            <span
              v-if="replay.buffering.value"
              data-testid="pipeline-buffering"
              role="status"
              aria-label="Loading pipeline data"
              title="Loading pipeline data"
              class="h-2.5 w-2.5 animate-spin rounded-full border border-white/25 border-t-white motion-reduce:animate-none"
            />
          </div>

          <!--
            Inside the HUD, so marked data-match-tracker-keep: a press on the
            transport stops no moment, and its click lands.

            Inert while drawing: pointer-events alone would not do, since the
            focus-visible rule turns them back on.
          -->
          <div
            class="absolute inset-x-0 bottom-2 flex justify-center"
            data-testid="pipeline-controls"
            v-bind="transportInert"
          >
            <div
              class="flex items-center gap-1 rounded-full bg-black/60 p-1 text-white shadow-lg ring-1 ring-white/10 backdrop-blur-sm transition duration-200 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:translate-y-0 has-[:focus-visible]:opacity-100 motion-reduce:transition-none"
              :class="
                controlsVisible
                  ? 'pointer-events-auto translate-y-0 opacity-100'
                  : 'translate-y-1 opacity-0'
              "
            >
              <button
                type="button"
                data-testid="pipeline-step-back"
                class="flex h-7 w-7 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 motion-reduce:transition-none"
                aria-label="Previous frame"
                title="Previous frame"
                @click="step(-1)"
              >
                <svg
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M15.75 19.5L8.25 12l7.5-7.5"
                  />
                </svg>
              </button>

              <button
                type="button"
                data-testid="pipeline-play-pause"
                class="flex h-8 w-8 items-center justify-center rounded-full bg-white text-black transition-colors hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-1 focus-visible:ring-offset-black motion-reduce:transition-none"
                :aria-label="replay.isPlaying.value ? 'Pause' : 'Play'"
                :title="replay.isPlaying.value ? 'Pause' : 'Play'"
                @click="togglePlay"
              >
                <svg
                  v-if="replay.isPlaying.value"
                  class="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <rect
                    x="6"
                    y="4"
                    width="4"
                    height="16"
                    rx="1"
                  />
                  <rect
                    x="14"
                    y="4"
                    width="4"
                    height="16"
                    rx="1"
                  />
                </svg>
                <svg
                  v-else
                  class="ml-0.5 h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <polygon points="5,3 19,12 5,21" />
                </svg>
              </button>

              <button
                type="button"
                data-testid="pipeline-step-forward"
                class="flex h-7 w-7 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 motion-reduce:transition-none"
                aria-label="Next frame"
                title="Next frame"
                @click="step(1)"
              >
                <svg
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M8.25 4.5l7.5 7.5-7.5 7.5"
                  />
                </svg>
              </button>
            </div>
          </div>
        </div>

        <!--
          The drawing layer, after the HUD. Its pointer events are off unless
          it turns them on for itself while drawing, and a press on it stops
          every moment.
        -->
        <slot
          name="overlay"
          :current-frame="overlayFrame"
        />
      </Teleport>
    </template>
  </div>
</template>
