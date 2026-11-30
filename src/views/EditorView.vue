<script setup lang="ts">
import {
  ref,
  onMounted,
  watch,
  computed,
  onErrorCaptured,
  onBeforeUnmount,
  nextTick,
  type ComponentPublicInstance,
} from 'vue';
import DualTimeline from '@/components/DualTimeline.vue';
import LiveVideoTimeline from '@/components/LiveVideoTimeline.vue';
import AnnotationPanel from '@/components/AnnotationPanel.vue';
import SidebarTabs from '@/components/SidebarTabs.vue';
import LabelsPanel from '@/components/LabelsPanel.vue';
import ActivityTimeline from '@/components/ActivityTimeline.vue';
import type { SidebarTab } from '@/types/component-interfaces';
import type { ActivityTarget } from '@/services/activityService';
import EditorHeader from '@/components/EditorHeader.vue';

import UnifiedVideoPlayer from '@/components/UnifiedVideoPlayer.vue';
import DashboardModals from '@/components/DashboardModals.vue';
import AnnotationQuickPick from '@/components/AnnotationQuickPick.vue';
import EditorSurfaceTabs from '@/components/EditorSurfaceTabs.vue';
import PipelineOutputSurface from '@/components/PipelineOutputSurface.vue';
import ReplayMomentTriggers from '@/components/ReplayMomentTriggers.vue';
import PipelineDataExport from '@/components/PipelineDataExport.vue';
import { DEFAULT_PERSON_COLORS } from '@coenhallie/match-tracker';
import DrawingCanvas from '@/components/DrawingCanvas.vue';
import { usePipelineReplay } from '@/composables/usePipelineReplay';
import { usePipelineLabels, type ListedLabel } from '@/composables/usePipelineLabels';
import { fetchLabelScan, requestLabelScan } from '@/services/pipelineLabelService';
import { activePanelFor, sidebarTabsFor } from '@/utils/sidebarTabs';
import { endDrawingForLabel, playFromLabel } from '@/utils/labelSeek';
import { httpRangeFetcher } from '@/lib/pipelineData/rangeFetcher';
import { AwsStorageService } from '@/services/awsStorageService';
import { downloadPipelineData } from '@/services/pipelineDataExport';
import { useLabelCatalog } from '@/composables/useLabelCatalog';
import { buildAnnotationPayload, stampSnapshotFrame } from '@/utils/annotationPayload';
import type { DrawingCanvasExpose } from '@/types/component-interfaces';
import { resolveAnnotationDeepLink } from '@/utils/annotationDeepLink';
import { canCreateAnnotations } from '@/utils/annotationPermissions';
import { isPipelineSurfaceVisible } from '@/utils/pipelineSurface';
import { pipelineTeamNames, takePendingPipelineMatch } from '@/utils/pipelineTitle';
import { timelineAnnotations } from '@/utils/timelineAnnotations';
import { planHistorySelection } from '@/utils/historySelection';
import {
  timelineNumbersFor,
  annotationStampFor,
  videoTimelineNumbersFor,
  comparisonPlayheadStamp,
  type TimelineNumbers,
} from '@/utils/timelineBinding';
import { ShareService } from '@/services/shareService';
import { VideoService } from '@/services/videoService';
import type { RefreshVideoUrl } from '@/services/fragmentedMp4Source';
import { ComparisonVideoService } from '@/services/comparisonVideoService';
import { useAuth } from '@/composables/useAuth';
import { useVideoAnnotations } from '@/composables/useVideoAnnotations';
import { useRealtimeAnnotations } from '@/composables/useRealtimeAnnotations';
import { annotationRealtimeScope } from '@/utils/annotationRealtimeScope';
import { useVideoSession } from '@/composables/useVideoSession';
import { useDrawingCanvas } from '@/composables/useDrawingCanvas';
import { useDrawingCoordinator } from '@/composables/useDrawingCoordinator';
import { useComparisonVideoWorkflow } from '@/composables/useComparisonVideoWorkflow';
import { useDualVideoPlayer } from '@/composables/useDualVideoPlayer';
import { useSessionCleanup } from '@/composables/useSessionCleanup';
import { useNotifications } from '@/composables/useNotifications';
import { createLatestQueue } from '@/utils/latestQueue';
import { surfaceTransport, replayStepTarget } from '@/utils/surfaceTransport';
import { useDashboardKeyboard } from '@/composables/useDashboardKeyboard';
import { useSharedContent } from '@/composables/useSharedContent';
import { useVideoEventHandlers } from '@/composables/useVideoEventHandlers';
import { useWatchProgress } from '@/composables/useWatchProgress';
import { useRecordProjectOpen } from '@/composables/useRecordProjectOpen';
import { supabase } from '@/composables/useSupabase';
import type {
  Video,
  Annotation,
  ComparisonVideo,
  AnnotationSurface,
} from '@/types/database';
import type {
  ProjectSelection,
  ComparisonCreatedEvent,
  AnnotationFormData,
} from '@/types/component-interfaces';
import type { Label } from '@/types/labels';
import { useVideoStore } from '@/stores/video';
import { useLayoutStore } from '@/stores/layout';
import { storeToRefs } from 'pinia';
import { useRoute, useRouter } from 'vue-router';
import { resolveRouteProject } from '@/utils/routeProject';

const route = useRoute();
const router = useRouter();

const videoStore = useVideoStore();
const layoutStore = useLayoutStore();
const {
  isComparisonModalOpen,
  isShareModalOpen,
  isSharedLinksModalOpen,
  isAnnotationFormVisible,

} = storeToRefs(layoutStore);



// Use videoStore for video state
const {
  url: videoUrl,
  id: videoId,
  duration,
  isPlaying,
  currentTime,
  currentFrame,
  totalFrames,
  fps,
  playerMode,
  currentVideoId,
  currentComparisonId,
  currentVideoType,
  currentVideoObject,
  videoLoaded,
  isAwsVideo,
} = storeToRefs(videoStore);


// Helper function to get the correct video URL
const getVideoUrl = (
  video: Partial<Video> & { url?: string; videoType?: string; filePath?: string | null }
) => {
  if (video.url && video.url.trim() !== '') {
    return video.url;
  }
  if (video.videoType === 'upload' && video.filePath) {
    const { data } = supabase.storage
      .from('videos')
      .getPublicUrl(video.filePath);
    return data.publicUrl;
  }
  return '';
};

type VideoSourceLike = Partial<Video> & { id: string };

// The component's own instance type, not a hand-written copy: the copy had
// drifted (members the player never exposed, no stepFrame), and with optional
// chaining a missing member is a silent no-op rather than a type error.
type UnifiedVideoPlayerInstance = InstanceType<typeof UnifiedVideoPlayer>;

// Error handling state
const hasError = ref(false);
const errorMessage = ref('');

onErrorCaptured((error: Error, instance: ComponentPublicInstance | null, info: string) => {
  console.error('App Error Boundary caught error:', error);
  console.error('Component instance:', instance);
  console.error('Error info:', info);
  hasError.value = true;
  errorMessage.value = error.message || 'An unexpected error occurred';
  return false;
});

// Auth
const { user, initAuth, signOut, isLoading: authLoading } = useAuth();

// Password reset flow

const isAppLoading = ref(true); // Separate loading state for the app

// Per-user "last opened" record, which drives the dashboard's recency
// ordering. One watcher covers every entry path; see the composable.
useRecordProjectOpen({
  currentVideoId,
  currentComparisonId,
  isAppLoading,
  userId: computed(() => user.value?.id ?? null),
});

// Computed property to determine overall loading state
const isLoading = computed(() => {
  return isAppLoading.value || authLoading.value;
});

// Check for password reset token in URL


// Active video context for dual mode
 // 'A' or 'B'

// Unified video state management
// Video state managed by Pinia
// Removed local videoState reactive object


// Which editor tab is on screen. Declared here rather than with the rest of the
// surface code below because the drawing coordinator needs it: the surface
// decides which canvas a stroke belongs to.
const activeSurface = ref<AnnotationSurface>('video');

// Drawing functionality
const drawingCanvas = useDrawingCanvas();
const drawingCanvasA = useDrawingCanvas();
const drawingCanvasB = useDrawingCanvas();
// The pipeline replay draws onto its own canvas, so it needs its own state:
// its strokes belong to pipeline-surface annotations and must not appear over
// the video.
const drawingCanvasPipeline = useDrawingCanvas();

// Unified drawing coordinator (eliminates single/dual branching in consumers)
const drawingCoordinator = useDrawingCoordinator({
  playerMode,
  singleCanvas: drawingCanvas,
  canvasA: drawingCanvasA,
  canvasB: drawingCanvasB,
  surface: activeSurface,
  pipelineCanvas: drawingCanvasPipeline,
});

// Dual video player state
const dualVideoPlayer = useDualVideoPlayer();

dualVideoPlayer.drawingCanvasA = drawingCanvasA;
dualVideoPlayer.drawingCanvasB = drawingCanvasB;

// Comparison video workflow
const comparisonWorkflow = useComparisonVideoWorkflow();

// Project ID for annotation isolation
const currentProjectId = computed(() => {
  if (
    playerMode.value === 'dual' &&
    comparisonWorkflow.currentComparison.value?.id
  ) {
    // In dual mode, use comparison ID as project ID
    return comparisonWorkflow.currentComparison.value.id;
  } else if (currentVideoId.value) {
    // In single mode, use video ID as project ID
    return currentVideoId.value;
  }
  return null;
});

/**
 * Whether the signed-in user may create annotations on whatever is open.
 *
 * Annotating is open to any signed-in user on any video they can see, so in
 * practice this only rules out anonymous share-link visitors - the `annotations`
 * INSERT policies all require `auth.uid()`. It still has to be checked rather
 * than assumed: without it the editor offers the quick pick to visitors whose
 * insert the database answers with a 403 (`42501 new row violates row-level
 * security policy`) after a label has already been picked.
 *
 * Kept separate from AnnotationPanel's `read-only` prop, which governs
 * commenting - a view-only share denies comments but no longer denies
 * annotations.
 */
const canAnnotate = computed(() => {
  const comparison = comparisonWorkflow.currentComparison.value;
  if (playerMode.value === 'dual' && comparison) {
    return canCreateAnnotations(
      {
        isComparison: true,
        // comparison_videos names its owner column `userId`, not `ownerId`.
        ownerId: (comparison as Partial<ComparisonVideo>).userId,
        isPublic: (comparison as Partial<ComparisonVideo>).isPublic,
      },
      user.value?.id
    );
  }

  return canCreateAnnotations(currentVideoObject.value, user.value?.id);
});

// ── Editor surface (Video / Pipeline output tabs) ────────────────────────────


// The replay reads the pipeline's JSONL for this project. `openFetcher` returns
// null for anything that is not an AWS pipeline video, which is most projects,
// and also when the project is an AWS pipeline video with no pipeline data
// object yet - getPipelineDataSource returns null rather than throwing for
// that whole family of cases. Either way the surface renders its no-data
// state rather than an error panel.
// Size of the export the replay opened, which tells one version of it from
// another: the Labels tab shows a stored list only when it was made from this
// version (usePipelineLabels).
const pipelineDataSize = ref<number | null>(null);

