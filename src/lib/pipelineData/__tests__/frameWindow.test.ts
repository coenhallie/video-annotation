import { describe, it, expect } from 'vitest';
import {
  parseWindow,
  parseWindowAt,
  shouldSwapPipelineTeams,
} from '@/lib/pipelineData/frameWindow';

const DT = 0.04;
const WINDOW_SIZE = 9; // matches the real pipeline's rolling window

/**
 * Build one JSONL record whose `frame_uuid` window ends at `t`, the frame's
 * own timestamp. Older entries are derived by subtracting DT per step, so
 * `t` is always the LAST entry and never the first (once the window is
 * full). This lets each test assert the timestamp it expects to get back,
 * rather than an arithmetic result.
 */
function record(
  frameCount: number,
  t: number,
  extra: object = {},
  windowSize: number = WINDOW_SIZE
) {
  const frame_uuid = Array.from({ length: windowSize }, (_, i) => ({
    timestamp: t - (windowSize - 1 - i) * DT,
    uuid: String.fromCharCode(97 + i),
  }));
  return JSON.stringify({
    match_id: 1,
    pitch_dimensions: { length: 105, width: 68 },
    teams: [{ team_id: 0, players: [], actions: [] }],
    balls: [],
    state: { actions: [] },
    frame_data: [
      {
        frame_count: frameCount,
        frame_uuid,
      },
    ],
    ...extra,
  });
}

const WHOLE = { startsAtBof: true, endsAtEof: true };
const MIDDLE = { startsAtBof: false, endsAtEof: false };

/**
 * One line as the window parser reads it: with the match tracker's own
 * `parseRecord`, so the replay hands the tracker the record the tracker would
 * have made of the same message on the live stream. Null for a line that is
 * no record.
 */
const read = (line: string) => parseWindow(line, WHOLE)[0] ?? null;

describe('a line of the export', () => {
  it('reads frame count and timestamp', () => {
    const r = read(record(457, 1208.44));
    expect(r?.frameCount).toBe(457);
    expect(r?.t).toBeCloseTo(1208.44, 5);
  });

  it('takes the LAST entry of the window, not the first', () => {
    // A full window where every entry is a distinguishable timestamp. If
    // the parser ever regresses to frame_uuid[0], this asserts against the
    // oldest (stale) entry instead of the newest and fails.
    const line = JSON.stringify({
      teams: [],
      frame_data: [
        {
          frame_count: 30426,
          frame_uuid: [
            { timestamp: 2619.529, uuid: 'a' },
            { timestamp: 2619.569, uuid: 'b' },
            { timestamp: 2619.609, uuid: 'c' },
            { timestamp: 2619.848, uuid: 'z' }, // the frame this record describes
          ],
        },
      ],
    });
    const r = read(line);
    expect(r?.t).toBeCloseTo(2619.848, 5);
    expect(r?.t).not.toBeCloseTo(2619.529, 5);
  });

  it('takes the last entry even when the window is only partially filled', () => {
    // At the start of a run the window hasn't reached its full ~9 entries
    // yet. The old first-entry reasoning assumed a constant offset that
    // only holds once the window is full; a partial window is exactly
    // where it breaks. The last entry is still the frame's own timestamp.
    const twoEntries = record(2, 10.08, {}, 2);
    expect(read(twoEntries)?.t).toBeCloseTo(10.08, 5);

    const oneEntry = record(1, 10.0, {}, 1);
    expect(read(oneEntry)?.t).toBeCloseTo(10.0, 5);
  });

  it('unwraps a { match: ... } envelope', () => {
    const wrapped = JSON.stringify({ match: JSON.parse(record(12, 5)) });
    expect(read(wrapped)?.frameCount).toBe(12);
  });

  it('drops frame_uuid from the retained frame but keeps frame_count', () => {
    const r = read(record(9, 1));
    expect(r?.frame.frame_data?.[0]).toEqual({ frame_count: 9 });
  });

  it('is no record when the JSON is malformed', () => {
    expect(read('{ not json')).toBeNull();
  });

  it('is no record without frame_data', () => {
    expect(read(JSON.stringify({ teams: [] }))).toBeNull();
  });

  it('is no record when frame_uuid is missing', () => {
    const line = JSON.stringify({
      teams: [],
      frame_data: [{ frame_count: 1 }],
    });
    expect(read(line)).toBeNull();
  });

  it('is no record when frame_uuid is empty', () => {
    const line = JSON.stringify({
      teams: [],
      frame_data: [{ frame_count: 1, frame_uuid: [] }],
    });
    expect(read(line)).toBeNull();
  });

  // The tracker's parser draws no frame without its teams, so the replay has
  // no record of one either: the index and the label scan skip the line alike.
  it('is no record without teams', () => {
    const { teams: _teams, ...rest } = JSON.parse(record(1, 10));
    expect(read(JSON.stringify(rest))).toBeNull();
  });
});

