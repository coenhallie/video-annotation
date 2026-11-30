import { afterEach, describe, expect, it } from 'vitest';
import { effectScope, nextTick, ref, type EffectScope } from 'vue';
import { usePipelineExportSize } from '@/composables/usePipelineExportSize';

/** A lookup whose answers the test hands out, one per id asked about. */
function controlledLookup() {
  const asked: string[] = [];
  const pending = new Map<
    string,
    { resolve: (v: { size: number } | null) => void; reject: (e: Error) => void }
  >();
  const lookup = (id: string) =>
    new Promise<{ size: number } | null>((resolve, reject) => {
      asked.push(id);
      pending.set(id, { resolve, reject });
    });
  return { lookup, asked, answer: (id: string) => pending.get(id)! };
}

/** Lets a settled lookup's continuation run. */
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
};

let scope: EffectScope | null = null;
function setup(id: string | null, enabled = true) {
  const pipelineId = ref<string | null>(id);
  const on = ref(enabled);
  const l = controlledLookup();
  scope = effectScope();
  const size = scope.run(() =>
    usePipelineExportSize({ pipelineId, enabled: on, lookup: l.lookup })
  )!;
  return { pipelineId, on, size, ...l };
}

describe('usePipelineExportSize', () => {
  afterEach(() => {
    scope?.stop();
    scope = null;
  });

  it("is the data file's size once the lookup answers, with no replay opened", async () => {
    const s = setup('match-a');
    expect(s.asked).toEqual(['match-a']);
    expect(s.size.value).toBeNull();

    s.answer('match-a').resolve({ size: 2_670_000_000 });
    await settle();
    expect(s.size.value).toBe(2_670_000_000);
  });

  it('stays null for a match without a data file', async () => {
    const s = setup('match-a');
    s.answer('match-a').resolve(null);
    await settle();
    expect(s.size.value).toBeNull();
  });

  it('stays null when the lookup fails', async () => {
    const s = setup('match-a');
    s.answer('match-a').reject(new Error('Storage request failed'));
    await settle();
    expect(s.size.value).toBeNull();
  });

  it('never shows the size of a match the editor has since left', async () => {
    const s = setup('match-a');
    s.pipelineId.value = 'match-b';
    await nextTick();
    expect(s.size.value).toBeNull();

    s.answer('match-b').resolve({ size: 893_000_000 });
    await settle();
    // Match A's answer arrives last, and must not replace B's.
    s.answer('match-a').resolve({ size: 2_670_000_000 });
    await settle();
    expect(s.size.value).toBe(893_000_000);
  });

  it('forgets the size as soon as the editor moves to a video that is not a match', async () => {
    const s = setup('match-a');
    s.answer('match-a').resolve({ size: 2_670_000_000 });
    await settle();

    s.pipelineId.value = null;
    await nextTick();
    expect(s.size.value).toBeNull();
    expect(s.asked).toEqual(['match-a']);
  });

  it('asks nothing while disabled, and asks once it is enabled', async () => {
    const s = setup('match-a', false);
    expect(s.asked).toEqual([]);

    s.on.value = true;
    await nextTick();
    expect(s.asked).toEqual(['match-a']);
  });
});