const pipelineReplay = usePipelineReplay({
  openFetcher: async () => {
    pipelineDataSize.value = null;
    const video = currentVideoObject.value;
    if (!video || !VideoService.isAwsVideo(video)) return null;
    const outputVideoId = String(video.videoId).replace(/^aws:/, '');
    const source = await AwsStorageService.getPipelineDataSource(outputVideoId);
    if (!source) return null;
    pipelineDataSize.value = source.size;
    // The presigned URL lasts 900 s and the replay stays open for a whole
    // match, so the fetcher asks for a fresh one before it runs out.
    return httpRangeFetcher(
      source.url,
      { size: source.size, acceptsRanges: source.acceptsRanges },
      {
        renewUrl: async () =>
          (await AwsStorageService.getPipelineDataSource(outputVideoId))?.url ?? null,
      }
    );
  },
});

// The surface stays mounted once opened, so returning to the tab does not
// re-fetch and re-index the whole JSONL behind a spinner, and the replay
// keeps its own position.
//
// It is gated on having been opened at least once rather than simply always
// mounted: most projects in this app are plain uploads with no pipeline data
// at all, and mounting on every editor open would fire a request for each
// one that can only fail.
const pipelineEverOpened = ref(false);

// The replay surface, for the demo controls beside its tab that play its
// moments by hand (ReplayMomentTriggers). Named as the replay names them:
// after the match title's teams, first-named as team 0, or by their colours.
const pipelineSurfaceRef = ref<InstanceType<typeof PipelineOutputSurface> | null>(null);
// Whether the replay's Demo controls are on, which also turns on the tracker's
// developer badge for lost players (ReplayMomentTriggers says so).
const replayDemo = ref(false);
const replayTeams = computed(() => {
  const names = pipelineTeamNames(currentVideoObject.value?.title);
  return [
    { name: names?.[0] ?? 'Red', color: DEFAULT_PERSON_COLORS.home.fill },
    { name: names?.[1] ?? 'Blue', color: DEFAULT_PERSON_COLORS.away.fill },
  ] as [{ name: string; color: string }, { name: string; color: string }];
});

// The two raw sources `timeline` and `annotationStampFor` both read from.
// Named separately so a new annotation's stamp can be derived from the same
// numbers the timeline itself is drawing, rather than re-reading the refs.
const storeTimelineNumbers = computed<TimelineNumbers>(() => ({
  currentTime: currentTime.value,
  duration: duration.value,
  currentFrame: currentFrame.value,
  totalFrames: totalFrames.value,
  fps: fps.value,
  isPlaying: isPlaying.value,
}));

const videoATimelineNumbers = computed<TimelineNumbers>(() => ({
  currentTime: dualVideoPlayer?.videoACurrentTime?.value ?? 0,
  duration: dualVideoPlayer?.videoAState?.duration ?? 0,
  currentFrame: dualVideoPlayer?.videoACurrentFrame?.value ?? 0,
  totalFrames: dualVideoPlayer?.videoAState?.totalFrames ?? 0,
  fps: dualVideoPlayer?.videoAState?.fps || 30,
  isPlaying: dualVideoPlayer?.videoAIsPlaying?.value ?? false,
}));

const videoTimelineNumbers = computed<TimelineNumbers>(() =>
  videoTimelineNumbersFor(
    playerMode.value,
    storeTimelineNumbers.value,
    videoATimelineNumbers.value
  )
);

const replayTimelineNumbers = computed<TimelineNumbers>(() => ({
  currentTime: pipelineReplay.currentTime.value,
  duration: pipelineReplay.duration.value,
  currentFrame: pipelineReplay.currentFrame.value,
  totalFrames: pipelineReplay.totalFrames.value,
  fps: pipelineReplay.fps.value,
  isPlaying: pipelineReplay.isPlaying.value,
}));

// One timeline, two sources. Nothing carries a position across a tab switch.
const timeline = computed(() =>
  timelineNumbersFor(
    activeSurface.value,
    videoTimelineNumbers.value,
    replayTimelineNumbers.value
  )
);

// The position in `timeline` changes on every tick of playback, so this
// template must not read it: the whole editor would re-render each time.
// LiveVideoTimeline reads it in its own render instead, and the frame rate,
// which hardly ever changes, is read on its own.
const readTimeline = () => timeline.value;
const timelineFps = computed(() => timeline.value.fps);

const onPipeline = computed(() => activeSurface.value === 'pipeline');

const onTimelineSeek = (time: number) => {
  if (onPipeline.value) void pipelineReplay.seek(time);
  else handleTimelineSeek(time);
};

const onAnnotationClick = (annotation: Annotation) => {
  // Clicking a pipeline marker must move the replay, not the hidden video.
  // selectedAnnotation is set here directly because handleAnnotationClick
  // (reached via handleAnnotationSeek on the video branch) does that plus a
  // video-only seek and drawing-canvas frame sync; drawing is off on the
  // pipeline tab (`:allow-drawing="activeSurface === 'video'"`), so only the
  // selection and the seek apply here.
  if (onPipeline.value) {
    selectedAnnotation.value = annotation;
    void pipelineReplay.seek(annotation.timestamp);
    return;
  }
  handleAnnotationSeek(annotation);
};

// Annotations data
const {
  annotations,
  addAnnotation,
  updateAnnotation,
  deleteAnnotation,
  initializeVideo,
  loadAnnotations,
  currentVideo: annotationVideo,
  isLoading: annotationsLoading,
} = useVideoAnnotations(
  videoUrl,
  videoId,
  currentProjectId,
  computed(() => {
    if (
      playerMode.value === 'dual' &&
      comparisonWorkflow.currentComparison.value?.id
    ) {
      return comparisonWorkflow.currentComparison.value.id;
    }
    return null;
  }),
  activeSurface
);

const handleAddAnnotation = async (annotationData: AnnotationFormData) => {
  // Last line of defence: every affordance is hidden when canAnnotate is false,
  // so reaching here means a caller bypassed its own guard. Fail here rather
  // than letting the database answer with a 403.
  if (!canAnnotate.value) {
    notifyError(
      'You cannot annotate this video',
      'Sign in to add annotations.'
    );
    return;
  }
  return await addAnnotation(annotationData);
};

const selectedAnnotation = ref<Annotation | null>(null);

// ── Annotation quick pick ────────────────────────────────────────────────────
// AnnotationPanel is mounted without a project id, so the quick pick must use
// the same catalog key to see the same labels.
const { labels: quickPickLabels } = useLabelCatalog(() => user.value?.id);

const quickPickOpen = ref(false);
const quickPickX = ref(0);
const quickPickY = ref(0);

/**
 * Frame captured when the panel opens. The video keeps playing while it is up,
 * so reading the frame at commit time would place every annotation late.
 */
const quickPickSnapshot = ref<{
  frame: number;
  fps: number;
  dual: { videoAFrame: number; videoBFrame: number } | null;
} | null>(null);

// canComment() deliberately plays no part here: it answers whether this viewer
// may *comment*, which a view-only share denies, and annotating is no longer
// tied to the share permission.
const quickPickReadOnly = () => !canAnnotate.value;

/**
 * Where playback stands on the active surface, for the entry points that label
 * the frame on screen rather than a time under the pointer.
 *
 * The pitch's right-click and Enter on the pitch tab land here too, and on
 * that tab the video is hidden and paused, so its currentFrame is meaningless.
 * annotationStampFor resolves both frame and fps from whichever surface is
 * active - see its doc comment for why the frame is derived from
 * currentTime * fps rather than read off the surface's own currentFrame ref.
 */
const snapshotCurrentPosition = () => {
  const stamp = annotationStampFor(
    activeSurface.value,
    videoTimelineNumbers.value,
    replayTimelineNumbers.value
  );
  return {
    frame: stamp.frame,
    fps: stamp.fps,
    dual:
      playerMode.value === 'dual'
        ? {
            videoAFrame: dualVideoPlayer?.videoACurrentFrame?.value ?? 0,
            videoBFrame: dualVideoPlayer?.videoBCurrentFrame?.value ?? 0,
          }
        : null,
  };
};

const openQuickPick = (event: MouseEvent) => {
  // VideoControls.vue's root element (play/pause, frame-step, mute, volume,
  // speed) always renders with class "video-controls", whether it's mounted
  // by SingleVideoPlayer (single mode) or DualVideoPlayer (dual mode). Bail
  // out before suppressing the native context menu so right-clicking a
  // control still gets the browser's menu instead of popping the panel.
  if ((event.target as HTMLElement)?.closest?.('.video-controls')) return;
  if (quickPickReadOnly()) return;
  if (!user.value) return;

  event.preventDefault();

  // The backdrop is pointer-events: none while drawing, so nothing else on
  // screen would suppress this right-click either - without preventDefault
  // above this bail, drawing mode got the native context menu instead of
  // simply eating the click the way every other draw-mode key does.
  if (drawingCoordinator?.isDrawingMode?.value) return;

  quickPickSnapshot.value = snapshotCurrentPosition();
  quickPickX.value = event.clientX;
  quickPickY.value = event.clientY;
  quickPickOpen.value = true;
};

const videoTimelineRef = ref<InstanceType<typeof LiveVideoTimeline> | null>(null);

// The timeline follows the annotation list's group/label filter: the panel
// reports the ids it shows (null when nothing is filtered), and the timelines
// draw only those markers.
const annotationFilterIds = ref<string[] | null>(null);
const onAnnotationFilterChange = (ids: string[] | null) => {
  annotationFilterIds.value = ids;
};
// A different video starts unfiltered; the panel reports again once its list
// is in.
watch(currentVideoId, () => {
  annotationFilterIds.value = null;
});
const timelineMarkers = computed(() =>
  timelineAnnotations(annotations.value ?? [], annotationFilterIds.value)
);
const dualTimelineRef = ref<{
  playheadAnchor: () => {
    video: 'A' | 'B';
    clientX: number;
    clientY: number;
  } | null;
} | null>(null);

/**
 * Keyboard entry point: Enter opens the panel above the playhead, so stepping
 * to a moment and labelling it never needs the mouse. In a comparison it acts
 * on the selected bar (Up/Down choose it), the way a click on that bar does.
 */
const openQuickPickAtPlayhead = (): boolean => {
  // Enter still arrives here while the panel is up, which has no use for it
  // outside draw mode. Reopening would re-stamp the frame mid-pick.
  if (quickPickOpen.value) return false;
  if (quickPickReadOnly()) return false;
  if (!user.value) return false;
  if (drawingCoordinator?.isDrawingMode?.value) return false;

  if (playerMode.value === 'dual') {
    const anchor = dualTimelineRef.value?.playheadAnchor();
    if (!anchor) return false;
    quickPickSnapshot.value = comparisonPlayheadStamp(anchor.video, {
      videoAFrame: dualVideoPlayer?.videoACurrentFrame?.value ?? 0,
      videoAFps: dualVideoPlayer?.videoAState?.fps || 30,
      videoBFrame: dualVideoPlayer?.videoBCurrentFrame?.value ?? 0,
      videoBFps: dualVideoPlayer?.videoBState?.fps || 30,
    });
    quickPickX.value = anchor.clientX;
    quickPickY.value = anchor.clientY;
    quickPickOpen.value = true;
    return true;
  }

  const anchor = videoTimelineRef.value?.playheadAnchor();
  if (!anchor) return false;
  quickPickSnapshot.value = snapshotCurrentPosition();
  quickPickX.value = anchor.clientX;
  quickPickY.value = anchor.clientY;
  quickPickOpen.value = true;
  return true;
};

