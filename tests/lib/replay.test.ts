// MEM-02: on Meko Cloud the check after an answer is Meko's own. Meko keeps the search the agent ran before asking,
// runs it again once the answer is saved, and grades it before and after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Desk } from '../../src/desk/desk.ts';
import { DeskDb } from '../../src/desk/db.ts';
import { MekoStore, MemoryStoreDouble, type Replay } from '../../src/desk/store.ts';
import { MekoClient } from '../../src/meko/client.ts';
import { opsAgent, priceAgent } from '../../src/desk/agents.ts';
import type { DecisionJudge } from '../../src/llm/judge.ts';

// A Meko that answers from a table and remembers what it was asked.
function fakeMeko(tools: string[], answers: Record<string, (a: Record<string, any>) => unknown>) {
  const calls: Array<{ tool: string; args: Record<string, any> }> = [];
  const fetchImpl = async (_url: string, init: { body: string }) => {
    const { id, method, params } = JSON.parse(init.body);
    if (method === 'tools/list') return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, result: { tools: tools.map((name) => ({ name })) } }) };
    calls.push({ tool: params.name, args: params.arguments });
    const body = answers[params.name]!(params.arguments);
    return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(body) }] } }) };
  };
  const client = new MekoClient({ url: 'https://mcp.mekodata.ai/mcp', token: 't', fetchImpl, sleep: async () => {} });
  return { calls, store: new MekoStore(client, 'run', [0]) };
}
const boot = { conversation_create: (a: Record<string, any>) => ({ id: `conv-${a.datapack_id ?? 'setup'}-${a.agent_id}` }), datapack_create: () => ({ datapack_id: 'pack-1' }) };
const SELF = ['selflearning_query_log', 'selflearning_verify'];
const log = (rows: unknown[]) => ({ selflearning_query_log: () => ({ rows, has_more: false }) });
const asked = 'Search results are saved for 24 hours. Change it?';
const verified = { before: { band: 'low', best_score: null }, after: { band: 'high', best_score: 0.8753 }, outcome: 'improved', top_results: [{ id: 'mem-9', score: 0.8753, kind: 'memory' }] };

test('MEM-02 Meko replays the asking agent\'s own search, picked from its log by its words', async () => {
  const m = fakeMeko(SELF, { ...boot, ...log([{ id: 'log-other', query: 'Something else', agent_id: 'agent-ops' }, { id: 'log-theirs', query: asked, agent_id: 'agent-finance' }, { id: 'log-1', query: asked, agent_id: 'agent-ops' }]), selflearning_verify: () => verified });
  assert.deepEqual(await m.store.replay('team', 'agent-ops', asked), { before: 'low', found: [{ id: 'mem-9', similarity: 0.8753 }] });
  const v = m.calls.at(-1)!;
  assert.equal(v.tool, 'selflearning_verify');
  assert.deepEqual({ pack: v.args.datapack_id, log: v.args.log_id, conv: v.args.conversation_id }, { pack: 'pack-1', log: 'log-1', conv: 'conv-pack-1-agent-ops' });
});

test('MEM-02 a Meko without self-learning, or a search not in the log yet, replays nothing', async () => {
  const local = fakeMeko(['memory_add', 'context_search'], boot);
  assert.equal(await local.store.replay('team', 'agent-ops', asked), undefined);
  assert.ok(!local.calls.some((c) => c.tool.startsWith('selflearning')));
  const early = fakeMeko(SELF, { ...boot, ...log([]) });
  assert.equal(await early.store.replay('team', 'agent-ops', asked), undefined);
  assert.ok(!early.calls.some((c) => c.tool === 'selflearning_verify'));
});

test('MEM-02 throwing a demo pack away names a conversation, which Meko Cloud asks for', async () => {
  const m = fakeMeko([], { ...boot, memory_add: () => ({ results: [{ id: 'mem-1' }] }), datapack_delete: () => ({ message: 'datapack deleted' }) });
  await m.store.add('team', 'ask-once-desk', 'text', {});
  await m.store.discard();
  assert.deepEqual(m.calls.at(-1), { tool: 'datapack_delete', args: { datapack_id: 'pack-1', conversation_id: 'conv-pack-1-ask-once-desk' } });
});

test('MEM-03 a person\'s datapack is made when something is first written to it; reading before that finds nothing and makes none', async () => {
  let n = 0;
  const m = fakeMeko([], { ...boot, datapack_create: () => ({ datapack_id: `pack-${++n}` }), memory_add: () => ({ results: [{ id: 'mem-1' }] }), memory_search: () => ({ results: [] }), context_search: () => ({ results: { knowledge_base: [], memory: [], conversations: [] } }) });
  assert.deepEqual(await m.store.search('person:joon', 'agent-ops', 'any rule'), []);
  assert.equal(await m.store.verify('person:joon', 'agent-ops', 'mem-1', 'any rule'), 'saved_not_found');
  assert.deepEqual(await m.store.recall('person:joon', 'agent-ops', 'any rule'), { hits: [], band: 'low' });
  assert.equal(m.calls.length, 0, 'Meko was not asked at all');
  await m.store.recall('team', 'agent-ops', asked);
  assert.equal(n, 1, 'the team datapack is there from the first search, so Meko can grade that search');
  await m.store.add('person:mina', 'ask-once-desk', 'a rule', {});
  await m.store.search('person:mina', 'agent-ops', 'any rule');
  assert.equal(n, 2);
  assert.equal(m.calls.at(-1)!.args.datapack_id, 'pack-2');
});

