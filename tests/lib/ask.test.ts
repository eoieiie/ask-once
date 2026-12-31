import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideAsk, mergeQuestion, whenToShow, type MemoryCandidate, type OpenQuestion } from '../../src/lib/ask.ts';

const d = (over: Partial<MemoryCandidate>): MemoryCandidate => ({ id: 'd1', kind: 'decision', status: 'approved', verdict: 'yes', score: 0.5, approvedAt: '2026-11-29T10:00:00Z', ...over });

test('ASK-01 an approved decision that answers the question is followed without asking', () => {
  assert.deepEqual(decideAsk([d({})]), { action: 'apply', decisionId: 'd1' });
});
test('ASK-01 a high search score alone never skips the question', () => {
  assert.deepEqual(decideAsk([d({ score: 0.99, verdict: 'no' })]), { action: 'ask' });
});
test('ASK-01 a partial answer is shown as a suggestion while asking', () => {
  assert.deepEqual(decideAsk([d({ verdict: 'partly' })]), { action: 'ask_with_suggestion', decisionId: 'd1' });
});
test('ASK-01 an unapproved decision is never followed', () => {
  assert.deepEqual(decideAsk([d({ status: 'candidate' })]), { action: 'ask' });
});
test('ASK-01 when memory is unavailable or the judge failed, ask', () => {
  assert.deepEqual(decideAsk([d({})], false), { action: 'ask' });
  assert.deepEqual(decideAsk([d({ verdict: 'error' })]), { action: 'ask' });
});
test('ASK-06 a superseded decision is ignored and the newest approved one wins', () => {
  const r = decideAsk([d({ id: 'old', status: 'superseded' }), d({ id: 'a', approvedAt: '2026-11-29T09:00:00Z' }), d({ id: 'b', approvedAt: '2026-11-30T09:00:00Z' })]);
  assert.deepEqual(r, { action: 'apply', decisionId: 'b' });
});
test('ASK-02 three agents asking the same decision become one card with three askers', () => {
  let open: OpenQuestion[] = [{ cardId: 'c1', recipient: 'mina', decisionKey: 'signup-email', askedBy: ['agent-a'] }];
  for (const a of ['agent-b', 'agent-c']) {
    const r = mergeQuestion(open, { recipient: 'mina', decisionKey: 'signup-email', askedBy: a });
    assert.equal(r.merged, true);
    open = r.open;
  }
  assert.deepEqual(open[0]!.askedBy, ['agent-a', 'agent-b', 'agent-c']);
});
test('ASK-02 the same question for a different person is not merged', () => {
  const r = mergeQuestion([{ cardId: 'c1', recipient: 'mina', decisionKey: 'k', askedBy: ['a'] }], { recipient: 'joon', decisionKey: 'k', askedBy: 'b' });
  assert.equal(r.merged, false);
});
test('ASK-03 a card due before the next review is shown now, others wait for the review', () => {
  assert.equal(whenToShow('2026-11-30T20:00:00+09:00', '2026-11-30T21:00:00+09:00', '2026-11-30T12:00:00+09:00'), 'now');
  assert.equal(whenToShow('2026-12-02T20:00:00+09:00', '2026-11-30T21:00:00+09:00', '2026-11-30T12:00:00+09:00'), 'next_review');
});