/**
 * Timeline entry point: a plain left-click on the timeline seeks and then opens
 * the panel above the pointer, so scrubbing to a moment and labelling it
 * is one gesture. VideoTimeline suppresses this while dragging, so a scrub never
 * pops the menu, and it hands over the time under the pointer rather than the
 * player's current frame, which the asynchronous seek has not reached yet.
 *
 * In a comparison each bar is its own VideoTimeline and DualTimeline tags the
 * click with the side it landed on. The clicked video takes the pointer time,
 * for the same reason as above; the other video did not move, so it keeps
 * its current frame - which is what the right-click path snapshots for both.
 */
const openQuickPickAtTime = (payload: {
  time: number;
  clientX: number;
  clientY: number;
  video?: 'A' | 'B';
}) => {
  if (quickPickReadOnly()) return;
  if (!user.value) return;
  if (drawingCoordinator?.isDrawingMode?.value) return;

  if (playerMode.value === 'dual' && payload.video) {
    const fpsA = dualVideoPlayer?.videoAState?.fps || 30;
    const fpsB = dualVideoPlayer?.videoBState?.fps || 30;
    const clickedFps = payload.video === 'A' ? fpsA : fpsB;
    const clickedFrame = Math.round(payload.time * clickedFps);
    quickPickSnapshot.value = {
      frame: clickedFrame,
      fps: clickedFps,
      dual: {
        videoAFrame:
          payload.video === 'A'
            ? clickedFrame
            : dualVideoPlayer?.videoACurrentFrame?.value ?? 0,
        videoBFrame:
          payload.video === 'B'
            ? clickedFrame
            : dualVideoPlayer?.videoBCurrentFrame?.value ?? 0,
      },
    };
    quickPickX.value = payload.clientX;
    quickPickY.value = payload.clientY;
    quickPickOpen.value = true;
    return;
  }

  // `payload.time` is on the active surface's timebase, so the fps used to turn
  // it into a frame number has to come from the same surface.
  const activeFps = timeline.value.fps || 30;
  quickPickSnapshot.value = {
    frame: Math.round(payload.time * activeFps),
    fps: activeFps,
    dual: null,
  };
  quickPickX.value = payload.clientX;
  quickPickY.value = payload.clientY;
  quickPickOpen.value = true;
};

const closeQuickPick = () => {
  quickPickOpen.value = false;
  quickPickSnapshot.value = null;
  // Scoped to the panel, not to the in-flight promise: an insert that never
  // settles would otherwise leave the guard set for the rest of the session,
  // and every later Enter would be dropped in silence.
  commentSaving.value = false;
  drawingSaving.value = false;
};

const handleQuickPickSelect = async (label: Label) => {
  const snapshot = quickPickSnapshot.value;
  closeQuickPick();
  if (!snapshot) return;

  try {
    await handleAddAnnotation(
      buildAnnotationPayload({
        labels: quickPickLabels.value,
        labelIds: [label.id],
        content: '',
        frame: snapshot.frame,
        fps: snapshot.fps,
        dual: snapshot.dual,
      })
    );
  } catch (err) {
    console.error('Failed to create annotation from quick pick:', err);
    notifyError(
      'Failed to add annotation',
      err instanceof Error ? err.message : 'The annotation could not be saved. Please try again.'
    );
  }
};

/**
 * Playback pauses while a comment is being typed, so the annotator keeps
 * looking at the frame they are describing, and resumes only if it had been
 * running. The frame itself comes from quickPickSnapshot, taken when the panel
 * opened, so this is purely about what is on screen.
 */
const commentModeWasPlaying = ref(false);

/**
 * videoStore's isPlaying is written only by SingleVideoPlayer, so in a
 * comparison it never leaves false and a paused pair would never be resumed.
 * The dual composable keeps its own per-video flags from real play/pause
 * events; either one running means playback was under way.
 */
const isPlaybackRunning = () =>
  playerMode.value === 'dual'
    ? Boolean(
        dualVideoPlayer?.videoAIsPlaying?.value ||
          dualVideoPlayer?.videoBIsPlaying?.value
      )
    : isPlaying.value;

// updateAnnotation rejects when the save, or the label change that goes with
// it, is refused. Bound straight to the panel's event that rejection reached
// nobody: the edit form closed and the change quietly was not there.
const handleUpdateAnnotation = async (
  ...args: Parameters<typeof updateAnnotation>
) => {
  try {
    await updateAnnotation(...args);
  } catch (err) {
    notifyError(
      'Could not save the annotation',
      err instanceof Error ? err.message : 'Please try again.'
    );
  }
};

// Everything outside the players that controls playback - Space, the arrow
// keys, the pause on entering comment or draw mode - goes through this, so it
// always reaches the surface on screen. See surfaceTransport.
const transport = surfaceTransport(
  () => onPipeline.value,
  {
    isPlaying: isPlaybackRunning,
    play: () => unifiedVideoPlayerRef.value?.play(),
    pause: () => unifiedVideoPlayerRef.value?.pause(),
    step: (frames) => unifiedVideoPlayerRef.value?.stepFrame(frames),
  },
  {
    isPlaying: () => pipelineReplay.isPlaying.value,
    play: () => pipelineReplay.play(),
    pause: () => pipelineReplay.pause(),
    step: (frames) =>
      void pipelineReplay.seek(
        replayStepTarget(
          {
            currentTime: pipelineReplay.currentTime.value,
            fps: pipelineReplay.fps.value,
            duration: pipelineReplay.duration.value,
          },
          frames
        )
      ),
  }
);

const handleQuickPickCommentMode = (active: boolean) => {
  if (active) {
    commentModeWasPlaying.value = transport.isPlaying();
    transport.pause();
    return;
  }
  if (commentModeWasPlaying.value) transport.play();
  commentModeWasPlaying.value = false;
};

// ── Quick pick drawing ───────────────────────────────────────────────────────

/**
 * The toolbar's own copy of the brush settings. It is pushed into the
 * coordinator on the way into draw mode and on every change, so the swatch
 * that looks selected is the colour the brush actually carries.
 */
const quickPickDrawColor = ref('#ef4444');
const quickPickDrawWidth = ref(4);

const drawModeWasPlaying = ref(false);
/** Blocks a second Enter while the first insert is still in flight. */
const drawingSaving = ref(false);

/**
 * The primary canvas's brush settings from just before the toolbar overwrote
 * them, so a sidebar drawing started later in the same session gets its own
 * severity colour and the 3px default back rather than whatever swatch was
 * last picked on the timeline. Spread rather than kept by reference:
 * currentTool is mutated in place by setCustomColor/setStrokeWidth, so a bare
 * reference would already show the toolbar's values by the time it is read.
 */
let preDrawToolSnapshot: { strokeWidth: number; customColor?: string | undefined } | null = null;

/** The DrawingCanvas instances, exposed by UnifiedVideoPlayer. */
const pipelineDrawingRef = ref<DrawingCanvasExpose | null>(null);

const drawingCanvasRefs = () => ({
  // On the pipeline tab the replay's own canvas is the single surface, so it
  // takes the `single` slot the coordinator's single-surface paths read.
  single:
    activeSurface.value === 'pipeline'
      ? pipelineDrawingRef.value
      : ((unifiedVideoPlayerRef.value as any)?.singleDrawingCanvasRef ?? null),
  a: (unifiedVideoPlayerRef.value as any)?.drawingCanvasARef ?? null,
  b: (unifiedVideoPlayerRef.value as any)?.drawingCanvasBRef ?? null,
});

const handleQuickPickDrawMode = (active: boolean) => {
  if (active) {
    // Through the transport: on the pipeline tab this used to pause the hidden
    // video and leave the replay running, and DrawingCanvas clears itself on
    // every frame change, so each stroke vanished as the replay ticked on.
    drawModeWasPlaying.value = transport.isPlaying();
    transport.pause();
    preDrawToolSnapshot = { ...drawingCoordinator.primaryCanvas.value.currentTool.value };
    drawingCoordinator.setCustomColor(quickPickDrawColor.value);
    drawingCoordinator.setStrokeWidth(quickPickDrawWidth.value);
    drawingCoordinator.enableDrawingMode();
    return;
  }

  // Order matters: DrawingCanvas completes a session that still holds paths
  // when drawing mode goes off, which would store what the user just
  // cancelled. Discarding first leaves it nothing to complete. On the save
  // path the session has already been read and retained, so this only clears
  // the way.
  drawingCoordinator.discardInProgressDrawing(drawingCanvasRefs());
  drawingCoordinator.disableDrawingMode();

  // Undo the toolbar's push into shared brush state, or every later sidebar
  // drawing this session inherits the last swatch instead of its own
  // severity colour. A saved drawing is unaffected either way: colour and
  // width are baked into each path at draw time, not read back from here.
  if (preDrawToolSnapshot) {
    if (preDrawToolSnapshot.customColor) {
      drawingCoordinator.setCustomColor(preDrawToolSnapshot.customColor);
    } else {
      drawingCoordinator.clearCustomColor();
    }
    drawingCoordinator.setStrokeWidth(preDrawToolSnapshot.strokeWidth);
    preDrawToolSnapshot = null;
  }

  if (drawModeWasPlaying.value) transport.play();
  drawModeWasPlaying.value = false;
};

const handleQuickPickDrawColor = (color: string) => {
  quickPickDrawColor.value = color;
  drawingCoordinator.setCustomColor(color);
};

const handleQuickPickDrawWidth = (width: number) => {
  quickPickDrawWidth.value = width;
  drawingCoordinator.setStrokeWidth(width);
};

const handleQuickPickDrawUndo = () => {
  drawingCoordinator.undoLastStroke(drawingCanvasRefs());
};

/**
 * Draw mode is modal about the frame. The keyboard already refuses to move it,
 * because a frame change makes DrawingCanvas clear its canvas and start a new
 * session, and the timeline is the one door that was left open: a click here
 * would leave the strokes attached to the frame the panel snapshotted while
 * the user drew against a different one.
 */
const handleTimelineSeek = (time: number) => {
  if (drawingCoordinator?.isDrawingMode?.value) return;
  handleSeekToTime(time);
};

/**
 * Same reasoning as handleTimelineSeek, for dual mode's own timeline: each
 * video's bar seeks that video directly, on a path the single-mode guard
 * above never sees.
 */
const handleDualTimelineSeekA = (time: number) => {
  if (drawingCoordinator?.isDrawingMode?.value) return;
  handleSeekVideoA(time);
};

const handleDualTimelineSeekB = (time: number) => {
  if (drawingCoordinator?.isDrawingMode?.value) return;
  handleSeekVideoB(time);
};

