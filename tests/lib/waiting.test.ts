// ASK-02 for real agents: the same question in other words, with no key that says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Desk } from '../../src/desk/desk.ts';
import { DeskDb } from '../../src/desk/db.ts';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import type { Draft, SimulatedAgent } from '../../src/desk/agents.ts';
import type { Card } from '../../src/lib/card.ts';
import { modelJudge, waitingPrompt, WAITING_SCHEMA, type DecisionJudge } from '../../src/llm/judge.ts';
import { FixedLlm } from '../../src/llm/recorded.ts';
import { LlmError } from '../../src/llm/llm.ts';

const clock = () => { let t = Date.parse('2026-12-29T09:00:00Z'); return () => new Date((t += 1000)); };
const options = [{ id: 'a', label: 'SQLite', consequence: 'Free, on the same machine.' }, { id: 'b', label: 'Postgres', consequence: 'About $15 a month.' }];
const agent = (id: string, situation: string, more: Partial<ReturnType<SimulatedAgent['draft']>> = {}, revise: SimulatedAgent['revise'] = (c) => c): SimulatedAgent => ({
  id, name: id, role: 'test', revise,
  draft: () => ({ recipient: 'mina', askedBy: [id], situation, options, recommendation: { optionId: 'a', reason: 'There is one shop today.' }, deadline: '2026-12-30T00:00:00Z', blockedIfLate: 'The page waits.', ...more } as Draft),
});
const WHERE = 'Where should the booking page keep its data?', WHICH = 'Which database do I set up for bookings?';
const says = (verdict: 'yes' | 'partly', asked: string[][] = []): DecisionJudge => ({
  label: 'stub',
  judge: async (_q, past) => ({ verdicts: past.map((p) => ({ id: p.id, verdict: 'no' as const, why: '' })) }),
  waiting: async (_q, open) => { asked.push(open.map((w) => w.id)); return { verdicts: open.map((w) => ({ id: w.id, verdict, why: 'Both ask where bookings are kept' })), usage: { input: 300, output: 40 }, model: 'stub-1' }; },
});
const deskWith = (judge: DecisionJudge) => { const store = new MemoryStoreDouble(), db = new DeskDb(); return { store, db, desk: new Desk(store, clock(), db, { judge }) }; };

