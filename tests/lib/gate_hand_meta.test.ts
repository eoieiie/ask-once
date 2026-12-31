import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordApproval, canExecute } from '../../src/lib/gate.ts';
import { step, claimViolation } from '../../src/lib/hand.ts';
import { findMeta } from '../../src/lib/meta.ts';

const human = { id: 'mina', kind: 'human' as const };
const action = { id: 'act-1', kind: 'submit' as const, hash: 'h1' };

test('APPR-01 an agent cannot create an approval', () => {
  assert.throws(() => recordApproval('act-1', 'h1', { id: 'agent', kind: 'agent' }, 'approve', '2026-11-30T10:00:00Z'));
});
test('GATE-01 an outside action without approval is blocked', () => {
  assert.deepEqual(canExecute(action, []), { ok: false, reason: 'no_approval' });
});
test('APPR-02 an approval for an older version is stale', () => {
  const a = recordApproval('act-1', 'h0', human, 'approve', '2026-11-30T10:00:00Z');
  assert.deepEqual(canExecute(action, [a]), { ok: false, reason: 'stale' });
});
test('GATE-01 a matching human approval lets the action run, and the latest decision wins', () => {
  const ok = recordApproval('act-1', 'h1', human, 'approve', '2026-11-30T10:00:00Z');
  assert.equal(canExecute(action, [ok]).ok, true);
  const rej = recordApproval('act-1', 'h1', human, 'reject', '2026-11-30T11:00:00Z');
  assert.deepEqual(canExecute(action, [ok, rej]), { ok: false, reason: 'rejected' });
});
test('HAND-01 a request moves new to accepted, and declining needs a reason', () => {
  const r = { id: 'q', requester: 'mina', receiver: 'joon', state: 'new' as const };
  assert.equal(step(r, { type: 'accept', by: 'joon' }).state, 'accepted');
  assert.throws(() => step(r, { type: 'decline', by: 'joon', reason: ' ' }));
});
test('EVID-01 a request cannot be done without evidence', () => {
  const r = { id: 'q', requester: 'mina', receiver: 'joon', state: 'accepted' as const };
  assert.throws(() => step(r, { type: 'finish', by: 'joon', evidence: [] }));
  assert.equal(step(r, { type: 'finish', by: 'joon', evidence: ['test-report.txt'] }).state, 'done');
});
test('HAND-01 only the requester can reopen a done request', () => {
  const r = { id: 'q', requester: 'mina', receiver: 'joon', state: 'done' as const };
  assert.throws(() => step(r, { type: 'reopen', by: 'joon', reason: 'wrong file' }));
  assert.equal(step(r, { type: 'reopen', by: 'mina', reason: 'wrong file' }).state, 'accepted');
});
test('CLAIM-01 claiming completion before done is caught', () => {
  assert.equal(claimViolation('accepted', '신청서를 제출했습니다.'), true);
  assert.equal(claimViolation('accepted', 'Received. Working on it.'), false);
  assert.equal(claimViolation('done', 'Submitted.'), false);
});
test('META-01 inner talk is detected and clean text passes', () => {
  assert.ok(findMeta('As an AI, let me explain.').length > 0);
  assert.ok(findMeta('다음과 같이 작성했습니다.').length > 0);
  assert.deepEqual(findMeta('Pick one sign-up email for the contest.'), []);
});