/**
 * A marker click emits both seek-to-time (guarded above) and annotation-click,
 * and it is annotation-click that actually moves the player: VideoTimeline and
 * DualTimeline both forward it to this same handler, which seeks on its own
 * rather than through either seek-to-time or seek-video-a/b. One guard here
 * covers all three of its bindings - single timeline marker, dual timeline
 * marker, and the sidebar annotation list's click-to-jump, which reaches this
 * handler too and is not a timeline click at all.
 */
const handleAnnotationSeek = async (annotation: Annotation) => {
  if (drawingCoordinator?.isDrawingMode?.value) return;
  await handleAnnotationClick(annotation);
};

/**
 * A drawing is an annotation with no labels and no text: the strokes are the
 * content, and a real label can be attached later from the sidebar.
 *
 * Like the comment path and unlike the label path, the panel closes only once
 * the annotation is stored. A failed label save costs one keystroke to redo; a
 * failed drawing save would cost strokes, so on failure the toolbar stays open
 * with the drawing on the canvas and the video still paused, which is the state
 * to press Enter again from.
 */
const handleQuickPickDrawing = async () => {
  if (drawingSaving.value) return;

  const snapshot = quickPickSnapshot.value;
  if (!snapshot) {
    closeQuickPick();
    return;
  }

  // Read without completing: completeDrawingSession emits drawing-created,
  // which useVideoEventHandlers forwards into the sidebar form's draft.
  const drawingData = drawingCoordinator.getInProgressDrawing(drawingCanvasRefs());
  // Enter on an untouched canvas is a no-op, not a gray Untitled row.
  if (!drawingData) return;

  stampSnapshotFrame(drawingData, snapshot);

  drawingSaving.value = true;
  try {
    const created = await handleAddAnnotation(
      buildAnnotationPayload({
        labels: quickPickLabels.value,
        labelIds: [],
        content: '',
        frame: snapshot.frame,
        fps: snapshot.fps,
        dual: snapshot.dual,
        drawingData,
      })
    );

    // addAnnotation also bails without throwing when its context is
    // incomplete, so a falsy result is a failure too and must not take the
    // strokes down with it. Guarded by canAnnotate: handleAddAnnotation
    // already raised its own toast for that refusal, and doing it again here
    // would put two toasts on screen for one failure.
    if (!created) {
      if (canAnnotate.value) {
        notifyError(
          'Failed to add drawing',
          'The drawing could not be saved. Please try again.'
        );
      }
      return;
    }

    // Keep the strokes on screen rather than blinking them out until the
    // annotations watcher folds the new annotation back in.
    drawingCoordinator.retainDrawing(drawingData);

    // Closing resets the panel, which reports leaving draw mode and so turns
    // the canvas off and resumes playback, exactly once.
    closeQuickPick();
  } catch (err) {
    console.error('Failed to create drawing from quick pick:', err);
    notifyError(
      'Failed to add drawing',
      err instanceof Error
        ? err.message
        : 'The drawing could not be saved. Please try again.'
    );
  } finally {
    drawingSaving.value = false;
  }
};

/** Blocks a second Enter while the first insert is still in flight. */
const commentSaving = ref(false);

/**
 * A comment is an annotation with no labels: the text is the body, and a real
 * label can be attached later from the sidebar.
 *
 * Unlike the label path, this one closes the panel only once the annotation is
 * stored. A failed label save costs one keystroke to redo; a failed comment
 * save would cost prose the user just wrote, so on failure the panel stays open
 * in comment mode with the text intact and the video still paused, which is the
 * state to press Enter again from.
 */
const handleQuickPickComment = async (text: string) => {
  if (commentSaving.value) return;

  const snapshot = quickPickSnapshot.value;
  if (!snapshot) {
    closeQuickPick();
    return;
  }

  // The panel already trims and refuses empty text; this is the same last line
  // of defence as handleAddAnnotation's permission check.
  const content = text.trim();
  if (!content) return;

  commentSaving.value = true;
  try {
    const created = await handleAddAnnotation(
      buildAnnotationPayload({
        labels: quickPickLabels.value,
        labelIds: [],
        content,
        frame: snapshot.frame,
        fps: snapshot.fps,
        dual: snapshot.dual,
      })
    );

    // addAnnotation also bails without throwing when its context is
    // incomplete, so a falsy result is a failure too and must not close over
    // text that was never saved. Guarded by canAnnotate: handleAddAnnotation
    // already raised its own toast for that refusal, and doing it again here
    // would put two toasts on screen for one failure.
    if (!created) {
      if (canAnnotate.value) {
        notifyError(
          'Failed to add comment',
          'The comment could not be saved. Please try again.'
        );
      }
      return;
    }

    // Only now is the text safe to lose. Closing resets the panel, which
    // reports leaving comment mode and so resumes playback, exactly once.
    closeQuickPick();
  } catch (err) {
    console.error('Failed to create comment from quick pick:', err);
    notifyError(
      'Failed to add comment',
      err instanceof Error
        ? err.message
        : 'The comment could not be saved. Please try again.'
    );
  } finally {
    // Cleared whatever happened, or a failure would block the retry this
    // whole arrangement exists to allow.
    commentSaving.value = false;
  }
};

// Component Refs
const unifiedVideoPlayerRef = ref<UnifiedVideoPlayerInstance | null>(null);
// Deep-link targets from `?a=` / `?t=` (set by dashboard annotation navigation);
// consumed once the player and the annotation list are both ready (see the
// deep-link watcher below).
const pendingSeekTime = ref<number | null>(null);
const pendingAnnotationId = ref<string | null>(null);



// videoLoaded, currentVideoId, currentComparisonId, isAwsVideo are now from videoStore via storeToRefs

const isChangelogModalOpen = ref(false);

const sidebarTab = ref<SidebarTab>('annotations');

/**
 * Null while the editor is still resolving a project, which keeps
 * ActivityTimeline from firing a query against an id that is about to change.
 */
const activityTarget = computed<ActivityTarget | null>(() => {
  if (currentComparisonId.value) {
    return { comparisonVideoId: currentComparisonId.value };
  }
  if (currentVideoId.value) return { videoId: currentVideoId.value };
  return null;
});

/**
 * The sidebar's tabs for this viewer, now. Anonymous and shared-link viewers
 * get no History tab, and the Labels tab is there only while the Pipeline
 * output tab shows a replay with data, for every viewer who can open it. See
 * sidebarTabsFor for why.
 */
const sidebarTabs = computed(() =>
  sidebarTabsFor({
    signedIn: !!user.value,
    shared: isSharedVideo.value || isSharedComparison.value,
    labelsAvailable:
      hasPipelineSurface.value &&
      activeSurface.value === 'pipeline' &&
      pipelineReplay.state.value === 'ready',
  })
);

/**
 * Which panel actually renders. `sidebarTab` is what the user picked; this is
 * what survives contact with the tabs available. Deriving it rather than
 * watching and resetting `sidebarTab` means the blank-sidebar state cannot be
 * rendered even for one frame: when the chosen tab is not available, the
 * annotations panel is showing, whatever the stored preference says.
 *
 * The stored preference is deliberately left alone, so signing back in, or
 * returning to the Pipeline output tab, returns you to the tab you were on.
 */
const activeSidebarPanel = computed<SidebarTab>(() =>
  activePanelFor(sidebarTab.value, sidebarTabs.value)
);

/**
 * An entry clicked on the History tab while its surface is not the active
 * one. `annotations` is scoped to `activeSurface` (see useVideoAnnotations),
 * so the annotation cannot be found until the surface switch's reload
 * completes; consumed by the watch(annotations, ...) below, the same
 * "act once the data arrives" idiom as `pendingSeekTime` / watch(videoLoaded).
 */
const pendingHistorySelection = ref<{
  annotationId: string;
  timestamp: number;
} | null>(null);

/**
 * The timeline seeks by the annotation's snapshotted timestamp, and selects it
 * when it is still in the loaded list. It does not go through
 * onAnnotationClick directly because that needs the Annotation object, which a
 * history entry does not carry.
 *
 * `surface` comes from the event's own summary (added so this can be exact
 * rather than guessed), not from whatever tab happens to be open. It is
 * optional: a row written before that field existed carries none, and for
 * those the old behaviour - look in the current list, else just seek -
 * still applies.
 */
const onHistorySelect = (
  annotationId: string,
  timestamp: number,
  surface?: AnnotationSurface
) => {
  const plan = planHistorySelection(surface, activeSurface.value);
  if (plan.kind === 'switch-surface') {
    pendingHistorySelection.value = { annotationId, timestamp };
    activeSurface.value = plan.surface;
    return;
  }
  const annotation = (annotations.value || []).find(
    (a) => a.id === annotationId
  );
  if (annotation) {
    onAnnotationClick(annotation);
    return;
  }
  void handleSeekToTimeWithFade(timestamp);
};

// Consumes pendingHistorySelection once the surface switch it triggered has
// reloaded `annotations` for the new surface. useVideoAnnotations clears the
// list synchronously on a surface change and repopulates it once the load
// resolves (see its watch(surface, ...)), so this fires again with the real
// data rather than the transient empty array.
watch(annotations, (list) => {
  const pending = pendingHistorySelection.value;
  if (!pending) return;
  const annotation = (list || []).find((a) => a.id === pending.annotationId);
  if (!annotation) return;
  pendingHistorySelection.value = null;
  onAnnotationClick(annotation);
});

// Real-time features
useRealtimeAnnotations(
  () =>
    annotationRealtimeScope({
      playerMode: playerMode.value,
      videoId: videoId.value,
      surface: activeSurface.value,
      comparison: comparisonWorkflow.currentComparison.value,
    }),
  annotations
);
// Use either currentVideoId or currentComparisonId depending on mode
const activeContentId = computed(() => {
  return currentComparisonId.value || currentVideoId.value;
});

const {
  startSession,
  endSession,
  commentPermissions,
  anonymousSession,
  createAnonymousSession,
  getCommentContext,
  canComment,
} = useVideoSession(activeContentId);

