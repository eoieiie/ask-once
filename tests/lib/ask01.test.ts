// ASK-01 on the desk: check team memory before asking; follow a decision only on a clear "yes", ask on anything else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Desk } from '../../src/desk/desk.ts';
import { DeskDb } from '../../src/desk/db.ts';
import { MemoryStoreDouble, type MemoryStore } from '../../src/desk/store.ts';
import type { SimulatedAgent } from '../../src/desk/agents.ts';
import type { DecisionJudge, JudgeVerdict } from '../../src/llm/judge.ts';

const courier = (agentId: string, extra: Record<string, unknown> = {}): SimulatedAgent => ({
  id: agentId, name: agentId, role: 'test',
  draft: (now) => ({
    recipient: 'mina', askedBy: [agentId], situation: 'Our courier raises prices 6% next month. Switch to the other courier?',
    options: [{ id: 'switch', label: 'Switch courier', consequence: 'Saves about $90 a month.' }, { id: 'stay', label: 'Stay with ours', consequence: 'Costs $90 more a month.' }],
    recommendation: { optionId: 'stay', reason: 'Late parcels were the top complaint.' }, deadline: new Date(now.getTime() + 3600_000).toISOString(), blockedIfLate: 'The new price starts on the 1st.', ...extra,
  }),
  revise: (c) => c,
});

function setup(verdict: (pastId: string) => JudgeVerdict | Error, store: MemoryStore = new MemoryStoreDouble()) {
  let t = Date.parse('2026-12-21T09:00:00Z');
  const calls: number[] = [];
  const judge: DecisionJudge = { label: 'test judge', async judge(_q, past) { calls.push(past.length); const v = past.map((p) => verdict(p.id)); const err = v.find((x) => x instanceof Error); if (err) throw err; return { verdicts: v as JudgeVerdict[] }; } };
  const desk = new Desk(store, () => new Date((t += 60_000)), new DeskDb(), { judge });
  return { desk, calls };
}
async function decideFirst(desk: Desk) {
  const first = await desk.ask(courier('agent-ops'));
  assert.equal(first.state, 'shown', 'nothing in memory yet, so it is asked');
  await desk.answer(first.card.id, { kind: 'option', optionId: 'stay' }, 'mina');
  return first;
}

test('a clear yes: the agent follows the team decision, the person is not asked, and the why panel says so', async () => {
  const { desk, calls } = setup((id) => ({ id, verdict: 'yes', why: 'The same courier decision, nothing new.' }));
  const first = await decideFirst(desk);
  const again = await desk.ask(courier('agent-finance'));
  assert.equal(again.state, 'followed');
  assert.deepEqual([again.followed!.choice, again.followed!.means], ['Stay with ours', 'Costs $90 more a month.'], 'in the words the person chose');
  assert.equal(again.followed!.memoryId, first.decisionMemoryId);
  assert.equal(calls.length, 1, 'the first ask had nothing to check');
  const kinds = desk.db.ledger({ subjects: [again.card.id] }).map((r) => r.kind);
  assert.deepEqual(kinds, ['memory_checked', 'decision_followed', 'trace_saved']);
  const why = await desk.why(again.card.id);
  assert.equal(why.length, 5);
  assert.equal(why[1]!.title, 'Team decision found');
  assert.match(why[3]!.lines[0]!, /Went with "Stay with ours" without asking Mina/);
  assert.equal(desk.replay(again.card.id).same, true);
  const mina = desk.numbers().people.find((p) => p.person === 'mina')!;
  assert.equal(mina.followed, 1);
  assert.equal(mina.asked, 1);
  await assert.rejects(desk.answer(again.card.id, { kind: 'option', optionId: 'stay' }, 'mina'), /followed/);
});

test('no model to judge: the very same question is followed, the same thing in other words is asked', async () => {
  let t = Date.parse('2026-12-21T09:00:00Z');
  const desk = new Desk(new MemoryStoreDouble(), () => new Date((t += 60_000)), new DeskDb(), { learn: true });
  const first = await decideFirst(desk);
  const again = await desk.ask(courier('agent-finance'));
  assert.deepEqual([again.state, again.followed!.choice, again.followed!.judge], ['followed', 'Stay with ours', 'same words']);
  assert.equal(desk.replay(again.card.id).same, true);
  assert.equal((await desk.why(again.card.id))[1]!.title, 'Team decision found');
  const other = await desk.ask(courier('agent-support', { situation: 'Our courier costs 6% more from next month. Move to the other courier?' }));
  assert.equal(other.state, 'shown');
  await desk.answer(other.card.id, { kind: 'option', optionId: 'stay' }, 'mina');
  await desk.askNextTime(first.card.id, true, 'mina');
  assert.equal((await desk.ask(courier('agent-build'))).state, 'shown', 'taken back, so it is asked again');
});

