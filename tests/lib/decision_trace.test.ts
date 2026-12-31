// TRACE-01: every decision leaves a trace with the memory: what was asked, what was decided, why, the steps and the model tokens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Desk } from '../../src/desk/desk.ts';
import { DeskDb } from '../../src/desk/db.ts';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import { buildAgent, opsAgent, type SimulatedAgent } from '../../src/desk/agents.ts';
import type { DecisionJudge } from '../../src/llm/judge.ts';
import { MekoError } from '../../src/meko/parse.ts';
import { seedDemo } from '../../src/demo/seed.ts';
import { call, withServer } from '../e2e/scene.ts';

const courier = (agentId: string): SimulatedAgent => ({
  id: agentId, name: agentId, role: 'test',
  draft: (now) => ({
    recipient: 'mina', askedBy: [agentId], situation: 'Our courier raises prices 6% next month. Switch to the other courier?',
    options: [{ id: 'switch', label: 'Switch courier', consequence: 'Saves about $90 a month.' }, { id: 'stay', label: 'Stay with ours', consequence: 'Costs $90 more a month.' }],
    recommendation: { optionId: 'stay', reason: 'Late parcels were the top complaint.' }, deadline: new Date(now.getTime() + 3600_000).toISOString(), blockedIfLate: 'The new price starts on the 1st.',
  }),
  revise: (c) => c,
});
const clock = () => { let t = Date.parse('2026-12-21T09:00:00Z'); return () => new Date((t += 60_000)); };

test('TRACE-01 a decision by the person leaves one trace: what was asked, what was chosen, why and the steps', async () => {
  const store = new MemoryStoreDouble();
  const desk = new Desk(store, clock(), new DeskDb());
  const dc = await desk.ask(opsAgent);
  await desk.answer(dc.card.id, { kind: 'option', optionId: 'hour' }, 'mina');
  assert.equal(store.traces.length, 1);
  const t = store.traces[0]!;
  assert.equal(t.agentId, 'agent-ops', 'the trace goes into the asking agent\'s conversation');
  assert.equal(t.trace.kind, 'decided');
  assert.match(t.trace.input, /Store agent asked Mina: Search results are saved for 24 hours/);
  assert.deepEqual(t.trace.input.split('\n').slice(1), [
    'Option 1: Keep 24 hours. No change. Sale prices can lag up to a day.',
    'Option 2: Shorten to 1 hour. Prices update within an hour. Pages load 40 ms slower at p95.',
    'Recommended: Shorten to 1 hour. The weekend sale starts Friday and late prices cause refunds.',
  ], 'the card as it was, one line each');
  assert.equal(t.space, 'team');
  assert.equal(t.trace.output, 'Mina chose "Shorten to 1 hour".');
  assert.match(t.trace.reasoning, /recommended option in one answer/);
  assert.ok(t.trace.plan.length >= 2 && t.trace.plan.length <= 4);
  assert.equal(t.trace.metadata.card_id, dc.card.id);
  assert.equal(t.trace.metadata.choice, 'hour');
  assert.equal(t.trace.metadata.decision_memory_id, desk.card(dc.card.id).decisionMemoryId);
  assert.deepEqual(desk.db.ledger({ subjects: [dc.card.id] }).map((r) => r.kind).slice(-2), ['decision_saved', 'trace_saved']);
  assert.ok((await desk.why(dc.card.id))[4]!.lines.some((l) => /decision trace/.test(l)), 'the why panel says where the trace is kept');
});