watch(
  () => comparisonWorkflow.currentComparison.value,
  async (comp) => {
    console.log('🧭 [App] comparison.currentComparison changed:', {
      hasComp: !!comp,
      videoAId: comp?.videoAId,
      videoBId: comp?.videoBId,
      hasVideoA: !!comp?.videoA,
      hasVideoB: !!comp?.videoB,
    });

    if (!dualVideoPlayer) return;

    if (!comp) {
      if (dualVideoPlayer.setVideoSources) {
        dualVideoPlayer.setVideoSources(null, null);
      } else {
        if (dualVideoPlayer.videoAUrl) dualVideoPlayer.videoAUrl.value = '';
        if (dualVideoPlayer.videoBUrl) dualVideoPlayer.videoBUrl.value = '';
      }
      return;
    }

    let videoA: VideoSourceLike = comp.videoA
      ? { ...comp.videoA }
      : ({ id: comp.videoAId } as VideoSourceLike);
    let videoB: VideoSourceLike = comp.videoB
      ? { ...comp.videoB }
      : ({ id: comp.videoBId } as VideoSourceLike);

    const ensureVideoHydrated = async (
      vid: VideoSourceLike
    ): Promise<VideoSourceLike> => {
      if (vid && (vid.url || vid.filePath)) return vid;
      try {
        const { data, error } = await supabase
          .from('videos')
          .select('*')
          .eq('id', vid?.id)
          .single();
        if (error) {
          console.warn('⚠️ [App] Hydrate watcher: failed for', vid?.id, error);
          return vid;
        }
        return (data as VideoSourceLike) || vid;
      } catch (e) {
        console.warn('⚠️ [App] Hydrate watcher: exception for', vid?.id, e);
        return vid;
      }
    };

    if (!videoA?.url && !videoA?.filePath)
      videoA = await ensureVideoHydrated(videoA);
    if (!videoB?.url && !videoB?.filePath)
      videoB = await ensureVideoHydrated(videoB);

    // Refresh presigned URLs for AWS videos (they expire after ~15 min)
    if (VideoService.isAwsVideo(videoA as any)) {
      const freshUrl = await VideoService.refreshAwsVideoUrl(videoA as Video);
      if (freshUrl) videoA = { ...videoA, url: freshUrl };
    }
    if (VideoService.isAwsVideo(videoB as any)) {
      const freshUrl = await VideoService.refreshAwsVideoUrl(videoB as Video);
      if (freshUrl) videoB = { ...videoB, url: freshUrl };
    }

    const aUrl = getVideoUrl(videoA) || '';
    const bUrl = getVideoUrl(videoB) || '';
    console.log('🧭 [App] Watcher computed URLs:', { aUrl, bUrl });

    if (dualVideoPlayer.setVideoSources) {
      dualVideoPlayer.setVideoSources(
        {
          url: aUrl,
          id: videoA.id || comp.videoAId || 'video-a',
          refreshUrl: presignedUrlRefresher(videoA),
        },
        {
          url: bUrl,
          id: videoB.id || comp.videoBId || 'video-b',
          refreshUrl: presignedUrlRefresher(videoB),
        }
      );
    } else {
      if (dualVideoPlayer.videoAUrl) dualVideoPlayer.videoAUrl.value = aUrl;
      if (dualVideoPlayer.videoBUrl) dualVideoPlayer.videoBUrl.value = bUrl;
      if (dualVideoPlayer.videoAId)
        dualVideoPlayer.videoAId.value =
          videoA.id || comp.videoAId || 'video-a';
      if (dualVideoPlayer.videoBId)
        dualVideoPlayer.videoBId.value =
          videoB.id || comp.videoBId || 'video-b';
    }
  },
  { immediate: true, deep: true }
);

const { registerCleanup, runAllCleanups, runProjectSwitchCleanups } = useSessionCleanup();

// ── Register cleanup functions ────────────────────────────────────────────────
// Each registration captures a reactive reference; the cleanup fn reads the
// current value at the time it runs, so late-bound state is handled correctly.

// Drawing canvases (project-switch) — delegated to the coordinator
registerCleanup('drawingCanvas', () => {
  drawingCoordinator.cleanup();
});

// Dual video player (project-switch)
registerCleanup('dualVideoPlayer', () => {
  if (!dualVideoPlayer) return;
  if (dualVideoPlayer.videoAUrl) dualVideoPlayer.videoAUrl.value = '';
  if (dualVideoPlayer.videoBUrl) dualVideoPlayer.videoBUrl.value = '';
  dualVideoPlayer.destroy();
});

// Comparison workflow (project-switch)
registerCleanup('comparisonWorkflow', () => {
  if (comparisonWorkflow) comparisonWorkflow.resetWorkflow();
});

// Video session (project-switch)
registerCleanup('videoSession', async () => {
  await endSession();
});

// Annotations (project-switch)
registerCleanup('annotations', () => {
  if (annotations.value && Array.isArray(annotations.value)) {
    try {
      annotations.value.splice(0, annotations.value.length);
    } catch {
      // Array may be readonly
    }
  }
  if (selectedAnnotation.value) selectedAnnotation.value = null;
});

// Video state reset (project-switch) — resets all video state including IDs
registerCleanup('videoState', () => {
  videoStore.resetForProjectSwitch();
});

// Note: realtime annotations cleanup is handled by Vue's onBeforeUnmount.
// Comment permissions and anonymous session are reset internally by
// useVideoSession when endSession() runs (already registered above).

// Initialize notifications
const { error: notifyError } = useNotifications();





watch(
  annotations,
  (newAnnotations) => {
    if (newAnnotations) {
      drawingCoordinator.loadDrawingsFromAnnotations(newAnnotations as any);
    }
  },
  { immediate: true, deep: true }
);

// Watch for selected annotation changes to update the drawing canvas frame
// Only update the frame, don't reload drawings (they're already loaded via annotations watch)
watch(selectedAnnotation, (newAnnotation, oldAnnotation) => {
  // Skip if it's the same annotation
  if (newAnnotation?.id === oldAnnotation?.id) {
    return;
  }

  if (newAnnotation && newAnnotation.frame !== undefined) {
    // Update the current frame for all relevant drawing canvases via coordinator
    drawingCoordinator.setCurrentFrame(
      newAnnotation.frame,
      newAnnotation.videoAFrame ?? undefined,
      newAnnotation.videoBFrame ?? undefined,
    );

    // Also keep the single canvas frame in sync
    drawingCanvas.currentFrame.value = newAnnotation.frame;
  }
});



// ── Presigned URL refresh for streaming playback ─────────────────────────────
//
// An AWS video's presigned URL lasts 900 s and the videos run for hours. The
// player streams them fragment by fragment, so instead of the old error ->
// reload cycle it asks for a replacement URL in place and keeps playing. Only
// AWS sources get a refresher; for the rest the player has nothing to renew.
const presignedUrlRefresher = (
  video: Partial<Video> | null | undefined
): RefreshVideoUrl | undefined => {
  if (!video || !VideoService.isAwsVideo(video as Record<string, unknown>)) return undefined;
  return () => VideoService.refreshAwsVideoUrl(video as Video);
};

const refreshCurrentVideoUrl: RefreshVideoUrl = (staleUrl) =>
  presignedUrlRefresher(currentVideoObject.value)?.(staleUrl) ?? Promise.resolve(null);

// ── Video event handlers (extracted composable) ──────────────────────────────
const {
  handleTimeUpdate,
  handleFPSDetected,
  handleLoaded,
  handleVideoError,
  handleSeekToTime,
  handleSeekToTimeWithFade,
  handleTimelinePause,
  handleDrawingCreated,
  handleSeekVideoA,
  handleSeekVideoB,
  handlePlayVideoA,
  handlePauseVideoA,
  handlePlayVideoB,
  handlePauseVideoB,
  handleFrameStepVideoA,
  handleFrameStepVideoB,
  handleAnnotationClick,
} = useVideoEventHandlers({
  currentTime,
  videoStore,
  duration,
  totalFrames,
  fps,
  isPlaying,
  playerMode,
  videoLoaded,
  videoUrl,
  currentVideoId,
  currentVideoType,
  currentVideoObject,
  selectedAnnotation,
  drawingCoordinator,
  dualVideoPlayer,
  unifiedVideoPlayerRef,
  annotationVideoId: () => annotationVideo.value?.id ?? null,
  initializeVideo,
  loadAnnotations,
});

// ── Watch-progress tracking (informational; spec 2026-07-04) ────────────────
const watchUserId = computed(() => user.value?.id ?? null);

// Wrap store refs in computed: ComputedRef is covariant (readonly value), so
// it always satisfies ReadableRef<string | null | undefined> regardless of the
// store ref's exact nullability.
const singleWatchProgress = useWatchProgress({
  videoId: computed(() => currentVideoId.value ?? null),
  duration,
  userId: watchUserId,
});
// Dual tracking should only ever see a real video id: useDualVideoPlayer
// initializes videoAId/videoBId to placeholder strings ('video-a'/'video-b')
// before a real source is loaded, and useWatchProgress fires immediately
// once videoId+userId are truthy, so we gate on dual mode and filter out
// the placeholders to avoid pointless Supabase calls with non-UUID ids.
const watchVideoAId = computed(() => {
  const id = dualVideoPlayer?.videoAId?.value;
  return playerMode.value === 'dual' && id && id !== 'video-a' ? id : null;
});
const watchVideoBId = computed(() => {
  const id = dualVideoPlayer?.videoBId?.value;
  return playerMode.value === 'dual' && id && id !== 'video-b' ? id : null;
});
const watchProgressA = useWatchProgress({
  videoId: watchVideoAId,
  duration: computed(() => dualVideoPlayer?.videoAState?.duration || 0),
  userId: watchUserId,
});
const watchProgressB = useWatchProgress({
  videoId: watchVideoBId,
  duration: computed(() => dualVideoPlayer?.videoBState?.duration || 0),
  userId: watchUserId,
});

watch(currentTime, (t) => {
  if (playerMode.value === 'single' && typeof t === 'number') {
    singleWatchProgress.onTimeUpdate(t, isPlaying.value);
  }
});
watch(
  () => dualVideoPlayer?.videoACurrentTime?.value,
  (t) => {
    if (playerMode.value === 'dual' && typeof t === 'number') {
      watchProgressA.onTimeUpdate(t, !!dualVideoPlayer?.videoAIsPlaying?.value);
    }
  }
);
watch(
  () => dualVideoPlayer?.videoBCurrentTime?.value,
  (t) => {
    if (playerMode.value === 'dual' && typeof t === 'number') {
      watchProgressB.onTimeUpdate(t, !!dualVideoPlayer?.videoBIsPlaying?.value);
    }
  }
);
// Flush promptly when playback pauses (composable also flushes on unmount/unload)
watch(isPlaying, (playing) => {
  if (!playing) void singleWatchProgress.flush();
});
watch(
  () => dualVideoPlayer?.videoAIsPlaying?.value,
  (playing) => {
    if (!playing) void watchProgressA.flush();
  }
);
watch(
  () => dualVideoPlayer?.videoBIsPlaying?.value,
  (playing) => {
    if (!playing) void watchProgressB.flush();
  }
);

const ownWatchPercent = computed(() =>
  playerMode.value === 'dual'
    ? Math.min(
        watchProgressA.percentWatched.value,
        watchProgressB.percentWatched.value
      )
    : singleWatchProgress.percentWatched.value
);
const watchBreakdownTitle = computed(() =>
  playerMode.value === 'dual'
    ? `Video A: ${watchProgressA.percentWatched.value}% · Video B: ${watchProgressB.percentWatched.value}%`
    : ''
);
const watchHintVisible = computed(() =>
  playerMode.value === 'dual'
    ? !!(
        dualVideoPlayer?.videoAState?.isLoaded ||
        dualVideoPlayer?.videoBState?.isLoaded
      )
    : videoLoaded.value
);

const handleCreateAnonymousSession = async (displayName: string) => {
  try {
    const session = await createAnonymousSession(displayName);
    return session;
  } catch (error) {
    throw error;
  }
};

const handleFormShow = () => {
  isAnnotationFormVisible.value = true;
};

