import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCard, mergeConstraints, DEFAULT_CONSTRAINTS } from '../../src/lib/card.ts';
import { validCard } from './fixtures.ts';

const codes = (c: ReturnType<typeof checkCard>) => c.map((p) => p.code);

test('FORM-01 a complete card passes the checker', () => {
  assert.deepEqual(checkCard(validCard()), []);
});
test('FORM-02 a card with an empty situation is sent back', () => {
  assert.ok(codes(checkCard(validCard({ situation: '  ' }))).includes('situation-empty'));
});
test('FORM-02 a situation must be one line', () => {
  assert.ok(codes(checkCard(validCard({ situation: 'Line one\nline two' }))).includes('situation-not-one-line'));
});
test('FORM-02 every option must say what changes', () => {
  const card = validCard({ options: [{ id: 'a', label: 'A', consequence: '' }, { id: 'b', label: 'B', consequence: 'x' }], recommendation: { optionId: 'a', reason: 'r' } });
  assert.ok(codes(checkCard(card)).includes('option-consequence-empty'));
});
test('FORM-02 the recommendation must be one of the options and have a reason', () => {
  const p = codes(checkCard(validCard({ recommendation: { optionId: 'nope', reason: '' } })));
  assert.ok(p.includes('recommendation-not-an-option'));
  assert.ok(p.includes('recommendation-reason-empty'));
});
test('FORM-02 an invalid deadline and a missing blocked-if-late line are sent back', () => {
  const p = codes(checkCard(validCard({ deadline: 'tomorrow', blockedIfLate: '' })));
  assert.ok(p.includes('deadline-invalid'));
  assert.ok(p.includes('blocked-if-late-empty'));
});
test('FORM-02 more options than the person allows are sent back', () => {
  const three = validCard({ options: [
    { id: 'a', label: 'A', consequence: 'x' }, { id: 'b', label: 'B', consequence: 'y' }, { id: 'c', label: 'C', consequence: 'z' },
  ], recommendation: { optionId: 'a', reason: 'r' } });
  assert.deepEqual(checkCard(three), []);
  assert.ok(codes(checkCard(three, { ...DEFAULT_CONSTRAINTS, maxOptions: 2 })).includes('too-many-options'));
});
test('FORM-03 links without a summary are sent back', () => {
  const p = checkCard(validCard({ context: { summary: '', links: ['https://example.com/doc'] } }));
  assert.deepEqual(p.map((x) => x.rule), ['FORM-03']);
});
test('FORM-02 words the person did not understand before are flagged', () => {
  const card = validCard({ situation: 'Pick the MCP endpoint for the datapack.' });
  const p = checkCard(card, { ...DEFAULT_CONSTRAINTS, unfamiliarWords: ['MCP', 'datapack'] });
  assert.deepEqual(p.filter((x) => x.code === 'unfamiliar-word').map((x) => x.detail), ['MCP', 'datapack']);
});
test('FORM-02 the strictest constraint wins when rules are merged', () => {
  const c = mergeConstraints(DEFAULT_CONSTRAINTS, [{ maxOptions: 2 }, { maxOptions: 4, unfamiliarWords: ['MCP'] }]);
  assert.equal(c.maxOptions, 2);
  assert.deepEqual(c.unfamiliarWords, ['MCP']);
});
