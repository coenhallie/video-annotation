import { describe, it, expect, vi } from 'vitest';
import { scanExport, type ScanSource } from '../scanExport';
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

  it('takes firstT from the first line readRecord accepts', async () => {
    const { source } = sourceFor(['{"not":"a record"}', ...LINES].join('\n'));
    await expect(scanExport(source)).resolves.toEqual(EXPECTED);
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