const handleFormHide = () => {
  isAnnotationFormVisible.value = false;
};



const closeComparisonModal = () => {
  layoutStore.closeComparisonModal();
};

const handleComparisonCreated = (comparison: ComparisonCreatedEvent) => {
  // Handle comparison created from ProjectManagementModal
  handleProjectSelected({
    projectType: 'dual',
    id: comparison.id,
    videoA: comparison.videoA,
    videoB: comparison.videoB,
    comparisonVideo: comparison,
  });
  closeComparisonModal();
};

const loadVideo =(video: Partial<Video> & { id?: string; url?: string }, type: 'url' | 'upload' | 'shared' = 'upload') => {
  videoLoaded.value = false;
  try {
    playerMode.value = 'single';
    // videoState.url = video.url || ''; // Managed by store setter in loadVideo logic if needed
    videoStore.setVideo(getVideoUrl(video), video.id || '');
    
    currentVideoType.value = type;
    // Store the complete video object
    currentVideoObject.value = video;
    videoLoaded.value = false;
  } catch (error) {
    console.error('Failed to load video:', error);
  }
};

const handleProjectSelected = async (project: ProjectSelection) => {
  try {
    console.log(
      '🔄 [App] Project selected:',
      project.title,
      'Type:',
      project.projectType
    );

    // Determine current and new project types
    const currentProjectType = playerMode.value as 'single' | 'dual';
    const newProjectType = project.projectType as 'single' | 'dual';

    // Perform cleanup if switching between different project types or different projects
    if (
      currentProjectType !== newProjectType ||
      (currentProjectType === 'single' &&
        currentVideoId.value !== project.video?.id) ||
      (currentProjectType === 'dual' &&
        currentComparisonId.value !== project.comparisonVideo?.id)
    ) {
      console.log(
        `🧹 [App] Cleaning up before project switch: ${currentProjectType} → ${newProjectType}`
      );

      await runProjectSwitchCleanups();
    }

    if (project.projectType === 'single' && project.video) {
      console.log('🎬 [App] Loading single video project');

      // Set player mode first
      playerMode.value = 'single';

      // Pass the complete video object to preserve all properties
      let video: Partial<Video> & { id?: string; url?: string } = project.video;

      // For AWS videos, refresh the presigned URL before loading
      if (VideoService.isAwsVideo(video as Record<string, unknown>)) {
        const freshUrl = await VideoService.refreshAwsVideoUrl(video as Video);
        if (freshUrl) {
          video = { ...video, url: freshUrl };
        }
        isAwsVideo.value = true;
      }

      // Set the video type based on the video's actual type
      const videoType = (project.video.videoType || 'upload') as 'url' | 'upload' | 'shared';
      loadVideo(video, videoType);
      currentVideoId.value = project.video.id || null;
      currentComparisonId.value = null;

      // Give the annotation list its video from the record, now. It used to be
      // set only by the media element's `loaded` event, so a video that failed
      // or stalled left the sidebar and timeline empty, and an annotation made
      // right after an in-place switch was written under the previous video.
      if (project.video.id) {
        await initializeVideo({
          existingVideo: { ...video, id: project.video.id },
        });
      }
    } else if (project.projectType === 'dual') {
      console.log('🎬 [App] Loading dual video project');

      // Set player mode first
      playerMode.value = 'dual';
      currentComparisonId.value = project.comparisonVideo?.id || null;
      currentVideoId.value = null;

      if (comparisonWorkflow && project.comparisonVideo) {
        await comparisonWorkflow.loadComparisonVideo(project.comparisonVideo as ComparisonVideo);
      }
    }

    console.log('✅ [App] Project switch completed successfully');
  } catch (error) {
    console.error('❌ [App] Error during project selection:', error);
    // You might want to show a user-friendly error message here
  }
};

// Route-driven loader: resolves the :id param to a project and loads it via
// the existing handleProjectSelected entry point. The route-name check also
// acts as the guard for landing on '/' (name 'dashboard') → no-op, so it never
// collides with the AWS/share branches handled in onMounted.
// One project load at a time, newest wins. Back/Forward across editor URLs
// fired these concurrently: an older project's fetch could finish last and
// overwrite the newer one, or its switch cleanup could wipe the newer state
// (runProjectSwitchCleanups skips, rather than waits, when one is in flight).
const projectLoads = createLatestQueue();
const loadFromRoute = () => projectLoads.run(loadRouteProject);

async function loadRouteProject() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('outputVideo') || ShareService.parseShareUrl().id) return; // handled by AWS/share branch
  try {
    const tParam = route.query.t;
    const parsedT =
      tParam != null && tParam !== '' ? parseFloat(String(tParam)) : NaN;
    pendingSeekTime.value = Number.isFinite(parsedT) ? parsedT : null;

    const aParam = route.query.a;
    pendingAnnotationId.value =
      aParam != null && aParam !== '' ? String(aParam) : null;

    const project = await resolveRouteProject(
      { name: route.name, id: route.params.id as string | undefined },
      {
        getVideo: (id) => VideoService.getVideoById(id),
        getComparison: (id) => ComparisonVideoService.getComparisonVideoById(id),
      }
    );
    if (project) await handleProjectSelected(project as any);
  } catch (err) {
    console.warn('[EditorView] loadFromRoute failed to load', route.params.id, err);
    notifyError(
      'Video not found',
      'This video could not be loaded. It may have been deleted or the link is invalid.'
    );
    // Nothing to show here: without this the editor sits on "Loading video..."
    // behind the notification.
    void router.replace({ name: 'dashboard' });
  }
}

// Reload when navigating editor → editor (param changes), not just on mount.
// Non-immediate: the initial load is driven by onMounted.
watch(
  () => [route.name, route.params.id],
  () => {
    loadFromRoute();
  }
);

// Dual mode never emits the single player's `loaded` event, so `videoLoaded`
// stays false there and each media element reports its own readiness instead.
const deepLinkReady = computed(() =>
  playerMode.value === 'dual'
    ? Boolean(
        dualVideoPlayer.videoAState?.isLoaded && dualVideoPlayer.videoBState?.isLoaded
      )
    : videoLoaded.value
);

// When arriving via an annotation deep-link (?a= / ?t=), select the annotation
// so the sidebar highlights the row that was clicked on the dashboard; seeking
// to its moment comes free with the same handler the sidebar and timeline use.
// The player and the annotation list become ready independently, so this runs
// on both and re-runs until resolveAnnotationDeepLink stops saying 'wait'.
watch(
  [deepLinkReady, () => annotations.value?.length ?? 0],
  async () => {
    const action = resolveAnnotationDeepLink({
      ready: deepLinkReady.value,
      annotationId: pendingAnnotationId.value,
      annotations: (annotations.value ?? []) as readonly Annotation[],
      seekTime: pendingSeekTime.value,
    });

    if (action.type === 'wait') return;

    if (action.type === 'none') {
      pendingAnnotationId.value = null;
      pendingSeekTime.value = null;
      return;
    }

    if (action.type === 'select') {
      pendingAnnotationId.value = null;
      pendingSeekTime.value = null;
      await nextTick();
      await handleAnnotationClick(action.annotation);
      return;
    }

    // Seek only: the annotation id stays pending so a list that lands after the
    // player still gets its row highlighted.
    pendingSeekTime.value = null;
    await nextTick();
    await handleSeekToTimeWithFade(action.time);
  }
);

const shareModalProps = computed(() => {
  if (playerMode.value === 'dual') {
    return {
      videoId: null,
      comparisonId: comparisonWorkflow.currentComparison.value?.id || null,
      shareType: 'comparison',
    };
  }
  return {
    videoId: currentVideoId.value,
    comparisonId: null,
    shareType: 'video',
  };
});

const canShare = computed(() => {
  // Boolean(): the || chain otherwise evaluates to the id string or to
  // undefined, and this feeds a boolean prop.
  return Boolean(
    (playerMode.value === 'single' && currentVideoId.value) ||
      (playerMode.value === 'dual' &&
        comparisonWorkflow.currentComparison.value?.id)
  );
});





const closeSharedLinksManagement = () => {
  isSharedLinksModalOpen.value = false;
};

// ── Shared content (extracted composable) ────────────────────────────────────
const {
  isSharedVideo,
  isSharedComparison,
  showAuthPrompt,
  pendingSharedContent,
  sharedContentPermissionText,
  handleAuthSignIn,
  handleAuthContinueReadOnly,
  initSharedContent,
  handleUserLogin: handleSharedContentUserLogin,
} = useSharedContent({
  user,
  currentVideoId,
  currentComparisonId,
  playerMode,
  loadVideo,
  startSession,
  comparisonWorkflow,
});

// See isPipelineSurfaceVisible for why dual mode is excluded and why share
// views and the videoStore isAwsVideo ref are deliberately not consulted.
const hasPipelineSurface = computed(() =>
  isPipelineSurfaceVisible(currentVideoObject.value, playerMode.value)
);

// A project without the pipeline surface must never sit on the pipeline tab:
// switching to a plain video would otherwise hide its annotations behind a tab
// bar that is no longer rendered.
watch(hasPipelineSurface, (available) => {
  if (!available) activeSurface.value = 'video';
});

// Opening a different project starts on the video tab.
watch(currentVideoId, () => {
  activeSurface.value = 'video';
  // EditorView is reused across editor -> editor navigations (see the
  // route.params.id watcher below), so a project switch does not remount this
  // component or PipelineOutputSurface with it. pipelineEverOpened keeps that
  // surface mounted across a tab switch, which is the point, but it must not
  // stay mounted across a video switch too: without resetting it here, the
  // pipeline tab would keep showing the previous video's replay - its
  // onMounted, and therefore its load(), only fires once per mount - until
  // something else happened to unmount it.
  pipelineEverOpened.value = false;
});

// The pipeline surface stays mounted once opened (see pipelineEverOpened
// below), so returning to the tab does not re-fetch and re-index the whole
// JSONL behind a spinner, and the replay keeps its own position. That makes
// this pause more important, not less: a hidden but still-mounted replay
// would otherwise keep ticking and issuing range requests for a pitch nobody
// is looking at, the same way the player would keep its audio running behind
// the pipeline tab without the mirror case below.
watch(activeSurface, (surface, previous) => {
  if (surface === 'pipeline') {
    pipelineEverOpened.value = true;
    if (isPlaying.value) unifiedVideoPlayerRef.value?.pause();
  }
  if (previous === 'pipeline' && pipelineReplay.isPlaying.value) {
    pipelineReplay.pause();
  }
});

// ── Labels tab ───────────────────────────────────────────────────────────────

// The export the replay reads, named as the storage function and the label
// scan name it: the aws: video id without its prefix. Null for anything that
// is not a pipeline video.
const pipelineOutputId = computed(() => {
  const video = currentVideoObject.value;
  return video && VideoService.isAwsVideo(video)
    ? String(video.videoId).replace(/^aws:/, '')
    : null;
});

const pipelineLabels = usePipelineLabels({
  pipelineId: pipelineOutputId,
  objectSize: pipelineDataSize,
  service: { fetchLabelScan, requestLabelScan },
});

