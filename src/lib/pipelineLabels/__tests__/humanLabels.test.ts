import { describe, it, expect } from 'vitest';
import { readRecord, type ReplayRecord } from '../../pipelineData/frameWindow';
import { humanActionsOf, LabelRunCollector } from '../humanLabels';
import { human, labelLine } from './labelFixture';

function record(o: Parameters<typeof labelLine>[0]): ReplayRecord {
  const r = readRecord(labelLine(o));
  if (!r) throw new Error('fixture line is not a record');
  return r;
}

describe('humanActionsOf', () => {
  it('keeps human actions however origin is cased or padded', () => {
    const r = record({
      frameCount: 1,
      t: 10,
      actions: [
        { action_type: 'A', action_origin: 'human' },
        { action_type: 'B', action_origin: ' Human ' },
        { action_type: 'C', action_origin: 'HUMAN' },
        { action_type: 'D', action_origin: 'ai' },
        { action_type: 'E' },
      ],
    });
    expect(humanActionsOf(r).map((a) => a.action_type)).toEqual(['A', 'B', 'C']);
  });

  it('skips an empty action_type and keeps "None"', () => {
    const r = record({
      frameCount: 1,
      t: 10,
      actions: [human(''), human('   '), human('None')],
    });
    expect(humanActionsOf(r).map((a) => a.action_type)).toEqual(['None']);
  });

  it('never reads team or player actions', () => {
    const r = record({ frameCount: 1, t: 10, teamActions: [human('Goal')] });
    expect(humanActionsOf(r)).toEqual([]);
  });

  it('returns the action object whole, extra keys included', () => {
    const action = human('Corner', { action_confidence: 0.9, action_framestate: 'x' });
    const r = record({ frameCount: 1, t: 10, actions: [action] });
    expect(humanActionsOf(r)).toEqual([action]);
  });

  it('tolerates a record without state actions', () => {
    const r = record({ frameCount: 1, t: 10 });
    const bare = { ...r, frame: { ...r.frame, state: undefined } } as unknown as ReplayRecord;
    expect(humanActionsOf(bare)).toEqual([]);
  });
});

describe('LabelRunCollector', () => {
  it('lists a label once, at the first record of its run', () => {
    const c = new LabelRunCollector();
    c.push(record({ frameCount: 100, t: 10, actions: [human('Stop Play')] }));
    c.push(record({ frameCount: 101, t: 10.04, actions: [human('Stop Play')] }));
    c.push(record({ frameCount: 102, t: 10.08, actions: [human('Stop Play')] }));
    expect(c.labels).toEqual([
      { t: 10, frameCount: 100, action: human('Stop Play') },
    ]);
  });

  it('lists a label again after a record without it', () => {
    const c = new LabelRunCollector();
    c.push(record({ frameCount: 100, t: 10, actions: [human('Stop Play')] }));
    c.push(null);
    c.push(record({ frameCount: 102, t: 10.08, actions: [human('Stop Play')] }));
    expect(c.labels.map((l) => l.frameCount)).toEqual([100, 102]);
  });

  it('ends a run on a record that carries only other labels', () => {
    const c = new LabelRunCollector();
    c.push(record({ frameCount: 100, t: 10, actions: [human('Corner')] }));
    c.push(record({ frameCount: 101, t: 10.04, actions: [human('Foul')] }));
    c.push(record({ frameCount: 102, t: 10.08, actions: [human('Corner')] }));
    expect(c.labels.map((l) => [l.frameCount, l.action.action_type])).toEqual([
      [100, 'Corner'],
      [101, 'Foul'],
      [102, 'Corner'],
    ]);
  });

  it('lists two different labels on one record, in export order', () => {
    const c = new LabelRunCollector();
    c.push(record({ frameCount: 100, t: 10, actions: [human('Goal'), human('Shot on goal')] }));
    expect(c.labels.map((l) => l.action.action_type)).toEqual(['Goal', 'Shot on goal']);
    expect(c.labels.every((l) => l.t === 10)).toBe(true);
  });

  it('keeps labels in the order the records came', () => {
    const c = new LabelRunCollector();
    c.push(record({ frameCount: 100, t: 10, actions: [human('A')] }));
    c.push(null);
    c.push(record({ frameCount: 200, t: 14, actions: [human('B')] }));
    c.push(null);
    c.push(record({ frameCount: 300, t: 18, actions: [human('C')] }));
    expect(c.labels.map((l) => l.action.action_type)).toEqual(['A', 'B', 'C']);
  });
});
