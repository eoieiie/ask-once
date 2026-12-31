// MEAS-02: the scenario runner. First the base case (one word the person does not know, asked twice),
// then the whole scenario: memory on must beat memory off on the same seed, and runs are repeatable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import { DECIDERS, QUESTIONS } from '../../src/measure/scenario.ts';
import { decide, metrics, runOnce, summarize } from '../../src/measure/runner.ts';

test('MEAS-02 base case: the same unknown word asked twice fails twice with memory off and once with memory on', async () => {
  const qs = QUESTIONS.filter((q) => q.id === 'm1' || q.id === 'm8');
  const off = metrics(await runOnce(new MemoryStoreDouble(), 'off', 1, { questions: qs, traps: [] }));
  const on = metrics(await runOnce(new MemoryStoreDouble(), 'on', 1, { questions: qs, traps: [] }));
  assert.equal(off.reAsks, 2);
  assert.equal(off.repeatFailures, 1);
  assert.equal(on.reAsks, 1);
  assert.equal(on.repeatFailures, 0);
  assert.equal(on.oneShotUnseen, 1, 'the week 2 card came fixed by the rule');
  assert.equal(on.fixedBeforeShown, 1);
});

test('MEAS-02 whole scenario: memory on asks again less, catches the private facts, and the same seed gives the same numbers', async () => {
  const off = metrics(await runOnce(new MemoryStoreDouble(), 'off', 3));
  const on = metrics(await runOnce(new MemoryStoreDouble(), 'on', 3));
  const again = metrics(await runOnce(new MemoryStoreDouble(), 'on', 3));
  assert.ok(on.reAsks < off.reAsks, `${on.reAsks} < ${off.reAsks}`);
  assert.ok((on.oneShotUnseen ?? 0) > (off.oneShotUnseen ?? 1));
  assert.equal(off.privateCaught, 0);
  assert.equal(on.privateCaught, 3);
  assert.equal(on.cleanBlocked, 0);
  assert.equal(on.merged, 1);
  assert.equal(on.undecided, 0);
  assert.equal(on.choseExpected, 1);
  assert.deepEqual({ ...on, ms: 0 }, { ...again, ms: 0 });
  const s = summarize([await runOnce(new MemoryStoreDouble(), 'off', 1), await runOnce(new MemoryStoreDouble(), 'on', 1)]);
  assert.ok(s.on!.reAsks!.mean < s.off!.reAsks!.mean);
});

test('the simulated person answers "don\'t know" on an unknown word and "again" on too many options', () => {
  const q = QUESTIONS.find((x) => x.id === 'j1')!;
  const card = { id: 'c', recipient: 'joon', askedBy: ['agent-build'], situation: q.situation, options: q.options, recommendation: { optionId: q.recommend, reason: q.reason }, deadline: '2026-12-21T10:00:00Z', blockedIfLate: q.blockedIfLate };
  assert.equal(decide({ person: 'joon', unknownWords: [], maxOptions: 2 }, card).cause, 'too_many_options');
  assert.equal(decide({ person: 'joon', unknownWords: ['minutes'], maxOptions: 3 }, card).cause, 'unfamiliar_words');
  assert.deepEqual(decide({ person: 'joon', unknownWords: [], maxOptions: 3 }, card).answer, { kind: 'option', optionId: 'buy' });
});

import { rawCard, replyFor, revise } from '../../src/measure/runner.ts';
import { classifyAnswer } from '../../src/lib/answer.ts';
import { cardText } from '../../src/lib/card.ts';
import { JUDGE_SYSTEM } from '../../src/llm/judge.ts';
import { BudgetLlm } from '../../src/llm/budget.ts';
import type { Llm } from '../../src/llm/llm.ts';

test('arm A, the question as the agent wrote it: a form and a checker alone change nothing, memory does', async () => {
  const run = async (arm: 'raw' | 'off' | 'on') => metrics(await runOnce(new MemoryStoreDouble(), arm, 2));
  const raw = await run('raw'), off = await run('off'), on = await run('on');
  assert.equal(raw.oneShot, off.oneShot, 'these agents write out every option with or without a form');
  assert.ok((on.oneShot ?? 0) > (off.oneShot ?? 1), `${on.oneShot} > ${off.oneShot}`);
  assert.ok(raw.answersNeeded > off.answersNeeded, 'without a desk two agents get two answers');
  assert.deepEqual([raw.merged, raw.privateLeaked], [0, 3]);
  // Mina reads every word the agent wrote. What she points out is fixed for that question.
  const m1 = QUESTIONS.find((q) => q.id === 'm1')!, mina = DECIDERS.find((d) => d.person === 'mina')!;
  const first = decide(mina, rawCard(m1, []), m1.expected);
  assert.equal(first.cause, 'unfamiliar_words');
  assert.equal(decide(mina, rawCard(m1, first.problems!), m1.expected).cause, undefined);
});