// The list is fetched, and if need be scanned, as soon as the replay has data,
// not when the Labels tab is first opened: the first scan of a match takes
// about half a minute, and this way it is usually done by the time anyone
// looks. start() does nothing once it has started, and a new video resets it.
watch(
  [pipelineEverOpened, () => pipelineReplay.state.value],
  ([opened, state]) => {
    if (opened && state === 'ready') pipelineLabels.start();
  }
);

// Export, beside the Pipeline output tab: the match's whole data file, through
// the browser's own download manager (PipelineDataExport). Never rejects, so
// the button only has to know when it is done.
async function exportPipelineData(): Promise<void> {
  const id = pipelineOutputId.value;
  if (!id) return;
  try {
    await downloadPipelineData(id);
  } catch (err) {
    notifyError(
      'Could not export the pipeline data',
      err instanceof Error ? err.message : String(err)
    );
  }
}

/** The tab name carries a spinner until the list is in. */
const labelsBusy = computed<SidebarTab[]>(() =>
  pipelineLabels.state.value === 'ready' || pipelineLabels.state.value === 'failed'
    ? []
    : ['labels']
);

/** The label last clicked, marked in the list until another is. */
const selectedLabelKey = ref<string | null>(null);
watch(pipelineOutputId, () => {
  selectedLabelKey.value = null;
});

const onLabelSelect = (label: ListedLabel) => {
  selectedLabelKey.value = label.key;
  void playFromLabel(pipelineReplay, label.time, () =>
    endDrawingForLabel({
      quickPickOpen: quickPickOpen.value,
      closeQuickPick,
      disableDrawingMode: drawingCanvasPipeline.disableDrawingMode,
    })
  );
};

// ── Keyboard shortcuts (extracted composable) ────────────────────────────────
useDashboardKeyboard({
  playerMode,
  transport,
  openQuickPick: openQuickPickAtPlayhead,
});

const loadOutputVideo = async (outputVideoId: string) => {
  if (!user.value) {
    notifyError('Authentication required', 'Please log in to view this video.');
    return;
  }

  try {
    // Stashed by the router from DALF's link; null when the link said nothing
    // about the match.
    const match = takePendingPipelineMatch(outputVideoId);
    const video = await VideoService.findOrCreateOutputVideo(
      outputVideoId,
      user.value.id,
      match
    );

    isAwsVideo.value = true;
    currentVideoId.value = video.id;

    loadVideo(video, 'url');

    // Start session for annotations
    await startSession();
  } catch (err: any) {
    notifyError(
      'Failed to load video',
      err?.message || 'Could not fetch the video from AWS. Check the project ID.',
      10000
    );
  }
};


onMounted(async () => {
  try {
    isAppLoading.value = true;

    // Initialize auth
    await initAuth();

    // Check for shared content in the URL (delegated to composable)
    const shareInfo = ShareService.parseShareUrl();

    if (shareInfo.type && shareInfo.id) {
      await initSharedContent();
    } else {
      // Check for AWS project link (from query param or sessionStorage after auth redirect)
      const params = new URLSearchParams(window.location.search);
      const outputVideoId = params.get('outputVideo') || sessionStorage.getItem('pendingOutputVideo');

      if (outputVideoId && user.value) {
        sessionStorage.removeItem('pendingOutputVideo');
        await loadOutputVideo(outputVideoId);
      } else if (!user.value) {
        // If no share link and not logged in, show the login page
      } else {
        // Always load the workspace from the current route param on mount.
        // Do NOT gate on `videoLoaded`: the video store is a singleton that
        // persists a previously-opened video across editor unmount/remount, so
        // gating here would keep showing the stale video after returning via the
        // dashboard and opening a different one. loadFromRoute self-guards — it
        // no-ops on '/' (name 'dashboard') and early-returns on share/AWS params.
        await loadFromRoute();
      }
    }
  } finally {
    // Always set app loading to false at the end
    isAppLoading.value = false;
  }
});

onBeforeUnmount(() => {
});

watch(playerMode, (newMode) => {
  if (newMode === 'single') {
    if (comparisonWorkflow) {
      comparisonWorkflow.resetWorkflow();
    }
  }
});



// Logout and cleanup
const handleSignOut = async () => {
  try {
    await signOut();
    await runAllCleanups();
  } catch (error) {
    console.error('Error during sign out and cleanup:', error);
  }
};

const reloadPage = () => window.location.reload();

watch(
  () => user.value,
  (newUser, oldUser) => {
    if (newUser && (newUser as any).id) {
      if (currentVideoId.value) {
        startSession();
      }

      // Check if user just logged in and we have pending shared content
      if (!oldUser && pendingSharedContent.value) {
        handleSharedContentUserLogin();
      }
      // Check for pending AWS project after login
      else if (!oldUser && sessionStorage.getItem('pendingOutputVideo')) {
        const outputVideoId = sessionStorage.getItem('pendingOutputVideo');
        sessionStorage.removeItem('pendingOutputVideo');
        if (outputVideoId) {
          loadOutputVideo(outputVideoId);
        }
      }
      // (Removed: auto-open ProjectManagementModal after login. Logged-in users
      // now land on the dashboard/editor route instead of a modal. Task 5.x
      // removes the remaining modal wiring.)
    } else {
      endSession();
    }
  },
  { immediate: true }
);
</script>

