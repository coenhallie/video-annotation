// @vitest-environment jsdom
//
// A stored match played through the REAL replay, the surface and the REAL
// match tracker: the host's side of the tracker's replay contract (its README,
// "Replay").
//
// Since 0.33.0 the tracker's replay mode follows its live mode's rules: every
// record is taken in once, as a pushed message is, so a stored match shows
// what the live page showed. That holds only while the host keeps its side:
// the stored line read whole, a clock that moves on between two records, the
// 10 s before the record on screen as the lookback, and a seek handed over as
// the tracker reads one. Each test names the part it holds the replay to.
//
// jsdom lays nothing out and has no 2D context, so the tracker draws nothing
// here. What it made of what it was given is read from what it says: its
// `moment` and `flashback` events.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, defineComponent, h, nextTick } from 'vue';
import PipelineOutputSurface from '@/components/PipelineOutputSurface.vue';
import { usePipelineReplay } from '@/composables/usePipelineReplay';
import { playFromLabel } from '@/utils/labelSeek';
import type { RangeFetcher } from '@/lib/pipelineData/jsonlIndex';
import { fetcherFor } from '@/lib/pipelineData/__tests__/taperedFixture';
import {
  DEFAULT_TIMINGS,
  type MatchTrackerInstance,
  type ReplayState,
} from '@coenhallie/match-tracker';

/** What the tracker said: a moment or a replay of an earlier one, starting or ending. */
interface Said {
  event: string;
  /** For a replay of an earlier moment: that moment's record time. */
  of?: number;
}

const { mounted } = vi.hoisted(() => ({
  mounted: [] as Array<{ presented: ReplayState[]; said: Said[] }>,
}));

// The real tracker, with what it is presented recorded on the way in and what
// it says on the way out.
vi.mock('@coenhallie/match-tracker', async (importOriginal) => {
  const real = await importOriginal<typeof import('@coenhallie/match-tracker')>();
  return {
    ...real,
    createMatchTracker: (...args: Parameters<typeof real.createMatchTracker>): MatchTrackerInstance => {
      const tracker = real.createMatchTracker(...args);
      const presented: ReplayState[] = [];
      const said: Said[] = [];
      const present = tracker.present.bind(tracker);
      tracker.present = (state) => {
        presented.push(state);
        present(state);
      };
      tracker.on('moment', ({ moment, phase }) => said.push({ event: `${moment}:${phase}` }));
      tracker.on('flashback', ({ phase, at }) => said.push({ event: `flashback:${phase}`, of: at }));
      mounted.push({ presented, said });
      return tracker;
    },
  };
});

/** The time of the file's first record, its frame number, and the records' spacing: 25 a second. */
const T0 = 1000;
const FIRST_FRAME = 457;
const DT = 0.04;
/** A record's time in the file, and on the replay's clock, by its place in the file. */
const timeOf = (i: number) => Number((T0 + i * DT).toFixed(4));
const clockOf = (i: number) => Number((i * DT).toFixed(4));

/** A human label as the labelling tool writes it into a frame's `state.actions`. */
const human = (type: string, extra: object = {}) => ({
  action_type: type,
  action_origin: 'human',
  uuid: `label-${type}`,
  ...extra,
});

/**
 * A stored match of `count` records.
 *
 * `labels` puts human labels on records, by their place in the file. With
 * `cameraAway`, the lines are the live stream's envelopes, each with the
 * `raw_data` that says whether its frame is valid: invalid from the first
 * place given up to the second, with the pipeline's lookahead counting down to
 * both ends as it does on the stream, up to its 10 s horizon. Without it they
 * are bare frames with no `raw_data`, as older exports are. `sameTimeAsBefore`
 * gives records the timestamp of the one before, as the stream now and then
 * sends two or three frames in a row with one. `width` pads a record to that
 * many bytes.
 */