test('TRACE-01 following a team decision leaves a trace with the model tokens the check used', async () => {
  const store = new MemoryStoreDouble();
  const judge: DecisionJudge = { label: 'test judge', async judge(_q, past) { return { verdicts: past.map((p) => ({ id: p.id, verdict: 'yes' as const, why: 'The same courier decision, nothing new.' })), usage: { input: 120, output: 30 }, model: 'test-model-1' }; } };
  const desk = new Desk(store, clock(), new DeskDb(), { judge });
  const first = await desk.ask(courier('agent-ops'));
  await desk.answer(first.card.id, { kind: 'option', optionId: 'stay' }, 'mina');
  const again = await desk.ask(courier('agent-finance'));
  assert.equal(again.state, 'followed');
  const t = store.traces.find((x) => x.trace.kind === 'followed')!;
  assert.equal(t.agentId, 'agent-finance');
  assert.equal(t.trace.output, 'Went with "Stay with ours" without asking Mina, because the team had already decided it.');
  assert.equal(t.trace.plan[1], 'Found what Mina chose when Store agent asked: "Stay with ours".');
  assert.equal(t.trace.metadata.followed_card_id, first.card.id, 'and which card that was');
  assert.equal(t.trace.reasoning, 'The same courier decision, nothing new.');
  assert.deepEqual(t.trace.tokens, [{ name: 'decision check', model: 'test-model-1', input: 120, output: 30 }]);
  assert.ok((await desk.why(again.card.id))[4]!.lines.some((l) => /read back from the decision trace in this demo, and it matches the desk's own record/.test(l)));
  assert.equal(store.traces.filter((x) => x.trace.kind === 'decided').length, 1, 'the first card was decided by Mina and traced once');
});

test('TRACE-01 approving a question rule, stopping a private fact and approving a post leave traces too', async () => {
  const store = new MemoryStoreDouble();
  const desk = new Desk(store, clock(), new DeskDb());
  const dc = await desk.ask(buildAgent);
  const failed = await desk.answer(dc.card.id, { kind: 'text', text: "I don't get it. What is a canary?" }, 'mina');
  const rule = desk.chooseCause(failed.failureId!, 'unfamiliar_words', ['canary']);
  await desk.approve(rule.id, { id: 'mina', kind: 'human' }, 'Use plain words. I do not know canary.');
  await desk.approvals.rememberPrivate('mina', 'Mina is out Friday afternoon for a dentist appointment.', ['dentist']);
  const stopped = await desk.approvals.propose('agent-support', 'send', 'newsletter', 'Replies may be slow because Mina is at the dentist.');
  const post = await desk.approvals.propose('agent-build', 'publish', 'status page', 'Checkout update ships tonight.');
  await desk.approvals.decide(post.id, { id: 'mina', kind: 'human' }, 'approve');
  assert.deepEqual(store.traces.map((x) => x.trace.kind), ['rule_approved', 'action_stopped', 'action_approved']);
  assert.deepEqual(store.traces.map((x) => x.space), ['person:mina', 'team', 'team'], 'what Mina could not follow stays in her own memory');
  const [r, s, a] = store.traces.map((x) => x.trace);
  assert.equal(r!.output, 'Mina approved the question rule: "Use plain words. I do not know canary."');
  assert.match(r!.reasoning, /words the person did not know/);
  assert.equal(s!.subject, stopped.id);
  assert.match(s!.output, /private fact about Mina/);
  assert.match(a!.output, /^Mina approved it/);
  assert.equal(a!.metadata.hash, post.hash, 'the approval trace names the exact text it covers');
});

test('PRIV-01 what the gate stopped stays out of the team memory: the trace keeps a fingerprint, not the text or the words that matched', async () => {
  const store = new MemoryStoreDouble();
  const desk = new Desk(store, clock(), new DeskDb());
  await desk.approvals.rememberPrivate('mina', 'Mina is out Friday afternoon for a dentist appointment.', ['dentist']);
  const a = await desk.approvals.propose('agent-support', 'send', 'newsletter', 'The sale starts Friday. Replies may be slow because Mina is at the dentist.');
  const first = a.hash;
  await desk.approvals.edit(a.id, 'agent-support', 'Mina sees her dentist on Friday.');
  const traces = store.traces.map((x) => x.trace);
  assert.deepEqual(traces.map((t) => t.kind), ['action_stopped', 'action_stopped']);
  assert.doesNotMatch(JSON.stringify(traces), /dentist|sale starts|Friday/i, 'team memory is read by every agent');
  assert.doesNotMatch(JSON.stringify(desk.db.ledger()), /dentist|sale starts/i, 'and so is the ledger');
  assert.deepEqual(traces.map((t) => t.metadata.hash), [first, a.hash], 'which text it was can still be proved');
  assert.match(traces[0]!.input, /^Support agent asked to send a message\. To: newsletter\. The text is not kept here/);
  assert.equal(desk.approvals.get(a.id).privacy!.fact, 'Mina is out Friday afternoon for a dentist appointment.', 'Mina still sees which note it was');
  await desk.approvals.edit(a.id, 'agent-support', 'The sale starts Friday at 9:00.');
  await desk.approvals.decide(a.id, { id: 'mina', kind: 'human' }, 'approve');
  assert.match(store.traces.at(-1)!.trace.input, /"The sale starts Friday at 9:00\."$/, 'a text a person approved is kept word for word');
});

test('TRACE-01 a trace that cannot be written does not undo the decision', async () => {
  const store = new MemoryStoreDouble();
  store.failTraces = true;
  const desk = new Desk(store, clock(), new DeskDb());
  const dc = await desk.ask(opsAgent);
  const done = await desk.answer(dc.card.id, { kind: 'option', optionId: 'hour' }, 'mina');
  assert.equal(done.state, 'decided');
  assert.ok(done.decisionMemoryId);
  assert.equal(done.trace, undefined);
  const row = desk.db.ledger({ subjects: [dc.card.id] }).at(-1)!;
  assert.equal(row.kind, 'trace_not_saved');
  assert.equal((await desk.why(dc.card.id))[4]!.lines.at(-1), "The decision trace is not in this demo yet, so these steps come from the desk's own record.");
  store.failTraces = false;
  const next = await desk.ask(courier('agent-support'));
  await desk.answer(next.card.id, { kind: 'option', optionId: 'stay' }, 'mina');
  assert.deepEqual(store.traces.map((x) => x.trace.subject), [next.card.id, dc.card.id], 'the late trace is written with the next one');
  assert.match((await desk.why(dc.card.id))[4]!.lines.at(-1)!, /read back from the decision trace/);
});

test('TRACE-01 the demo has ten or more decisions, each with its trace', async () => {
  const store = new MemoryStoreDouble();
  const s = await withServer(store, async (base) => seedDemo(async (path, body, person = 'mina') => {
    const r = await call(base, path, body, person);
    if (r.status !== 200) throw new Error(`${path}: ${r.status} ${r.json.message ?? r.json.error}`);
    return r.json;
  }, async () => {}));
  assert.ok(s.decided >= 10, `decided ${s.decided}`);
  assert.ok(s.traces >= 10, `traces ${s.traces}`);
  assert.equal(store.traces.length, s.traces);
  assert.ok(new Set(store.traces.map((x) => x.ref.messageId)).size === store.traces.length, 'one trace per decision');
});

test('TRACE-02 the five steps are made from the trace in memory, and say so when it is not what the desk wrote', async () => {
  const store = new MemoryStoreDouble();
  const desk = new Desk(store, clock(), new DeskDb());
  const dc = await desk.ask(opsAgent);
  await desk.answer(dc.card.id, { kind: 'option', optionId: 'hour' }, 'mina');
  const kept = store.traces[0]!.trace;
  store.traces[0]!.trace = { ...kept, output: 'Mina chose "Keep 24 hours".', metadata: { ...kept.metadata, choice: 'day' } };
  const why = await desk.why(dc.card.id);
  assert.equal(why[3]!.lines[0], 'Mina chose "Keep 24 hours".', 'the panel shows what memory holds');
  assert.equal(why[4]!.lines.at(-1), "These steps were read back from the decision trace in this demo. It is not the same as the desk's own record: output, choice.");
});

test('TRACE-02 memory that does not answer leaves the desk\'s own record, and the panel names it', async () => {
  const store = new MemoryStoreDouble();
  const desk = new Desk(store, clock(), new DeskDb());
  const dc = await desk.ask(opsAgent);
  await desk.answer(dc.card.id, { kind: 'option', optionId: 'hour' }, 'mina');
  store.readTrace = async () => { throw new MekoError('conversation_get', 'http_503', ''); };
  const why = await desk.why(dc.card.id);
  assert.equal(why[3]!.lines[0], 'Mina chose "Shorten to 1 hour".');
  assert.match(why[4]!.lines.at(-1)!, /did not answer just now, so these steps come from the desk's own record/);
});

test('TRACE-01 what a draft said before a rule changed it stays with the person, and so does a report that quotes the rule', async () => {
  const store = new MemoryStoreDouble();
  const desk = new Desk(store, clock(), new DeskDb());
  const first = await desk.ask(buildAgent);
  const failed = await desk.answer(first.card.id, { kind: 'text', text: "I don't get it. What is a canary? What is p95?" }, 'mina');
  await desk.approve(desk.chooseCause(failed.failureId!, 'unfamiliar_words', ['canary', 'p95']).id, { id: 'mina', kind: 'human' }, 'Use plain words. I do not know canary or p95.');
  const dc = await desk.ask(opsAgent);
  assert.equal(dc.attempts.length, 2);
  const draft = store.traces.find((x) => x.trace.kind === 'draft_rewritten')!;
  assert.equal(draft.space, 'person:mina');
  assert.match(draft.trace.input, /^Store agent first wrote: .*p95/s);
  assert.equal(draft.trace.reasoning, 'It was held back for a word Mina does not know ("p95").');
  await desk.answer(dc.card.id, { kind: 'option', optionId: 'hour' }, 'mina');
  assert.doesNotMatch(JSON.stringify(store.traces.filter((x) => x.space === 'team')), /canary or p95|does not know/, 'the team does not read what Mina does not know');
  const why = await desk.why(dc.card.id);
  assert.match(why[1]!.lines.join(' '), /Mina approved the question rule: "Use plain words\. I do not know canary or p95\." .*It changed this card/);
  assert.match(why[2]!.lines[0]!, /^Store agent first wrote: ".*p95.*"$/, 'the line with the word that was held back');
  assert.match(why[2]!.lines.join(' '), /held back for a word Mina does not know \("p95"\)\. The agent rewrote it/);
  assert.match(why[2]!.lines.at(-1)!, /^Mina saw: "/);
  assert.doesNotMatch(why[2]!.lines.at(-1)!, /p95/);
  assert.match(why[4]!.lines.at(-1)!, /and it matches the desk's own record\.$/);
  const rep = await desk.report(dc.card.id);
  assert.deepEqual(store.saved.at(-1), { space: 'person:mina', filename: `audit-${dc.card.id}.md` });
  assert.match(rep.text, /from the decision trace in this demo, read back for this report\..*it is saved in Mina's memory and not in the team's/s);
  assert.match(rep.text, /## The decision trace, as this demo holds it/);
});
