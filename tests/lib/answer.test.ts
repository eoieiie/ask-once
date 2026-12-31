import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyAnswer } from '../../src/lib/answer.ts';

const ids = ['team', 'personal'];

test('FORM-04 choosing an option decides in one tap', () => {
  assert.deepEqual(classifyAnswer({ kind: 'option', optionId: 'team' }, ids), { outcome: 'decided', optionId: 'team' });
});
test('FEED-01 the "I don\'t get it" button is a failed question', () => {
  assert.deepEqual(classifyAnswer({ kind: 'dont_know' }, ids), { outcome: 'failed', signal: 'dont_know' });
});
test('FEED-01 the "ask again" button is a failed question', () => {
  assert.deepEqual(classifyAnswer({ kind: 'again' }, ids), { outcome: 'failed', signal: 'again' });
});
test('FEED-01 a real confused reply in Korean is a failed question', () => {
  const r = classifyAnswer({ kind: 'text', text: '다시 질문해봐 뭔말인지모르겠네' }, ids);
  assert.equal(r.outcome, 'failed');
});
test('FEED-01 an English confused reply is a failed question', () => {
  assert.equal(classifyAnswer({ kind: 'text', text: 'What do you mean?' }, ids).outcome, 'failed');
});
test('FORM-04 free text that answers is kept as the person\'s own answer', () => {
  assert.deepEqual(classifyAnswer({ kind: 'text', text: 'Use the team address, but forward to me.' }, ids), { outcome: 'own_answer', text: 'Use the team address, but forward to me.' });
});
test('FORM-04 an unknown option is an error, not a silent decision', () => {
  assert.throws(() => classifyAnswer({ kind: 'option', optionId: 'zzz' }, ids));
});
test('FEED-01 a question back is never saved as a decision', () => {
  for (const text of ['What is p95?', 'whats a canary', 'Why?', 'Canary?', 'Hm. Is that safe?', 'ok, but how long does it take?', "I don't know what p95 is.", 'Never heard of a canary.', '카나리가 뭐야?', 'p95??']) {
    assert.equal(classifyAnswer({ kind: 'text', text }, ids).outcome, 'failed', text);
  }
});
test('FEED-01 a complaint about the question is a failed question, not a decision', () => {
  for (const text of ['Too long, I am busy', 'too complicated', 'This is confusing.', "I'm lost", 'No clue', 'explain please', 'Can you explain it in plain words?', 'Simpler please', 'Way too many words. Sorry', '너무 길어요'])
    assert.equal(classifyAnswer({ kind: 'text', text }, ids).outcome, 'failed', text);
});
test('FORM-04 the same words inside an instruction are an answer', () => {
  for (const text of ['Too long, make it 1 hour', '24 hours is too long. Use 1 hour.', 'Explain the delay in the email and refund them', 'Make it shorter, 1 hour', 'It is too much money, refund only when asked', 'I am busy, pick the cheap one', 'Go with the simpler one'])
    assert.equal(classifyAnswer({ kind: 'text', text }, ids).outcome, 'own_answer', text);
});
test('FORM-04 telling the agent what to do is an answer, even when it sounds like a question', () => {
  for (const text of ['Do the small test first, then everyone.', 'Ship it to everyone tonight, ok?', 'Whatever costs less.', 'What you recommend.', 'Use the team address. Forward a copy to me, can you?', '팀 주소로 하고 나한테도 보내줘']) {
    assert.equal(classifyAnswer({ kind: 'text', text }, ids).outcome, 'own_answer', text);
  }
});