function matchFile(
  count: number,
  opts: {
    labels?: Record<number, object[]>;
    cameraAway?: [from: number, to: number];
    sameTimeAsBefore?: number[];
    width?: number;
  } = {}
): string {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const t = timeOf(opts.sameTimeAsBefore?.includes(i) ? i - 1 : i);
    const frame: Record<string, unknown> = {
      match_id: 1,
      teams: [
        { team_id: 0, players: [{ track_id: 1, projected_coordinates: { x: -10, y: 0 }, player_number: 9 }], actions: [] },
        { team_id: 1, players: [{ track_id: 2, projected_coordinates: { x: 10, y: 0 }, player_number: 4 }], actions: [] },
      ],
      balls: [{ projected_coordinates: { x: 0, y: 0 } }],
      state: { actions: opts.labels?.[i] ?? [] },
      frame_data: [{ frame_count: FIRST_FRAME + i, frame_uuid: [{ timestamp: t, uuid: 'x' }] }],
    };
    let line: Record<string, unknown> = frame;
    if (opts.cameraAway) {
      const [from, to] = opts.cameraAway;
      const invalid = i >= from && i < to;
      const within = (seconds: number) => (seconds <= 10 ? Number(seconds.toFixed(2)) : null);
      line = {
        uuid: `message-${i}`,
        timestamp: t,
        frame_id: FIRST_FRAME + i,
        match: frame,
        raw_data: {
          source_frame: { frame_state: invalid ? 'invalid' : 'valid' },
          agentic: {
            lookahead: {
              next_invalid_in_s: invalid ? 0 : i < from ? within((from - i) * DT) : null,
              next_valid_in_s: invalid ? within((to - i) * DT) : 0,
              horizon_s: 10,
            },
          },
        },
      };
    }
    if (opts.width) {
      line.pad = '';
      line.pad = 'p'.repeat(Math.max(0, opts.width - JSON.stringify(line).length));
    }
    lines.push(JSON.stringify(line));
  }
  return lines.join('\n');
}

/**
 * A fetcher whose reads can be held in flight, as a network holds them, and
 * let through a round at a time.
 */