class CloudDouble extends MemoryStoreDouble {
  recalls = 0; replays: string[] = [];
  answer: (ids: string[]) => Replay | undefined = (ids) => ({ before: 'low', found: ids.map((id) => ({ id, similarity: 0.88 })) });
  override async recall(...a: Parameters<MemoryStoreDouble['recall']>) { this.recalls++; return super.recall(...a); }
  async replay(_s: string, agentId: string, query: string) { this.replays.push(`${agentId}: ${query}`); return this.answer((await this.search('team', agentId, query, 100)).map((h) => h.id)); }
}
const answerOnce = async (store: MemoryStoreDouble) => {
  let t = Date.parse('2026-12-28T09:00:00Z');
  const desk = new Desk(store, () => new Date((t += 60_000)), new DeskDb(), { learn: true });
  const dc = await desk.ask(opsAgent);
  await desk.answer(dc.card.id, { kind: 'option', optionId: 'hour' }, 'mina');
  return { desk, dc: desk.card(dc.card.id) };
};

test('MEM-02 the desk takes Meko\'s own before and after, and does not search a second time itself', async () => {
  const store = new CloudDouble();
  const { desk, dc } = await answerOnce(store);
  assert.deepEqual(dc.learned, { before: 'low', after: 'high', match: 0.88, by: 'meko' });
  assert.equal(dc.recall, 'remembered');
  assert.deepEqual(store.replays, [`agent-ops: ${dc.attempts[0]!.card.situation}`], 'the search the agent ran, word for word');
  assert.equal(store.recalls, 1, 'one search before asking, none after: Meko ran that one');
  assert.ok((await desk.why(dc.card.id))[4]!.lines.some((l) => /Meko ran the same search again and found this decision, match 0\.88/.test(l)));
});

test('MEM-02 when Meko cannot replay it, or finds something else, the desk checks for itself', async () => {
  for (const answer of [() => undefined, () => ({ before: 'low' as const, found: [{ id: 'mem-other', similarity: 0.9 }] }), () => { throw new Error('LIMIT_REACHED'); }]) {
    const store = new CloudDouble(); store.answer = answer;
    const { dc } = await answerOnce(store);
    assert.equal(dc.recall, 'remembered');
    assert.equal(dc.learned?.by, undefined);
    assert.equal(store.recalls, 2);
  }
});

test('MEM-02 a score comes from Meko: a memory that cannot grade a match keeps none, and nobody reads one', async () => {
  class Graded extends MemoryStoreDouble { readonly scores = true; }
  const read = async (store: MemoryStoreDouble) => {
    const { desk, dc } = await answerOnce(store);
    return { learned: dc.learned, line: (await desk.why(dc.card.id))[4]!.lines.find((l) => l.startsWith('Before the answer')) };
  };
  assert.deepEqual(await read(new MemoryStoreDouble()), { learned: { before: 'low', after: 'high' }, line: "Before the answer, the agent's search found nothing. The same search now finds this decision." });
  assert.deepEqual(await read(new Graded()), { learned: { before: 'low', after: 'high', match: 1 }, line: "Before the answer, the agent's search found nothing. The same search now finds this decision, match 1." });
  assert.equal(fakeMeko([], {}).store.scores, true);
});

test('MEM-04 a decision moves into team knowledge once another agent uses it, not when the agent that asked comes back', async () => {
  const store = new MemoryStoreDouble();
  let t = Date.parse('2026-12-28T09:00:00Z');
  const judge: DecisionJudge = { label: 'test judge', async judge(q, past) { return { verdicts: past.map((p) => ({ id: p.id, verdict: 'yes' as const, why: 'Same decision.' })) }; } };
  const desk = new Desk(store, () => new Date((t += 60_000)), new DeskDb(), { judge, learn: true });
  const first = await desk.ask(opsAgent);
  await desk.answer(first.card.id, { kind: 'option', optionId: 'hour' }, 'mina');
  const same = await desk.ask(opsAgent);
  assert.equal(same.state, 'followed');
  assert.equal(desk.card(first.card.id).promoted, undefined, 'the Store agent asked it in the first place');
  const other = await desk.ask(priceAgent);
  assert.equal(other.state, 'followed');
  assert.equal(desk.card(first.card.id).promoted?.after, other.card.id);
  const plans = store.traces.filter((x) => x.trace.kind === 'followed').map((x) => x.trace.plan.some((l) => /second agent used it/.test(l)));
  assert.deepEqual(plans, [false, true], 'the trace says so only where it happened');
});