<template>
  <!-- Error state -->
  <div
    v-if="hasError"
    class="flex min-h-screen items-center justify-center bg-white px-6 dark:bg-gray-900"
  >
    <div class="w-full max-w-xs">
      <h2 class="text-[13px] font-semibold tracking-tight text-red-600 dark:text-red-400">
        Something went wrong
      </h2>

      <p class="mt-2 text-[12px] leading-relaxed text-gray-600 dark:text-gray-400">
        {{ errorMessage }}
      </p>

      <div class="mt-6 flex items-center gap-3">
        <button
          type="button"
          class="flex-1 rounded bg-gray-900 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-white transition-colors hover:bg-gray-700 dark:bg-gray-700 dark:hover:bg-gray-600"
          @click="
            hasError = false;
            errorMessage = '';
          "
        >
          Try again
        </button>
        <button
          type="button"
          class="rounded px-1 py-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-gray-500 transition-colors hover:text-gray-900 dark:text-gray-500 dark:hover:text-gray-300"
          @click="reloadPage"
        >
          Reload
        </button>
      </div>
    </div>
  </div>

  <!-- Loading state while auth is initializing -->
  <div
    v-else-if="isLoading"
    class="min-h-screen bg-white dark:bg-gray-900 flex items-center justify-center"
  >
    <div class="text-center">
      <div
        class="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"
      />
      <p class="text-gray-600 dark:text-gray-400">
        Loading...
      </p>
    </div>
  </div>



  <!-- Main app when user is authenticated OR when viewing shared video/comparison OR showing auth prompt -->
  <div
    v-else
    class="h-dvh bg-white dark:bg-gray-900 flex flex-col overflow-hidden"
  >
    <!-- Header -->
    <EditorHeader
      :user="user"
      :is-shared-video="isSharedVideo"
      :is-shared-comparison="isSharedComparison"
      :can-share="canShare"
      :shared-content-permission-text="sharedContentPermissionText"
      @open-project-modal="router.push({ name: 'dashboard' })"
      @open-shared-links="isSharedLinksModalOpen = true"
      @open-share-modal="layoutStore.openShareModal()"
      @sign-out="handleSignOut"
      @open-changelog="isChangelogModalOpen = true"
    />

    <!-- Main Content -->
    <!--
      The editor is one screen tall, never taller. With a min-height root the
      row grew to fit the annotation list, so a video with a dozen annotations
      pushed the timeline below the fold and made the whole page scroll.
      min-h-0 is what lets this flex row be shorter than its content; the
      sidebar scrolls inside itself.
    -->
    <main class="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      <!-- Main App Content -->
      <!-- Video Section -->
      <!-- Below lg the two panes stack: the video takes a fixed share of the
           screen and the annotation list scrolls in the rest. Side by side, a
           384px sidebar left a phone about six pixels of video. -->
      <section class="flex h-[50dvh] min-w-0 shrink-0 flex-col overflow-y-auto overflow-x-hidden bg-black lg:h-auto lg:flex-1 lg:shrink lg:overflow-hidden">
        <EditorSurfaceTabs
          v-if="hasPipelineSurface"
          v-model="activeSurface"
        >
          <ReplayMomentTriggers
            v-if="activeSurface === 'pipeline' && pipelineEverOpened"
            :availability="pipelineSurfaceRef?.momentAvailability ?? null"
            :teams="replayTeams"
            @trigger="(moment, team) => pipelineSurfaceRef?.triggerMoment(moment, team)"
            @demo="(on) => (replayDemo = on)"
          />
          <!-- Once the replay has found the match's data file. -->
          <PipelineDataExport
            v-if="activeSurface === 'pipeline' && pipelineDataSize !== null"
            class="ml-1.5"
            :size="pipelineDataSize"
            :start="exportPipelineData"
          />
        </EditorSurfaceTabs>
        <div class="flex min-h-0 flex-1 items-center justify-center p-2 lg:p-6">
          <div class="w-full h-full flex flex-col items-center justify-center">
            <!--
              The player stays mounted with v-show rather than v-if: v-if would
              tear down the video element on every tab switch, dropping playback
              position, the decoded buffer and the drawing canvas with it.
            -->
            <div
              v-show="activeSurface === 'video'"
              class="relative w-full h-full max-h-full"
              @contextmenu="openQuickPick"
            >
              <!-- Unified Video Player -->
              <UnifiedVideoPlayer
                ref="unifiedVideoPlayerRef"
                :mode="playerMode"
                :video-url="videoUrl"
                :refresh-url="refreshCurrentVideoUrl"
                :video-id="videoId"
                :drawing-canvas="drawingCanvas"
                :video-a-url="dualVideoPlayer?.videoAUrl?.value || ''"
                :video-a-id="dualVideoPlayer?.videoAId?.value || 'video-a'"
                :video-b-url="dualVideoPlayer?.videoBUrl?.value || ''"
                :video-b-id="dualVideoPlayer?.videoBId?.value || 'video-b'"
                :drawing-canvas-a="dualVideoPlayer?.drawingCanvasA"
                :drawing-canvas-b="dualVideoPlayer?.drawingCanvasB"
                :video-a-state="
                  dualVideoPlayer?.videoAState || {
                    fps: 30,
                    duration: 0,
                    totalFrames: 0,
                  }
                "
                :video-b-state="
                  dualVideoPlayer?.videoBState || {
                    fps: 30,
                    duration: 0,
                    totalFrames: 0,
                  }
                "
                :dual-video-player="dualVideoPlayer"
                :project-id="
                  comparisonWorkflow.currentComparison.value?.id || ''
                "
                :comparison-video-id="
                  comparisonWorkflow.currentComparison.value?.id || ''
                "
                @time-update="handleTimeUpdate"
                @fps-detected="handleFPSDetected"
                @loaded="handleLoaded"
                @drawing-created="handleDrawingCreated"
                @error="handleVideoError"
              />
            </div>
            <div
              v-if="pipelineEverOpened"
              v-show="activeSurface === 'pipeline'"
              class="relative h-full w-full"
            >
              <PipelineOutputSurface
                ref="pipelineSurfaceRef"
                :replay="pipelineReplay"
                :team-names="pipelineTeamNames(currentVideoObject?.title)"
                :drawing="drawingCanvasPipeline.isDrawingMode.value"
                :debug="replayDemo"
                @context-menu="openQuickPick"
              >
                <!--
                  The drawing layer sits in the surface's overlay slot, which is
                  sized to the replay canvas's rendered rect. Strokes are stored
                  normalised to that rect, so they land on the same pitch
                  positions at any editor size.

                  pointer-events are off unless drawing mode is on, so zoom and
                  pan keep working through the layer the rest of the time.
                -->
                <template #overlay="{ currentFrame: pipelineFrame }">
                  <DrawingCanvas
                    ref="pipelineDrawingRef"
                    class="absolute inset-0"
                    :class="
                      drawingCanvasPipeline.isDrawingMode.value
                        ? 'pointer-events-auto'
                        : 'pointer-events-none'
                    "
                    :current-frame="pipelineFrame"
                    :is-drawing-mode="drawingCanvasPipeline.isDrawingMode.value"
                    :stroke-width="
                      drawingCanvasPipeline.currentTool.value.strokeWidth
                    "
                    :severity="drawingCanvasPipeline.currentTool.value.severity"
                    :existing-drawings="drawingCanvasPipeline.allDrawings.value"
                    :is-loading-drawings="
                      drawingCanvasPipeline.isLoadingDrawings.value
                    "
                    @drawing-created="(d) => handleDrawingCreated(d)"
                  />
                </template>
              </PipelineOutputSurface>
            </div>
          </div>
        </div>

        <!-- Timeline -->
        <div class="bg-gray-900 dark:bg-black p-2 lg:p-4 border-t border-gray-800 dark:border-gray-800">
          <!-- Single Video Timeline -->
          <LiveVideoTimeline
            v-if="playerMode === 'single'"
            ref="videoTimelineRef"
            :numbers="readTimeline"
            :annotations="timelineMarkers"
            :selected-annotation="selectedAnnotation"
            @seek-to-time="onTimelineSeek"
            @annotation-click="onAnnotationClick"
            @open-quick-pick="openQuickPickAtTime"
          />

          <!-- Dual Video Timeline -->
          <DualTimeline
            v-else-if="playerMode === 'dual'"
            ref="dualTimelineRef"
            :video-a-current-time="
              dualVideoPlayer?.videoACurrentTime?.value ?? 0
            "
            :video-a-duration="dualVideoPlayer?.videoAState?.duration ?? 0"
            :video-a-current-frame="
              dualVideoPlayer?.videoACurrentFrame?.value ?? 0
            "
            :video-a-total-frames="
              dualVideoPlayer?.videoAState?.totalFrames ?? 0
            "
            :video-a-fps="dualVideoPlayer?.videoAState?.fps ?? 30"
            :video-a-state="
              dualVideoPlayer?.videoAState || { fps: 30, duration: 0 }
            "
            :video-b-current-time="
              dualVideoPlayer?.videoBCurrentTime?.value ?? 0
            "
            :video-b-duration="dualVideoPlayer?.videoBState?.duration ?? 0"
            :video-b-current-frame="
              dualVideoPlayer?.videoBCurrentFrame?.value ?? 0
            "
            :video-b-total-frames="
              dualVideoPlayer?.videoBState?.totalFrames ?? 0
            "
            :video-b-fps="dualVideoPlayer?.videoBState?.fps ?? 30"
            :video-b-state="
              dualVideoPlayer?.videoBState || { fps: 30, duration: 0 }
            "
            :annotations="timelineMarkers"
            :selected-annotation="selectedAnnotation"
            :video-a-playing="dualVideoPlayer?.videoAIsPlaying?.value ?? false"
            :video-b-playing="dualVideoPlayer?.videoBIsPlaying?.value ?? false"
            @seek-video-a="handleDualTimelineSeekA"
            @seek-video-b="handleDualTimelineSeekB"
            @annotation-click="handleAnnotationSeek"
            @play-video-a="handlePlayVideoA"
            @pause-video-a="handlePauseVideoA"
            @play-video-b="handlePlayVideoB"
            @pause-video-b="handlePauseVideoB"
            @frame-step-video-a="handleFrameStepVideoA"
            @frame-step-video-b="handleFrameStepVideoB"
            @open-quick-pick="openQuickPickAtTime"
          />
        </div>
      </section>

      <AnnotationQuickPick
        :open="quickPickOpen"
        :x="quickPickX"
        :y="quickPickY"
        :labels="quickPickLabels"
        :frame="quickPickSnapshot?.frame ?? 0"
        :fps="quickPickSnapshot?.fps ?? 30"
        :draw-color="quickPickDrawColor"
        :draw-width="quickPickDrawWidth"
        :allow-drawing="true"
        @select="handleQuickPickSelect"
        @comment="handleQuickPickComment"
        @comment-mode="handleQuickPickCommentMode"
        @draw="handleQuickPickDrawing"
        @draw-mode="handleQuickPickDrawMode"
        @draw-undo="handleQuickPickDrawUndo"
        @draw-color="handleQuickPickDrawColor"
        @draw-width="handleQuickPickDrawWidth"
        @close="closeQuickPick"
      />

      <!-- Sidebar with Calibration and Annotation Panel -->
      <aside
        class="flex min-h-0 w-full flex-1 flex-col overflow-hidden border-t border-gray-200 bg-white dark:border-white/10 dark:bg-gray-900 lg:w-96 lg:min-w-96 lg:max-w-96 lg:flex-none lg:flex-shrink-0 lg:border-l lg:border-t-0"
      >
        <!-- Own watch-coverage hint (informational, never blocks annotating) -->
        <div
          v-if="user && watchHintVisible"
          class="px-4 py-2 text-xs text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-700"
          :title="watchBreakdownTitle"
        >
          You've watched {{ Math.round(ownWatchPercent) }}% of this video
        </div>

        <!-- The bar shows the panel that renders (activeSidebarPanel), so a
             chosen tab that is gone for now (Labels off the Pipeline output
             tab) underlines Annotations rather than nothing; a click is
             stored as the choice. -->
        <SidebarTabs
          v-if="sidebarTabs.length > 1"
          :model-value="activeSidebarPanel"
          :tabs="sidebarTabs"
          :busy="labelsBusy"
          @update:model-value="sidebarTab = $event"
        />

        <!-- Annotation Panel -->
        <div
          v-show="activeSidebarPanel === 'annotations'"
          class="flex-1 overflow-hidden"
        >
          <AnnotationPanel
            v-if="drawingCanvas"
            :annotations="annotations || []"
            :selected-annotation="selectedAnnotation"
            :current-time="currentTime || 0"
            :current-frame="currentFrame || 0"
            :fps="timelineFps"
            :drawing-canvas="drawingCanvas"
            :read-only="(isSharedVideo || isSharedComparison) && !canComment()"
            :can-annotate="canAnnotate"
            :video-id="currentVideoId || ''"
            :loading="annotationsLoading"
            :is-dual-mode="playerMode === 'dual'"
            :drawing-canvas-a="dualVideoPlayer?.drawingCanvasA || null"
            :drawing-canvas-b="dualVideoPlayer?.drawingCanvasB || null"
            :dual-video-player="dualVideoPlayer || null"
            :comment-permissions="commentPermissions || {}"
            :anonymous-session="anonymousSession || null"
            :is-shared-video="isSharedVideo || isSharedComparison"
            :comment-context="getCommentContext()"
            :drawing-canvas-ref="
              (unifiedVideoPlayerRef as any)?.singleDrawingCanvasRef || null
            "
            :drawing-canvas-a-ref="
              (unifiedVideoPlayerRef as any)?.drawingCanvasARef || null
            "
            :drawing-canvas-b-ref="
              (unifiedVideoPlayerRef as any)?.drawingCanvasBRef || null
            "
            :drawing-coordinator="drawingCoordinator"
            :video-a-current-frame="
              dualVideoPlayer?.videoACurrentFrame?.value || 0
            "
            :video-b-current-frame="
              dualVideoPlayer?.videoBCurrentFrame?.value || 0
            "
            :video-a-fps="dualVideoPlayer?.videoAState?.fps || 30"
            :video-b-fps="dualVideoPlayer?.videoBState?.fps || 30"
            @update-annotation="handleUpdateAnnotation"
            @delete-annotation="deleteAnnotation"
            @select-annotation="onAnnotationClick"
            @filter-change="onAnnotationFilterChange"
            @form-show="handleFormShow"
            @form-hide="handleFormHide"
            @pause="handleTimelinePause"
            @create-anonymous-session="handleCreateAnonymousSession"
          />
          <div
            v-else
            class="flex items-center justify-center h-full text-gray-500 dark:text-gray-400"
          >
            <div class="text-center">
              <svg
                class="w-8 h-8 mx-auto mb-2"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 100 4m0-4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 100 4m0-4v2m0-6V4"
                />
              </svg>
              <p class="text-[12px]">
                Initializing annotation panel…
              </p>
            </div>
          </div>
        </div>

        <div
          v-if="sidebarTabs.includes('history')"
          v-show="activeSidebarPanel === 'history'"
          class="flex-1 overflow-hidden"
        >
          <ActivityTimeline
            :target="activityTarget"
            :active="activeSidebarPanel === 'history'"
            @select-annotation="onHistorySelect"
          />
        </div>

        <div
          v-if="sidebarTabs.includes('labels')"
          v-show="activeSidebarPanel === 'labels'"
          class="flex-1 overflow-hidden"
        >
          <LabelsPanel
            :state="pipelineLabels.state.value"
            :labels="pipelineLabels.labels.value"
            :selected-key="selectedLabelKey"
            @select="onLabelSelect"
            @retry="pipelineLabels.retry()"
          />
        </div>
      </aside>
    </main>

    <!-- All Modals -->
    <DashboardModals
      :is-comparison-modal-open="isComparisonModalOpen"
      :is-share-modal-open="isShareModalOpen"
      :is-shared-links-modal-open="isSharedLinksModalOpen"
      :show-auth-prompt="showAuthPrompt"
      :is-changelog-modal-open="isChangelogModalOpen"
      :share-video-id="shareModalProps.videoId || ''"
      :share-comparison-id="shareModalProps.comparisonId"
      :share-type="shareModalProps.shareType"
      :pending-shared-content="pendingSharedContent"
      @close-comparison-modal="layoutStore.closeComparisonModal()"
      @comparison-created="handleComparisonCreated"
      @close-share-modal="layoutStore.closeShareModal()"
      @close-shared-links="closeSharedLinksManagement"
      @auth-sign-in="handleAuthSignIn"
      @auth-continue-read-only="handleAuthContinueReadOnly"
      @close-changelog="isChangelogModalOpen = false"
    />
  </div>
</template>

<style scoped>
/* Calibration lines wrapper - fixed positioning to overlay on video */
.calibration-lines-wrapper {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1000;
}
</style>