function gated(text: string) {
  let holding = false;
  let waiting: Array<() => void> = [];
  const fetcher: RangeFetcher = {
    async head() {
      return { size: text.length, acceptsRanges: true };
    },
    async range(start, end) {
      if (holding) await new Promise<void>((resolve) => waiting.push(resolve));
      return text.slice(start, end + 1);
    },
  };
  return {
    fetcher,
    hold() {
      holding = true;
    },
    get waiting() {
      return waiting.length;
    },
    /** Let the reads in flight land, and what they resolve run. */
    async release() {
      const landing = waiting;
      waiting = [];
      landing.forEach((land) => land());
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    open() {
      holding = false;
      return this.release();
    },
  };
}

/**
 * The replay on a display driven by hand: the replay's own animation frame and
 * the tracker's, which each ask for theirs, run one display frame at a time.
 */
async function stage(fetcher: RangeFetcher, props: { debug?: boolean } = {}) {
  let replayFrame: ((ms: number) => void) | null = null;
  const trackerFrames = new Map<number, (ms: number) => void>();
  let handle = 0;
  vi.stubGlobal('requestAnimationFrame', (run: (ms: number) => void) => {
    trackerFrames.set(++handle, run);
    return handle;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    trackerFrames.delete(id);
  });

  const replay = usePipelineReplay({
    openFetcher: async () => fetcher,
    raf: (run) => {
      replayFrame = run;
      return 1;
    },
    caf: () => {
      replayFrame = null;
    },
  });

  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp(defineComponent({ setup: () => () => h(PipelineOutputSurface, { replay, ...props }) }));
  app.mount(root);

  let ms = 0;
  /** What the tracker said, with the replay's clock as it said it. */
  const heard: Array<Said & { at: number }> = [];
  let taken = 0;

  /**
   * One display frame, `stepMs` after the last: the replay's tick, the surface
   * presenting what it changed, and the tracker's frame taking that in. Reads
   * in flight are not waited for: a display does not wait for the network.
   */
  async function frame(stepMs = 0) {
    ms += stepMs;
    const tick = replayFrame;
    replayFrame = null;
    tick?.(ms);
    await nextTick();
    const due = [...trackerFrames.values()];
    trackerFrames.clear();
    for (const run of due) run(ms);
    const { said } = mounted[mounted.length - 1]!;
    for (; taken < said.length; taken++) heard.push({ ...said[taken]!, at: replay.currentTime.value });
  }

  await replay.load();
  await replay.whenIdle();
  await frame();

  return {
    replay,
    heard,
    /** Every state the surface presented to the tracker, in order. */
    presented: mounted[mounted.length - 1]!.presented,
    frame,
    /**
     * Display frames for `seconds`, `hz` a second, on a network that answers
     * within a frame: the reads a tick starts have landed by the next.
     */
    async run(seconds: number, hz = 60) {
      for (let i = 0; i < Math.round(seconds * hz); i++) {
        await frame(1000 / hz);
        await replay.whenIdle();
      }
    },
    unmount() {
      app.unmount();
      root.remove();
    },
  };
}

/** The events heard, in order, without their times. */
const events = (heard: ReadonlyArray<Said>) => heard.map((said) => said.event);

describe('a stored match on the pipeline surface follows the tracker’s live rules', () => {
  beforeEach(() => {
    // jsdom has no 2D context, and says so on every call unless the canvas
    // package is installed. The tracker takes a null context as nothing to
    // draw on.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockRestore();
    vi.unstubAllGlobals();
    mounted.length = 0;
  });

  // Tracker 0.33.0: "A label on a record the display skipped still plays."
  // Every record between two display frames is taken in, from the lookback, as
  // a live stream's are. Before, only the record on screen was seen.
  it('plays a label on a record the display stepped over', async () => {
    const labelled = 51;
    const s = await stage(fetcherFor(matchFile(300, { labels: { [labelled]: [human('Goal kick', { team_id: 0 })] } })));
    s.replay.play();
    await s.frame();
    // Ten display frames a second over 25 records a second.
    await s.run(3, 10);

    const shown = new Set(s.presented.map((state) => state.record?.frameCount));
    expect(shown.has(FIRST_FRAME + labelled - 1)).toBe(true);
    expect(shown.has(FIRST_FRAME + labelled)).toBe(false);
    expect(events(s.heard)).toEqual(['goalKick:start']);
    s.unmount();
  });

  // The contract: "`time` is to move on from one record to the next. Another
  // record at an unchanged `time` is a seek ... Present on a clock of your
  // own, a video's or the browser's, which moves with every state." The
  // replay's clock is its own: it moves with every display frame, under a
  // record that stays on screen as between two records, and is never a
  // record's `t`.
  it('presents on its own clock, which moves on with every display frame', async () => {
    const s = await stage(fetcherFor(matchFile(300)));
    s.replay.play();
    await s.frame();
    await s.run(3);

    const played = s.presented.filter((state) => state.playing);
    const later = (state: ReplayState, i: number) => i === 0 || state.time > played[i - 1]!.time;
    expect(played.every(later)).toBe(true);
    // 60 display frames a second over 25 records a second: most states bring
    // the record already on screen, with the clock a step on.
    const stayed = played.filter((state, i) => i > 0 && state.record === played[i - 1]!.record);
    expect(stayed.length).toBeGreaterThan(played.length / 2);
    expect(new Set(played.map((state) => state.record?.frameCount)).size).toBeGreaterThan(70);
    s.unmount();
  });

  // The contract: "A stream now and then sends two or three frames in a row
  // with one timestamp, so a host that presents each record at its own `t`
  // seeks on every one of those." The replay shows the last of such frames,
  // at a clock that has moved, and the others reach the tracker in the
  // lookback: nothing here is a seek, so the label on one of them plays.
  it('plays the label of a frame that shares its timestamp with the next, and is never on screen', async () => {
    const labelled = 50;
    const s = await stage(
      fetcherFor(
        matchFile(300, {
          labels: { [labelled]: [human('Goal kick', { team_id: 0 })] },
          sameTimeAsBefore: [labelled + 1],
        })
      )
    );
    s.replay.play();
    await s.frame();
    await s.run(3);

    const played = s.presented.filter((state) => state.playing);
    const shown = new Set(played.map((state) => state.record?.frameCount));
    expect(shown.has(FIRST_FRAME + labelled)).toBe(false);
    expect(shown.has(FIRST_FRAME + labelled + 1)).toBe(true);
    const stoodStill = played.filter(
      (state, i) =>
        i > 0 &&
        state.record?.frameCount !== played[i - 1]!.record?.frameCount &&
        state.time === played[i - 1]!.time
    );
    expect(stoodStill).toEqual([]);
    expect(events(s.heard)).toEqual(['goalKick:start']);
    s.unmount();
  });

  // Tracker 0.33.0: "A goal waits for its scorer, up to 6 s of the replay's
  // clock ... With no scorer by then it plays without." It used to play on its
  // label.
  it('holds a goal for its scorer, on the replay’s clock', async () => {
    const labelled = 50;
    const wait = DEFAULT_TIMINGS['goal.scorerWait'];
    const s = await stage(fetcherFor(matchFile(600, { labels: { [labelled]: [human('Goal', { team_id: 0 })] } })));
    s.replay.play();
    await s.frame();
    await s.run(clockOf(labelled) + wait - 0.1);
    expect(events(s.heard)).toEqual([]);

    await s.run(0.2);
    expect(events(s.heard)).toEqual(['goal:start']);
    expect(s.heard[0]!.at).toBeGreaterThanOrEqual(clockOf(labelled) + wait);
    s.unmount();
  });

  // The contract: "They stop on a pause." The surface presents the pause
  // itself, though the clock stands still in it.
  it('stops a moment when the replay is paused', async () => {
    const labelled = 50;
    const s = await stage(fetcherFor(matchFile(300, { labels: { [labelled]: [human('Goal kick', { team_id: 0 })] } })));
    s.replay.play();
    await s.frame();
    await s.run(clockOf(labelled) + 0.5);
    expect(events(s.heard)).toEqual(['goalKick:start']);

    s.replay.pause();
    await s.frame();
    expect(events(s.heard)).toEqual(['goalKick:start', 'goalKick:end']);
    s.unmount();
  });

  // Tracker 0.33.0: "Replays of earlier moments play while the camera is away
  // for 5 s or more", in replay mode too. Whether a frame is valid is in the
  // stored line's `raw_data`, so this holds only while the line is read whole,
  // by the tracker's own parser, and no state on the way was a seek, which
  // drops the clips kept.
  it('replays an earlier shot on goal while the camera is away', async () => {
    const shot = 100;
    const away: [number, number] = [300, 600];
    const s = await stage(
      fetcherFor(
        matchFile(900, {
          labels: { [shot]: [human('Shot on goal', { team_id: 0 })] },
          cameraAway: away,
        })
      )
    );
    s.replay.play();
    await s.frame();
    await s.run(clockOf(away[0]) - 0.1);
    expect(events(s.heard)).toEqual(['shotOnGoal:start', 'shotOnGoal:end']);

    await s.run(0.3);
    expect(s.heard.at(-1)).toMatchObject({ event: 'flashback:start', of: timeOf(shot) });
    expect(s.heard.at(-1)!.at).toBeGreaterThanOrEqual(clockOf(away[0]));

    // It ends on its own, well before the camera is back.
    await s.run(9);
    expect(s.heard.at(-1)).toMatchObject({ event: 'flashback:end', of: timeOf(shot) });
    expect(s.replay.currentTime.value).toBeLessThan(clockOf(away[1]));
    s.unmount();
  });

  describe('a seek', () => {
    /** A state presented, by the places in the file of its record and of its lookback's ends. */
    const brief = (state: ReplayState) => ({
      time: state.time,
      playing: state.playing,
      record: state.record ? state.record.frameCount - FIRST_FRAME : null,
      lookback: {
        records: state.lookback.length,
        from: state.lookback.length ? state.lookback[0]!.frameCount - FIRST_FRAME : null,
        to: state.lookback.length ? state.lookback.at(-1)!.frameCount - FIRST_FRAME : null,
      },
    });

    // The contract: "A seek waits for its record. A host often moves its clock
    // at once and finds the record there after", and of the lookback: "After a
    // seek a host often has the record first and the 10 s before it a little
    // later ... hand over a new array when your lookback changes under the
    // same record". Records are padded wide here, so the probe that finds the
    // record holds well under a second before it.
    it('reaches the tracker in three steps: the clock, then the record, then the 10 s before it', async () => {
      const gate = gated(matchFile(3000, { width: 4000 }));
      const s = await stage(gate.fetcher);
      const before = s.presented.length;

      gate.hold();
      const seeking = s.replay.seek(60);
      await s.frame();
      expect(gate.waiting).toBeGreaterThan(0);
      for (let rounds = 0; gate.waiting > 0 && rounds < 20; rounds++) {
        await gate.release();
        await s.frame();
      }
      await gate.open();
      await seeking;
      await s.frame();

      const steps = s.presented.slice(before);
      expect(steps.map(brief)).toEqual([
        { time: 60, playing: false, record: 0, lookback: { records: 1, from: 0, to: 0 } },
        { time: 60, playing: false, record: 1500, lookback: { records: 1, from: 1500, to: 1500 } },
        { time: 60, playing: false, record: 1500, lookback: { records: 251, from: 1250, to: 1500 } },
      ]);
      // The same record under a new array, which is how the tracker knows to read it again.
      expect(steps[2]!.record).toBe(steps[1]!.record);
      expect(steps[2]!.lookback).not.toBe(steps[1]!.lookback);
      s.unmount();
    });

    // The contract: "no label of a record before it plays", nor the label on
    // the record a seek lands on. So the Labels tab jumps to before a label
    // and plays into it (playFromLabel).
    it('plays nothing for the label it lands on, and plays it when playback runs into it', async () => {
      const labelled = 250;
      const s = await stage(fetcherFor(matchFile(600, { labels: { [labelled]: [human('Goal kick', { team_id: 0 })] } })));

      await s.replay.seek(clockOf(labelled));
      await s.frame();
      expect(s.replay.currentFrame.value).toBe(FIRST_FRAME + labelled);
      s.replay.play();
      await s.frame();
      await s.run(1);
      expect(events(s.heard)).toEqual([]);

      s.replay.pause();
      await playFromLabel(s.replay, clockOf(labelled), () => {});
      await s.frame();
      await s.run(clockOf(labelled) - s.replay.currentTime.value + 0.1);
      expect(events(s.heard)).toEqual(['goalKick:start']);
      s.unmount();
    });
  });
});
