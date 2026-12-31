import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleCandidate, approveRule, rulesForRecipient, constraintsFor, classifyRepeat, supersede, cardFollowsRule } from '../../src/lib/feedback.ts';
import { checkCard } from '../../src/lib/card.ts';
import { validCard } from './fixtures.ts';

const mina = { id: 'mina', kind: 'human' as const };
const T = '2026-12-02T10:00:00+09:00';
const threeOptions = validCard({ options: [
  { id: 'a', label: 'A', consequence: 'x' }, { id: 'b', label: 'B', consequence: 'y' }, { id: 'c', label: 'C', consequence: 'z' },
], recommendation: { optionId: 'a', reason: 'r' } });

test('FEED-03 a rule candidate is not used before the person approves it', () => {
  const cand = ruleCandidate({ id: 'r1', person: 'mina', cause: 'too_many_options', failureId: 'f1', maxOptions: 2 });
  assert.equal(cand.status, 'candidate');
  assert.deepEqual(rulesForRecipient([cand], 'mina'), []);
});
test('FEED-03 an agent cannot approve a question rule', () => {
  const cand = ruleCandidate({ id: 'r1', person: 'mina', cause: 'no_reason', failureId: 'f1' });
  assert.throws(() => approveRule(cand, { id: 'agent-ops', kind: 'agent' }, T));
});
test('FEED-03 a personal rule is approved only by its own person', () => {
  const cand = ruleCandidate({ id: 'r1', person: 'mina', cause: 'no_reason', failureId: 'f1' });
  assert.throws(() => approveRule(cand, { id: 'joon', kind: 'human' }, T));
  assert.equal(approveRule(cand, mina, T, 'Always give one reason.').text, 'Always give one reason.');
});
test('FEED-03 editing the sentence edits the words every question is checked for', () => {
  const cand = { ...ruleCandidate({ id: 'r1', person: 'mina', cause: 'unfamiliar_words', failureId: 'f1', words: ['canary', 'p95'] }), text: 'Use plain words. I do not know canary or p95.' };
  const words = (text?: string) => approveRule(cand, mina, T, text).constraint.unfamiliarWords;
  assert.deepEqual(words(), ['canary', 'p95']);
  assert.deepEqual(words('Use plain words. I do not know canary, p95 or blast radius.'), ['canary', 'p95', 'blast radius']);
  assert.deepEqual(words("Plain words, please. I don't know p95 or \"TTL\". Thanks!"), ['p95', 'ttl']);
  assert.deepEqual(words('Write it for someone who never ran a server.'), ['canary', 'p95'], 'a sentence that names no words keeps the ones it came from');
});

test('FEED-04 an approved rule changes how cards to that person are checked', () => {
  const r = approveRule(ruleCandidate({ id: 'r1', person: 'mina', cause: 'too_many_options', failureId: 'f1', maxOptions: 2 }), mina, T);
  assert.ok(checkCard(threeOptions, constraintsFor([r], 'mina')).some((p) => p.code === 'too-many-options'));
});
test('FEED-06 Mina\'s personal rule does not shape Joon\'s cards, a team rule shapes both', () => {
  const personal = approveRule(ruleCandidate({ id: 'r1', person: 'mina', cause: 'too_many_options', failureId: 'f1', maxOptions: 2 }), mina, T);
  assert.deepEqual(checkCard({ ...threeOptions, recipient: 'joon' }, constraintsFor([personal], 'joon')), []);
  const team = approveRule(ruleCandidate({ id: 'r2', person: 'mina', cause: 'unfamiliar_words', failureId: 'f2', words: ['MCP'] }), mina, T, undefined, 'team');
  const card = validCard({ recipient: 'joon', situation: 'Pick the MCP endpoint.' });
  assert.ok(checkCard(card, constraintsFor([personal, team], 'joon')).some((p) => p.code === 'unfamiliar-word'));
});
test('FEED-05 a repeat failure is split into "rule not found" and "found but not followed"', () => {
  const r = approveRule(ruleCandidate({ id: 'r1', person: 'mina', cause: 'consequences_hidden', failureId: 'f1' }), mina, T);
  assert.deepEqual(classifyRepeat(validCard(), 'consequences_hidden', []), { kind: 'first' });
  assert.deepEqual(classifyRepeat(validCard({ retrievedRuleIds: [] }), 'consequences_hidden', [r]), { kind: 'repeat_not_found', ruleId: 'r1' });
  assert.deepEqual(classifyRepeat(validCard({ retrievedRuleIds: ['r1'] }), 'consequences_hidden', [r]), { kind: 'repeat_not_followed', ruleId: 'r1' });
});
test('ASK-06 a newer rule for the same person and cause supersedes the older one, which is kept', () => {
  const old = approveRule(ruleCandidate({ id: 'r1', person: 'mina', cause: 'too_many_options', failureId: 'f1', maxOptions: 3 }), mina, T);
  const neu = approveRule(ruleCandidate({ id: 'r2', person: 'mina', cause: 'too_many_options', failureId: 'f2', maxOptions: 2 }), mina, '2026-12-05T10:00:00+09:00');
  const all = supersede([old], neu);
  assert.equal(all.find((r) => r.id === 'r1')?.status, 'superseded');
  assert.equal(all.find((r) => r.id === 'r2')?.supersedes, 'r1');
  assert.deepEqual(rulesForRecipient(all, 'mina').map((r) => r.id), ['r2']);
});
test('FEED-04 a card follows a rule only if it passes the rule and says it applied it', () => {
  const r = approveRule(ruleCandidate({ id: 'r1', person: 'mina', cause: 'too_many_options', failureId: 'f1', maxOptions: 2 }), mina, T);
  assert.equal(cardFollowsRule(validCard({ appliedRuleIds: ['r1'] }), r), true);
  assert.equal(cardFollowsRule(validCard({ appliedRuleIds: [] }), r), false);
  assert.equal(cardFollowsRule({ ...threeOptions, appliedRuleIds: ['r1'] }, r), false);
});