test('partly: the person is asked, with the related decision on the card', async () => {
  const { desk } = setup((id) => ({ id, verdict: 'partly', why: 'Related, but the offer is new.' }));
  await decideFirst(desk);
  const again = await desk.ask(courier('agent-finance'));
  assert.equal(again.state, 'shown');
  assert.match(again.foundDecision!.text, /Chosen: Stay with ours/);
  assert.ok((await desk.why(again.card.id))[1]!.lines.some((l) => l.startsWith('Related team decision shown on the card')));
});

test('ASK-04 a decision taken back is asked again, with the earlier choice on the card; given back, it is followed again', async () => {
  const { desk } = setup((id) => ({ id, verdict: 'yes', why: 'The same courier decision, nothing new.' }));
  const first = await decideFirst(desk);
  await assert.rejects(desk.askNextTime(first.card.id, true, 'joon'), /decided by Mina/, 'only the person who decided');
  await desk.askNextTime(first.card.id, true, 'mina');
  const asked = await desk.ask(courier('agent-finance'));
  assert.equal(asked.state, 'shown');
  assert.equal(asked.foundDecision!.memoryId, first.decisionMemoryId);
  assert.ok((await desk.why(asked.card.id))[1]!.lines.includes('Mina wanted to be asked next time.'));
  assert.ok((await desk.why(first.card.id))[4]!.lines.some((l) => /^Mina took it back on .*, so agents ask again\.$/.test(l)));
  await assert.rejects(desk.askNextTime(asked.card.id, true, 'mina'), /not decided/);
  await desk.answer(asked.card.id, { kind: 'option', optionId: 'switch' }, 'mina');
  const after = await desk.ask(courier('agent-support'));
  assert.deepEqual([after.state, after.followed!.choice], ['followed', 'Switch courier'], 'the newer decision stands');
  await desk.askNextTime(asked.card.id, true, 'mina');
  await desk.askNextTime(first.card.id, false, 'mina');
  const back = await desk.ask(courier('agent-build'));
  assert.deepEqual([back.state, back.followed!.choice], ['followed', 'Stay with ours']);
  assert.deepEqual(desk.db.ledger({ subjects: [first.card.id] }).map((r) => r.kind).filter((k) => /back/.test(k)), ['decision_taken_back', 'decision_given_back']);
});

test('what is new since the earlier decision is on the card', async () => {
  const { desk } = setup((id) => ({ id, verdict: 'partly', newFact: 'the other courier raises prices too', why: 'The same choice, with a new price.' }));
  await decideFirst(desk);
  const again = await desk.ask(courier('agent-finance'));
  assert.equal(again.foundDecision!.newFact, 'the other courier raises prices too');
  assert.ok((await desk.why(again.card.id))[1]!.lines.includes('New since then: "the other courier raises prices too"'));
});

test('fail safe: a judge error or a memory search error means the person is asked', async () => {
  const broken = setup(() => new Error('model down'));
  await decideFirst(broken.desk);
  const a = await broken.desk.ask(courier('agent-finance'));
  assert.equal(a.state, 'shown');
  assert.deepEqual(broken.desk.db.ledger({ subjects: [a.card.id] }).map((r) => r.kind), ['memory_check_failed', 'card_shown']);
  const store = new MemoryStoreDouble();
  const down = setup((id) => ({ id, verdict: 'yes', why: 'x' }), store);
  await decideFirst(down.desk);
  store.search = async () => { throw new Error('memory down'); };
  const b = await down.desk.ask(courier('agent-finance'));
  assert.equal(b.memory, 'unknown');
  assert.equal(b.state, 'shown');
});

test('a follow-up after a failed answer is the same question: memory is not checked again', async () => {
  const { desk, calls } = setup((id) => ({ id, verdict: 'no', why: 'Different.' }));
  await decideFirst(desk);
  await desk.ask(courier('agent-finance', { followUpOf: 'card-1' }));
  assert.equal(calls.length, 0);
});