/**
 * What the pipeline says beside the frame, in the message's `raw_data`:
 * whether the camera could see the match for it, and the names the labeller
 * gave. The tracker holds an invalid frame on the last valid one's positions
 * and names a carded player from here, in replay as on the live stream, so a
 * stored line has to be read whole.
 */
describe('a stored line read whole', () => {
  const RAW_DATA = {
    source_frame: { frame_state: 'invalid' },
    agentic: { lookahead: { next_invalid_in_s: 0, next_valid_in_s: 3.2, horizon_s: 10 } },
    labels: {
      human_label: {
        uuid: 'label-1',
        frame_match: 'current',
        action_name: 'Player yellow card',
        obj: 'player',
        items: { is_home: 1, team_id: 807, team_name: 'Ajax', player_name: 'Lando Fring', number: 9 },
      },
    },
  };
  /** The label's own entry in the frame, which carries no name. */
  const CARD = {
    action_type: 'Player yellow card',
    action_origin: 'human',
    uuid: 'label-1',
    team_id: 807,
    player_number: 9,
  };
  const frame = () => JSON.parse(record(457, 1208.44, { state: { actions: [CARD] } }));

  const VALIDITY = { invalid: true, nextInvalidInS: 0, nextValidInS: 3.2, horizonS: 10 };
  const NAMED = { ...CARD, player_name: 'Lando Fring', team_name: 'Ajax', is_home: 1 };

  it('reads the validity and the labeller’s names from an envelope line with raw_data', () => {
    const line = JSON.stringify({
      uuid: 'm-1',
      timestamp: 1208.44,
      frame_id: 457,
      match: frame(),
      raw_data: RAW_DATA,
    });
    const r = read(line);
    expect(r?.frameCount).toBe(457);
    expect(r?.validity).toEqual(VALIDITY);
    expect(r?.frame.state?.actions).toEqual([NAMED]);
  });

  it('reads the same from a bare line with raw_data at its top level', () => {
    const line = JSON.stringify({ ...frame(), raw_data: RAW_DATA });
    const r = read(line);
    expect(r?.frameCount).toBe(457);
    expect(r?.validity).toEqual(VALIDITY);
    expect(r?.frame.state?.actions).toEqual([NAMED]);
  });

  // 2 to 9 kB a record, and the replay holds minutes of records.
  it('keeps raw_data out of the frame of a bare line', () => {
    const r = read(JSON.stringify({ ...frame(), raw_data: RAW_DATA }));
    expect(r?.frameCount).toBe(457);
    expect(r?.frame).not.toHaveProperty('raw_data');
  });

  it('says nothing of validity for a line without raw_data, as older exports are', () => {
    const r = read(record(457, 1208.44));
    expect(r).not.toBeNull();
    expect(r).not.toHaveProperty('validity');
  });
});

describe('parseWindow', () => {
  it('keeps every record of a whole file', () => {
    const text = [record(1, 10), record(2, 10.04), record(3, 10.08)].join('\n');
    expect(parseWindow(text, WHOLE).map((r) => r.frameCount)).toEqual([1, 2, 3]);
  });

  it('keeps the final record when the range ends at EOF without a newline', () => {
    const text = [record(1, 10), record(2, 10.04)].join('\n');
    expect(parseWindow(text, WHOLE).map((r) => r.frameCount)).toEqual([1, 2]);
  });

  it('keeps the final record when the range ends at EOF with a trailing newline', () => {
    const text = [record(1, 10), record(2, 10.04)].join('\n') + '\n';
    expect(parseWindow(text, WHOLE).map((r) => r.frameCount)).toEqual([1, 2]);
  });

  it('discards both partial fragments of a mid-file range', () => {
    const text = 'ount": 99}]}\n' + record(2, 10.04) + '\n' + '{"match_id": 1, "fra';
    expect(parseWindow(text, MIDDLE).map((r) => r.frameCount)).toEqual([2]);
  });

  it('keeps the first record when the range starts at BOF', () => {
    const text = record(1, 10) + '\n' + record(2, 10.04) + '\n{"partial';
    const opts = { startsAtBof: true, endsAtEof: false };
    expect(parseWindow(text, opts).map((r) => r.frameCount)).toEqual([1, 2]);
  });

  it('skips a malformed line without dropping its neighbours', () => {
    const text = [record(1, 10), '{ broken', record(3, 10.08)].join('\n');
    expect(parseWindow(text, WHOLE).map((r) => r.frameCount)).toEqual([1, 3]);
  });

  it('handles CRLF line endings', () => {
    const text = [record(1, 10), record(2, 10.04)].join('\r\n');
    expect(parseWindow(text, WHOLE).map((r) => r.frameCount)).toEqual([1, 2]);
  });

  it('returns an empty array for a range holding no complete record', () => {
    expect(parseWindow('no newline here at all', MIDDLE)).toEqual([]);
  });
});