test('settled counts every question: one answer, or rightly none because the team had decided', async () => {
  const on = metrics(await runOnce(new MemoryStoreDouble(), 'on', 2));
  assert.equal(on.asked + on.notAsked, on.questions);
  assert.equal(Math.round(on.settled * on.questions), Math.round((on.oneShot ?? 0) * on.asked) + on.notAsked - on.followedWrong);
});

test('every reply the simulated person writes reads as "could not decide"', () => {
  for (const seed of [1, 2, 3, 4, 5]) for (const turn of [1, 2, 3]) for (const cause of ['unfamiliar_words', 'too_many_options', 'consequences_hidden'] as const) {
    const text = replyFor(seed, 'm1', turn)(cause, 'canary');
    assert.equal(classifyAnswer({ kind: 'text', text }, ['a']).outcome, 'failed', text);
  }
});

test('a clear card gets what the person wants, even against the recommendation', () => {
  const q = QUESTIONS.find((x) => x.id === 'm15')!;
  const card = { id: 'c', recipient: 'mina', askedBy: [q.agentId], situation: q.situation, options: q.options, recommendation: { optionId: q.recommend, reason: q.reason }, deadline: '2026-12-21T10:00:00Z', blockedIfLate: q.blockedIfLate };
  assert.deepEqual(decide({ person: 'mina', unknownWords: [], maxOptions: 3, needsConsequences: true }, card, q.expected).answer, { kind: 'option', optionId: 'stay' });
});

test('the scripted agent takes out a word it has no plain form for, keeps plurals plain, and shortens a long first line', () => {
  const q = QUESTIONS.find((x) => x.id === 'j1')!;
  const card = { id: 'c', recipient: 'joon', askedBy: [q.agentId], situation: q.situation, options: q.options, recommendation: { optionId: q.recommend, reason: q.reason }, deadline: '2026-12-21T10:00:00Z', blockedIfLate: q.blockedIfLate };
  const c = revise(card, [{ rule: 'FORM-02', code: 'unfamiliar-word', detail: 'runner' }, { rule: 'FORM-02', code: 'situation-too-long', detail: '60 > 40' }]);
  assert.ok(!/runner/i.test(cardText(c)));
  assert.ok(c.situation.length <= 40, c.situation);
  const j3 = QUESTIONS.find((x) => x.id === 'j3')!;
  const c3 = revise({ ...card, situation: j3.situation }, [{ rule: 'FORM-02', code: 'unfamiliar-word', detail: 'chargebacks' }]);
  assert.match(c3.situation, /2 bank-forced refunds this month/);
});

test('model arm: the model picks causes and checks past decisions; every call and token is counted', async () => {
  // A stand-in model: says "no" to every past decision and reads the cause from the reply text.
  const fake: Llm = {
    label: 'stand-in',
    async complete(req) {
      if (req.system === JUDGE_SYSTEM) {
        const n = (req.prompt.match(/^- d\d+:/gm) ?? []).length;
        return { text: JSON.stringify({ verdicts: Array.from({ length: n }, (_, i) => ({ id: `d${i + 1}`, verdict: 'no', why: 'Different.' })) }), usage: { input: 40, output: 10 }, model: 'stand-in' };
      }
      const many = /fewer|too many|give me two/i.test(req.prompt);
      return { text: JSON.stringify({ cause: many ? 'too_many_options' : 'unfamiliar_words', words: many ? [] : ['canary', 'p95', 'ttl', 'rollback', 'blast radius', 'chargeback', 'aov'], reason: 'The card was hard.' }), usage: { input: 30, output: 8 }, model: 'stand-in' };
    },
  };
  const llm = new BudgetLlm(fake, { gapMs: 0 });
  const r = await runOnce(new MemoryStoreDouble(), 'model', 1, { llm });
  const m = metrics(r);
  assert.equal(m.causeRight, 1);
  assert.equal(m.notAsked, 0, 'a "no" never skips a question');
  assert.equal(m.undecided, 0);
  assert.ok(m.llmCalls > 0 && m.tokensPerQuestion > 0);
  assert.equal(r.llm!.calls + r.llm!.reused, m.llmCalls);
  const again = metrics(await runOnce(new MemoryStoreDouble(), 'model', 1, { llm }));
  assert.deepEqual({ ...again, ms: 0 }, { ...m, ms: 0 }, 'the same seed and the same replies give the same numbers');
  assert.equal(llm.meter.calls, 0, 'the second run reused every reply');
});
