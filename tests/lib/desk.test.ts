import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Desk, DeskError } from '../../src/desk/desk.ts';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import { buildAgent, opsAgent, supportAgent, type SimulatedAgent } from '../../src/desk/agents.ts';

const clock = () => { let t = Date.parse('2026-12-20T09:00:00Z'); return () => new Date((t += 1000)); };
const mina = { id: 'mina', kind: 'human' as const };

async function learnFromFirstCard(desk: Desk) {
  const first = await desk.ask(buildAgent);
  await desk.answer(first.card.id, { kind: 'text', text: "I don't get it. What is a canary? What is p95?" });
  const rule = desk.chooseCause(first.failureId!, 'unfamiliar_words', ['canary', 'p95', 'blast radius']);
  return { first, rule };
}

test('SCENE-01 "don\'t know" -> approved rule -> another agent\'s unseen question arrives fixed and is decided in one answer', async () => {
  const desk = new Desk(new MemoryStoreDouble(), clock());
  const { first, rule } = await learnFromFirstCard(desk);
  assert.equal(first.state, 'failed');
  assert.equal(desk.failures[0]!.repeat?.kind, 'first');
  const approved = await desk.approve(rule.id, mina);
  assert.equal(approved.status, 'approved');
  assert.equal(approved.recall, 'remembered');

  const second = await desk.ask(opsAgent);
  assert.deepEqual(second.rulesFound.map((r) => r.id), [rule.id], 'FEED-04 the rule came back from memory');
  assert.ok(second.attempts[0]!.problems.some((p) => p.code === 'unfamiliar-word' && p.detail === 'p95'), 'first draft blocked on p95');
  assert.equal(second.attempts.length, 2);
  assert.equal(second.state, 'shown');
  assert.ok(!/p95/i.test(second.card.options.map((o) => o.consequence).join(' ')), 'shown card has no p95');

  const done = await desk.answer(second.card.id, { kind: 'option', optionId: second.card.recommendation.optionId });
  assert.equal(done.state, 'decided');
  assert.equal(done.recall, 'remembered');

  const why = await desk.why(second.card.id);
  assert.equal(why.length, 5);
  assert.match(why[1]!.lines.join(' '), /Mina approved the question rule/);
  assert.match(why[1]!.lines.join(' '), /Learned from this: Release agent asked Mina: The new checkout page/);
  assert.match(why[2]!.lines.join(' '), /It was held back for a word Mina does not know \("p95"\)\. The agent rewrote it/);
  assert.match(why[1]!.lines.join(' '), /It changed this card: the first draft broke it and was rewritten\./);
  assert.match(why[4]!.lines.at(-1)!, /^These steps were read back from the decision trace in .*, and it matches the desk's own record\.$/);

  // Two words the person does not know are one reason, not two.
  const again = await desk.ask({ ...buildAgent, draft: (now) => ({ ...buildAgent.draft(now), followUpOf: first.card.id }) });
  assert.match((await desk.why(again.card.id))[2]!.lines[0]!, /^First draft held back: words Mina does not know \("canary", "p95"/);
  // A rule learned from this same question does not repeat the question.
  await desk.answer(again.card.id, { kind: 'option', optionId: again.card.recommendation.optionId });
  assert.ok((await desk.why(again.card.id))[1]!.lines.some((l) => l.startsWith('Learned the first time this was asked. Mina answered: "')));

  // A card that already follows the rule says so, so a reader does not take the rule for the reason.
  const third = await desk.ask(supportAgent);
  assert.equal(third.attempts.length, 1);
  assert.ok((await desk.why(third.card.id))[1]!.lines.includes('This card already followed it.'));
});

test('FEED-03 a rule candidate is not used before the person approves it', async () => {
  const desk = new Desk(new MemoryStoreDouble(), clock());
  await learnFromFirstCard(desk);
  const second = await desk.ask(opsAgent);
  assert.equal(second.rulesFound.length, 0);
  assert.equal(second.attempts.length, 1);
  assert.match(second.card.options[1]!.consequence, /p95/);
});

test('FEED-03 an agent cannot approve a question rule, and another person cannot approve Mina\'s', async () => {
  const desk = new Desk(new MemoryStoreDouble(), clock());
  const { rule } = await learnFromFirstCard(desk);
  await assert.rejects(desk.approve(rule.id, { id: 'agent-build', kind: 'agent' }), (e: unknown) => e instanceof DeskError && e.code === 'forbidden');
  await assert.rejects(desk.approve(rule.id, { id: 'joon', kind: 'human' }), (e: unknown) => e instanceof DeskError && e.code === 'forbidden');
  assert.equal(desk.rules[0]!.status, 'candidate');
});

test('FORM-02 a card that still breaks the rule after one rewrite is held, not shown', async () => {
  const desk = new Desk(new MemoryStoreDouble(), clock());
  const { rule } = await learnFromFirstCard(desk);
  await desk.approve(rule.id, mina);
  const stubborn: SimulatedAgent = { ...opsAgent, id: 'agent-stubborn', revise: (c) => c };
  const held = await desk.ask(stubborn);
  assert.equal(held.state, 'held');
  await assert.rejects(desk.answer(held.card.id, { kind: 'option', optionId: 'keep' }), (e: unknown) => e instanceof DeskError && e.code === 'not_open');
});

test('FORM-04 a card cannot be answered twice; a failure gets only one rule', async () => {
  const desk = new Desk(new MemoryStoreDouble(), clock());
  const { first } = await learnFromFirstCard(desk);
  await assert.rejects(desk.answer(first.card.id, { kind: 'option', optionId: 'canary' }), (e: unknown) => e instanceof DeskError && e.code === 'not_open');
  assert.throws(() => desk.chooseCause(first.failureId!, 'no_reason'), (e: unknown) => e instanceof DeskError && e.code === 'already_done');
});

test('FEED-05 a repeat failure with the rule on hand is "repeat_not_followed"', async () => {
  const desk = new Desk(new MemoryStoreDouble(), clock());
  const { rule } = await learnFromFirstCard(desk);
  await desk.approve(rule.id, mina);
  const again = await desk.ask(opsAgent);
  await desk.answer(again.card.id, { kind: 'dont_know' });
  const f = desk.failures.at(-1)!;
  desk.chooseCause(f.id, 'unfamiliar_words', ['saved results']);
  assert.equal(f.repeat?.kind, 'repeat_not_followed');
});