describe('parseWindowAt', () => {
  it('reports where each record starts, past a malformed line', () => {
    const lead = 'ount": 99}]}\n';
    const a = record(1, 10);
    const b = record(3, 10.08);
    const text = lead + a + '\n{ broken\n' + b + '\n{"match_id": 1, "fra';
    const { records, offsets } = parseWindowAt(text, MIDDLE);
    expect(records.map((r) => r.frameCount)).toEqual([1, 3]);
    expect(offsets).toEqual([lead.length, text.indexOf(b)]);
  });

  it('reports where the record the range cut off starts', () => {
    const text = 'ount": 99}]}\n' + record(2, 10.04) + '\n{"match_id": 1, "fra';
    expect(parseWindowAt(text, MIDDLE).next).toBe(text.lastIndexOf('\n') + 1);
  });

  it('reports the end of the text as next when the range reaches EOF', () => {
    const text = [record(1, 10), record(2, 10.04)].join('\n') + '\n';
    expect(parseWindowAt(text, WHOLE).next).toBe(text.length);
  });
});

describe('swapTeams option', () => {
  const twoTeamLine = (extraTeams: [object?, object?] = []) =>
    record(10, 100.04, {
      teams: [
        { team_id: -1, players: [{ track_id: 99, team_id: -1 }], actions: [] },
        {
          team_id: 0,
          color_name: 'Black',
          players: [{ track_id: 1, team_id: 0, player_number: 8 }],
          actions: [],
          ...extraTeams[0],
        },
        {
          team_id: 1,
          color_name: 'Red',
          players: [{ track_id: 2, team_id: 1, player_number: 41 }],
          actions: [],
          ...extraTeams[1],
        },
      ],
    });

  it('swaps team_id 0 and 1 (and their players) when teams lack is_home', () => {
    const [r] = parseWindow(twoTeamLine(), { ...WHOLE, swapTeams: true });
    const byColor = new Map(
      (r?.frame.teams ?? []).map((t) => [
        (t as { color_name?: string }).color_name ?? 'ref',
        t,
      ])
    );
    expect(byColor.get('ref')?.team_id).toBe(-1);
    expect(byColor.get('Black')?.team_id).toBe(1);
    expect(byColor.get('Black')?.players?.[0]).toMatchObject({ track_id: 1, team_id: 1 });
    expect(byColor.get('Red')?.team_id).toBe(0);
    expect(byColor.get('Red')?.players?.[0]).toMatchObject({ track_id: 2, team_id: 0 });
  });

  it('does not double-swap when parseRecord already normalized explicit teams[].is_home', () => {
    const line = twoTeamLine([{ is_home: false }, { is_home: true }]);
    const [r] = parseWindow(line, { ...WHOLE, swapTeams: true });
    const byColor = new Map(
      (r?.frame.teams ?? []).map((t) => [
        (t as { color_name?: string }).color_name ?? 'ref',
        t,
      ])
    );
    expect(byColor.get('Red')?.team_id).toBe(0);
    expect(byColor.get('Black')?.team_id).toBe(1);
  });

  it('leaves records unchanged when swapTeams is omitted or false', () => {
    const [r] = parseWindow(twoTeamLine(), { ...WHOLE, swapTeams: false });
    const byColor = new Map(
      (r?.frame.teams ?? []).map((t) => [
        (t as { color_name?: string }).color_name ?? 'ref',
        t,
      ])
    );
    expect(byColor.get('Black')?.team_id).toBe(0);
    expect(byColor.get('Red')?.team_id).toBe(1);
  });

  it('reads metadata.swapPipelineTeams safely', () => {
    expect(shouldSwapPipelineTeams({ swapPipelineTeams: true })).toBe(true);
    expect(shouldSwapPipelineTeams({ swapPipelineTeams: false })).toBe(false);
    expect(shouldSwapPipelineTeams({})).toBe(false);
    expect(shouldSwapPipelineTeams(null)).toBe(false);
    expect(shouldSwapPipelineTeams(undefined)).toBe(false);
  });
});