test('ASK-02 two agents ask the same thing in their own words: one card, one answer, and the panel shows both wordings', async () => {
  const asked: string[][] = [], { store, desk } = deskWith(says('yes', asked));
  const a = await desk.ask(agent('agent-build', WHERE));
  assert.deepEqual(asked, [], 'nothing was waiting, so no model was asked');
  const b = await desk.ask(agent('agent-ops', WHICH));
  assert.equal(b.card.id, a.card.id);
  assert.deepEqual([desk.cards.length, b.card.askedBy, asked], [1, ['agent-build', 'agent-ops'], [[a.card.id]]]);
  const both = ['Store agent asked the same thing, so Mina saw one card and one answer covers both.', `Store agent had put it this way: "${WHICH}" Both ask where bookings are kept.`];
  assert.deepEqual((await desk.why(a.card.id))[2]!.lines.slice(0, 2), both, 'while the card still waits');
  await desk.answer(a.card.id, { kind: 'option', optionId: 'a' }, 'mina');
  const why = await desk.why(a.card.id);
  assert.deepEqual(why[2]!.lines.slice(0, 2), both, 'and from the trace, once it is answered');
  assert.match(why[4]!.lines.at(-1)!, /and it matches the desk's own record\.$/);
  assert.deepEqual(store.traces[0]!.trace.tokens, [{ name: 'waiting check', model: 'stub-1', input: 300, output: 40 }]);
});

test('ASK-02 in doubt, or when the model does not answer, the person gets both questions', async () => {
  const one = deskWith(says('partly'));
  await one.desk.ask(agent('agent-build', WHERE));
  const b = await one.desk.ask(agent('agent-ops', WHICH));
  assert.deepEqual([one.desk.cards.length, b.state, b.waitingTokens?.input], [2, 'shown', 300]);
  const two = deskWith({ ...says('yes'), waiting: async () => { throw new LlmError('rate_limited', ''); } });
  await two.desk.ask(agent('agent-build', WHERE));
  await two.desk.ask(agent('agent-ops', WHICH));
  assert.equal(two.desk.cards.length, 2);
  assert.ok(two.db.ledger().some((r) => r.kind === 'waiting_check_failed'));
});

test('ASK-02 the same agent sending the same question again gets its card back, and no model is asked', async () => {
  const asked: string[][] = [], { db, desk } = deskWith(says('yes', asked));
  const a = await desk.ask(agent('agent-build', WHERE)), again = await desk.ask(agent('agent-build', WHERE));
  assert.deepEqual([again.card.id, desk.cards.length, again.merged.length, asked.length], [a.card.id, 1, 0, 0]);
  assert.ok(db.ledger().some((r) => r.kind === 'question_repeated'));
});

test('ASK-02 a draft that went back is not compared with the same waiting question twice', async () => {
  const asked: string[][] = [], { desk } = deskWith(says('partly', asked));
  await desk.ask(agent('agent-build', WHERE));
  let id = '';
  await assert.rejects(desk.ask(agent('agent-ops', `${WHICH} ${'It has to hold every booking. '.repeat(6)}`, {}, (c: Card) => { id = c.id; throw new Error('sent back'); })));
  const second = await desk.ask(agent('agent-ops', WHICH, { cardId: id }));
  assert.deepEqual([second.card.id, second.state, asked.length], [id, 'shown', 1]);
});

test('ASK-02 two agents that got one unclear answer come back with one question, not two', async () => {
  const { desk } = deskWith(says('yes'));
  const a = await desk.ask(agent('agent-build', WHERE));
  await desk.ask(agent('agent-ops', WHICH));
  await desk.answer(a.card.id, { kind: 'dont_know' }, 'mina');
  const x = await desk.ask(agent('agent-build', 'Where do bookings live: on our machine, or rented?', { followUpOf: a.card.id }));
  const y = await desk.ask(agent('agent-ops', 'Keep bookings on our own machine?', { followUpOf: a.card.id }));
  assert.deepEqual([y.card.id, y.card.askedBy], [x.card.id, ['agent-build', 'agent-ops']]);
});

test('ASK-02 options of their own do not keep two agents apart, something new in the question does', async () => {
  const cards = async (situation: string, fact: string) => {
    const { desk } = deskWith(modelJudge(new FixedLlm({ waiting: JSON.stringify({ decides: 'the database', waiting: [{ id: 'd1', decides: 'the database', about: 'same', new_fact: fact, changes_choice: 'yes', why: 'Both ask where bookings are kept.' }] }) })));
    await desk.ask(agent('agent-build', WHERE));
    await desk.ask(agent('agent-ops', situation, { options: [{ id: 'a', label: 'A shared spreadsheet', consequence: 'Free; slow after 5,000 bookings.' }, { id: 'b', label: 'MySQL', consequence: 'About $20 a month.' }] }));
    return desk.cards.map((c) => c.card.askedBy);
  };
  assert.deepEqual(await cards(WHICH, 'A shared spreadsheet or MySQL'), [['agent-build', 'agent-ops']]);
  assert.deepEqual(await cards(`A second shop opens in May. ${WHICH}`, 'A second shop opens in May'), [['agent-build'], ['agent-ops']]);
});

test('ASK-02 the model sees the new question first, then the waiting ones by short ids, and no options; only a clear "same" joins them', async () => {
  const q = { recipient: 'mina', situation: WHICH, options }, open = [{ id: 'card-7', situation: WHERE, options }];
  assert.equal(waitingPrompt(q, open), ['The new question for mina:', WHICH, '', 'Questions already waiting for mina:', `- d1: ${WHERE}`].join('\n'));
  assert.deepEqual([(WAITING_SCHEMA as any).propertyOrdering, (WAITING_SCHEMA as any).properties.waiting.items.propertyOrdering.slice(0, 3)], [['decides', 'waiting'], ['id', 'decides', 'about']], 'what each question decides comes before the comparison');
  const reply = (about: string, fact = '') => new FixedLlm({ waiting: JSON.stringify({ waiting: [{ id: 'd1', about, new_fact: fact, changes_choice: fact ? 'yes' : 'no', why: 'Both ask it.' }] }) });
  const verdict = async (llm: FixedLlm) => (await modelJudge(llm).waiting!(q, open)).verdicts.map((v) => [v.id, v.verdict]);
  assert.deepEqual(await verdict(reply('same')), [['card-7', 'yes']]);
  assert.deepEqual(await verdict(reply('same', 'for the second shop')), [['card-7', 'partly']]);
  assert.deepEqual(await verdict(reply('related')), [['card-7', 'partly']]);
  assert.deepEqual(await verdict(reply('other')), [['card-7', 'no']]);
});
