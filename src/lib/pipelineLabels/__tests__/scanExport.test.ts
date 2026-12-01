import { describe, it, expect, vi } from 'vitest';
import { scanExport, type ScanSource } from '../scanExport';
import { buildIndex } from '../../pipelineData/jsonlIndex';
import { fetcherFor } from '../../pipelineData/__tests__/taperedFixture';
import { human, labelLine } from './labelFixture';

const encoder = new TextEncoder();

/**
 * A source serving `text` from any byte, in chunks of `chunk` bytes. When
 * `breakAfter` is set, the stream of each open listed in `breakOn` errors once
 * that many bytes of it have been served.
 */
function sourceFor(
  text: string,
  opts: { chunk?: number; breakAfter?: number; breakOn?: number[] } = {}
) {
  const bytes = encoder.encode(text);
  const opens: Array<[number, boolean]> = [];
  const source: ScanSource = {
    open: vi.fn(async (fromByte: number, retry: boolean) => {
      const openIndex = opens.length;
      opens.push([fromByte, retry]);
      const breaks = opts.breakOn?.includes(openIndex) ?? false;
      let at = fromByte;
      let served = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (breaks && opts.breakAfter !== undefined && served >= opts.breakAfter) {
            controller.error(new Error('connection reset'));
            return;
          }
          if (at >= bytes.length) {
            controller.close();
            return;
          }
          let size = opts.chunk ?? bytes.length;
          if (breaks && opts.breakAfter !== undefined) {
            size = Math.min(size, opts.breakAfter - served);
          }
          const piece = bytes.slice(at, at + size);
          at += piece.length;
          served += piece.length;
          controller.enqueue(piece);
        },
      });
    }),
  };
  return { source, opens };
}

const LINES = [
  labelLine({ frameCount: 457, t: 1208.4 }),
  labelLine({ frameCount: 458, t: 1208.44 }),
  labelLine({ frameCount: 459, t: 1208.48, teamActions: [human('Goal')] }),
  labelLine({ frameCount: 460, t: 1212.0, actions: [human('Corner')] }),
  labelLine({ frameCount: 461, t: 1212.04 }),
  labelLine({ frameCount: 462, t: 1213.0, actions: [{ action_type: 'Throw in', action_origin: 'ai' }] }),
];
const FILE = LINES.join('\n') + '\n';

const EXPECTED = {
  firstT: 1208.4,
  labels: [{ t: 1212.0, frameCount: 460, action: human('Corner') }],
};

describe('scanExport', () => {
  it('finds the labels and the first record time', async () => {
    const { source } = sourceFor(FILE);
    await expect(scanExport(source)).resolves.toEqual(EXPECTED);
  });

  it('gives the same result whatever the chunk size', async () => {
    for (const chunk of [1, 7, 4096]) {
      const { source } = sourceFor(FILE, { chunk });
      await expect(scanExport(source)).resolves.toEqual(EXPECTED);
    }
  });

  it('takes firstT from the first line that is a record', async () => {
    const { source } = sourceFor(['{"not":"a record"}', ...LINES].join('\n'));
    await expect(scanExport(source)).resolves.toEqual(EXPECTED);
  });

  // A label's time on the replay's clock is `t - firstT`, so the scan and the
  // replay's index have to agree on which line is the first record. A frame
  // without teams is one the tracker's parser does not take.
  it('starts its clock at the record the replay’s index starts at', async () => {
    const { teams: _teams, ...noTeams } = JSON.parse(labelLine({ frameCount: 456, t: 1200 }));
    const text = [JSON.stringify(noTeams), ...LINES].join('\n') + '\n';
    const index = await buildIndex(fetcherFor(text));
    const { source } = sourceFor(text);
    const scan = await scanExport(source);
    expect(scan.firstT).toBe(1208.4);
    expect(index.first.t).toBe(1208.4);
  });

  // The labelling tool's names reach the export only in the message's
  // `raw_data`, never in the label's own entry in `state.actions`.
  describe('a label on a line that carries raw_data', () => {
    const CARD = human('Player yellow card', { uuid: 'label-1', team_id: 807, player_number: 9 });
    const RAW_DATA = {
      source_frame: { frame_state: 'valid' },
      labels: {
        // Every record names the last label before it: "human" is on every line.
        last_human_label: { uuid: 'label-0', age_s: 12.5 },
        human_label: {
          uuid: 'label-1',
          frame_match: 'current',
          action_name: 'Player yellow card',
          obj: 'player',
          items: { is_home: 1, team_id: 807, team_name: 'Ajax', player_name: 'Lando Fring', number: 9 },
        },
      },
    };
    const NAMED = {
      action_type: 'Player yellow card',
      action_origin: 'human',
      uuid: 'label-1',
      team_id: 807,
      player_number: 9,
      player_name: 'Lando Fring',
      team_name: 'Ajax',
      is_home: 1,
    };

    it.each([
      ['in the stream’s envelope', true],
      ['at the top level of a bare line', false],
    ])('is stored with the names the labeller gave, raw_data %s', async (_where, envelope) => {
      const file = [
        labelLine({ frameCount: 457, t: 1208.4, envelope }),
        labelLine({ frameCount: 458, t: 1210, actions: [CARD], rawData: RAW_DATA, envelope }),
        labelLine({ frameCount: 459, t: 1210.04, envelope }),
      ].join('\n');
      const { source } = sourceFor(file);
      await expect(scanExport(source)).resolves.toEqual({
        firstT: 1208.4,
        labels: [{ t: 1210, frameCount: 458, action: NAMED }],
      });
    });
  });

  it('reads a last line with no trailing newline', async () => {
    const last = labelLine({ frameCount: 463, t: 1214.0, actions: [human('Foul')] });
    const { source } = sourceFor(LINES.join('\n') + '\n' + last);
    const result = await scanExport(source);
    expect(result.labels.map((l) => l.action.action_type)).toEqual(['Corner', 'Foul']);
  });

  it('resumes from the start of the broken line after a stream error', async () => {
    const breakAfter = 300;
    const { source, opens } = sourceFor(FILE, { chunk: 64, breakAfter, breakOn: [0] });
    await expect(scanExport(source)).resolves.toEqual(EXPECTED);

    // The line the break fell in starts at the last newline before byte 300.
    const brokenLineStart = FILE.lastIndexOf('\n', breakAfter - 1) + 1;
    expect(opens).toEqual([
      [0, false],
      [brokenLineStart, true],
    ]);
  });

  it('gives up after maxRetries errors', async () => {
    const { source, opens } = sourceFor(FILE, {
      chunk: 64,
      breakAfter: 10,
      breakOn: [0, 1, 2, 3, 4, 5, 6, 7],
    });
    await expect(scanExport(source)).rejects.toThrow('connection reset');
    expect(opens).toHaveLength(1 + 5);
  });

  it('rejects a file with no records', async () => {
    const { source } = sourceFor('{"not":"a record"}\n\n');
    await expect(scanExport(source)).rejects.toThrow('Pipeline data file holds no records');
  });
});
