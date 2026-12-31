import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unwrapToolResult, MekoError, isQuotaError, contextBuckets, memoryHits } from '../../src/meko/parse.ts';
import { MekoClient, type FetchLike } from '../../src/meko/client.ts';
import * as R from './recorded.ts';

test('TRACE-01 an error inside an HTTP 200 reply is a failure, not a success', () => {
  assert.throws(() => unwrapToolResult('memory_add', R.rpc(R.conversationIdRequired)), (e: unknown) => e instanceof MekoError && e.code === 'conversation_id_required');
  assert.throws(() => unwrapToolResult('memory_update', R.rpc(R.memoryIsPromoted)), (e: unknown) => e instanceof MekoError && e.code === 'memory_is_promoted');
  assert.throws(() => unwrapToolResult('conversation_get', R.rpc(R.agentMismatch)), (e: unknown) => e instanceof MekoError && e.code === 'agent_id_mismatch');
});
test('TRACE-01 a free-plan limit is reported with its meter', () => {
  try { unwrapToolResult('context_search', R.rpc(R.quotaReached)); assert.fail('should throw'); }
  catch (e) { assert.deepEqual(isQuotaError(e), { metric: 'context_searches' }); }
});
test('TRACE-01 a successful empty search is "nothing found", not an error', () => {
  assert.deepEqual(memoryHits(unwrapToolResult('memory_search', R.rpc(R.searchEmpty))), []);
});
test('ASK-01 context search buckets stay separate', () => {
  const b = contextBuckets(unwrapToolResult('context_search', R.rpc(R.contextResult)));
  assert.equal(b.memory.length, 1);
  assert.equal(b.knowledge[0]!.id, 'k-1');
  assert.deepEqual(b.conversationHits, []);
});

// A fake Meko that answers like the recorded run and remembers what was asked.
function fakeMeko(searchReplies: unknown[]) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    const { params } = JSON.parse(init.body) as { params: { name: string; arguments: Record<string, unknown> } };
    calls.push({ tool: params.name, args: params.arguments });
    if (params.name !== 'conversation_create' && !params.arguments.conversation_id) return { status: 200, text: async () => JSON.stringify(R.rpc(R.conversationIdRequired)) };
    const body = params.name === 'conversation_create' ? R.conversationCreated
      : params.name === 'memory_add' ? R.memoryAdded
      : params.name === 'memory_search' ? (searchReplies.shift() ?? R.searchEmpty)
      : {};
    return { status: 200, text: async () => JSON.stringify(R.rpc(body)) };
  };
  return { calls, fetchImpl };
}

test('TRACE-01 the client creates a conversation first and passes it on every call', async () => {
  const f = fakeMeko([]);
  const c = new MekoClient({ url: 'http://127.0.0.1:1/mcp', token: 't', fetchImpl: f.fetchImpl, sleep: async () => {} });
  const id = await c.memoryAdd('dp-1', 'mina-ops', 'Team decision: register with the team address.', { type: 'decision' });
  assert.equal(id, 'm-1');
  assert.deepEqual(f.calls.map((x) => x.tool), ['conversation_create', 'memory_add']);
  assert.equal(f.calls[1]!.args.conversation_id, R.conversationCreated.id);
});
test('ASK-05 a saved decision counts as remembered only when a fresh search finds it', async () => {
  const f = fakeMeko([R.searchEmpty, R.searchHit]);
  const c = new MekoClient({ url: 'x', token: 't', fetchImpl: f.fetchImpl, sleep: async () => {} });
  assert.equal(await c.verifyRecall('dp-1', 'joon-dev', 'm-1', 'Which email should I use to sign up?'), 'remembered');
  assert.equal(f.calls.filter((x) => x.tool === 'memory_search').length, 2);
});
test('ASK-05 a decision that never shows up in search stays "saved, not found"', async () => {
  const f = fakeMeko([R.searchEmpty, R.searchEmpty, R.searchEmpty]);
  const c = new MekoClient({ url: 'x', token: 't', fetchImpl: f.fetchImpl, sleep: async () => {} });
  assert.equal(await c.verifyRecall('dp-1', 'joon-dev', 'm-1', 'Which email should I use to sign up?'), 'saved_not_found');
});
test('KEY-01 the token is sent only in the Authorization header', async () => {
  const seen: string[] = [];
  const fetchImpl: FetchLike = async (_u, init) => { seen.push(init.body); return { status: 200, text: async () => JSON.stringify(R.rpc(R.conversationCreated)) }; };
  const c = new MekoClient({ url: 'x', token: 'secret-token-value', fetchImpl });
  await c.conversationFor('dp', 'a');
  assert.ok(seen.every((b) => !b.includes('secret-token-value')));
});

// Shape recorded from Meko Cloud ("Meko MCP" 3.2.4) on 2026-11-29: replies come as server-sent events.
import { parseMcpPayload } from '../../src/meko/parse.ts';
test('TRACE-01 a Cloud reply in event-stream form is read like a JSON reply', () => {
  const sse = 'event: message\ndata: ' + JSON.stringify(R.rpc(R.memoryAdded)) + '\n\n';
  assert.deepEqual(parseMcpPayload(sse), R.rpc(R.memoryAdded));
  assert.deepEqual(parseMcpPayload(JSON.stringify(R.rpc(R.memoryAdded))), R.rpc(R.memoryAdded));
});
test('TRACE-01 an event-stream reply that hides an error is still a failure', async () => {
  const fetchImpl: FetchLike = async () => ({ status: 200, text: async () => 'event: message\ndata: ' + JSON.stringify(R.rpc(R.conversationIdRequired)) + '\n\n' });
  const c = new MekoClient({ url: 'x', token: 't', fetchImpl });
  await assert.rejects(c.call('memory_add', { text: 'x' }), (e: unknown) => e instanceof MekoError && e.code === 'conversation_id_required');
});

// Meko Cloud 3.2.4 rejected an object: "metadata Input should be a valid string" (2026-11-29). Local accepted an object.
test('TRACE-01 metadata is sent as a JSON string to Meko Cloud and as an object to Meko local', async () => {
  for (const [url, expectString] of [['https://mcp.mekodata.ai/mcp', true], ['http://127.0.0.1:7791/mcp', false]] as const) {
    const f = fakeMeko([]);
    const c = new MekoClient({ url, token: 't', fetchImpl: f.fetchImpl, sleep: async () => {} });
    await c.memoryAdd('dp-1', 'mina-ops', 'x', { type: 'decision' });
    const meta = f.calls.find((x) => x.tool === 'memory_add')!.args.metadata;
    assert.equal(typeof meta === 'string', expectString, url);
    if (expectString) assert.deepEqual(JSON.parse(meta as string), { type: 'decision' });
  }
});
test('TRACE-01 metadata that comes back as a JSON string is read as an object', () => {
  const hits = memoryHits({ results: [{ id: 'm-1', memory: 'x', score: 0.5, metadata: '{"type":"decision","status":"approved"}' }] });
  assert.deepEqual(hits[0]!.metadata, { type: 'decision', status: 'approved' });
});

test('a context engine that is still starting is waited for, then the call goes through', async () => {
  let n = 0; const waits: number[] = [];
  const fetchImpl: FetchLike = async () => {
    n++;
    const body = n <= 2 ? { error: 'context_engine_unavailable', detail: 'the context engine is still starting' } : R.conversationCreated;
    return { status: 200, text: async () => JSON.stringify(R.rpc(body)) };
  };
  const c = new MekoClient({ url: 'x', token: 't', fetchImpl, sleep: async (ms) => { waits.push(ms); } });
  assert.ok(await c.conversationFor('pack', 'agent'));
  assert.equal(n, 3);
  assert.deepEqual(waits, [2000, 2000]);
});

// TRACE-01 in Meko: a decision trace is a conversation turn; tokens go to track_token_usage where the server has it.
import { MekoStore } from '../../src/desk/store.ts';
function traceMeko(tools: string[]) {
  const calls: Array<{ method: string; tool?: string; args?: Record<string, unknown> }> = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    const { method, params } = JSON.parse(init.body) as { method: string; params: { name?: string; arguments?: Record<string, unknown> } };
    calls.push({ method, tool: params.name, args: params.arguments });
    if (method === 'tools/list') return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: tools.map((name) => ({ name })) } }) };
    const body = params.name === 'conversation_create' ? R.conversationCreated
      : params.name === 'datapack_create' ? { datapack_id: 'dp-team' }
      : params.name === 'conversation_add_message' ? { status: 'accepted', message_id: 'msg-7', conversation_id: R.conversationCreated.id }
      : {};
    return { status: 200, text: async () => JSON.stringify(R.rpc(body)) };
  };
  return { calls, fetchImpl };
}
const TRACE = { kind: 'decided' as const, subject: 'card-3', input: 'Store agent asked Mina: Reorder 200 now?', output: 'Mina chose "Reorder 200 now".', reasoning: 'Mina chose the recommended option in one answer.', plan: ['Checked the card and showed it.', 'Mina chose "Reorder 200 now".'], metadata: { card_id: 'card-3' }, tokens: [{ name: 'decision check', model: 'm', input: 100, output: 20 }] };

test('TRACE-01 a Meko trace is one conversation turn with reasoning, plan, metadata as a JSON string and a stable seed', async () => {
  const f = traceMeko(['conversation_add_message', 'memory_add']);
  const store = new MekoStore(new MekoClient({ url: 'http://127.0.0.1:1/mcp', token: 't', fetchImpl: f.fetchImpl, sleep: async () => {} }), 'run-1');
  const ref = await store.trace('team', 'agent-ops', TRACE);
  assert.deepEqual(ref, { datapackId: 'dp-team', conversationId: R.conversationCreated.id, messageId: 'msg-7', tokensTracked: false });
  const add = f.calls.find((x) => x.tool === 'conversation_add_message')!.args!;
  assert.equal(add.agent_id, 'agent-ops');
  assert.equal(add.datapack_id, 'dp-team');
  assert.equal(add.reasoning, TRACE.reasoning);
  assert.deepEqual(add.plan, TRACE.plan);
  assert.equal(add.seed, 'run-1:decided:card-3', 'a retry is the same turn');
  assert.equal(typeof add.metadata, 'string');
  assert.deepEqual(JSON.parse(add.metadata as string).tokens, TRACE.tokens, 'without track_token_usage the tokens still travel in the metadata');
  assert.ok(!f.calls.some((x) => x.tool === 'track_token_usage'));
});

test('TRACE-01 where Meko offers track_token_usage, the model tokens are recorded against the same turn', async () => {
  const f = traceMeko(['conversation_add_message', 'track_token_usage']);
  const store = new MekoStore(new MekoClient({ url: 'https://mcp.mekodata.ai/mcp', token: 't', fetchImpl: f.fetchImpl, sleep: async () => {} }), 'run-1');
  const ref = await store.trace('team', 'agent-ops', TRACE);
  assert.equal(ref.tokensTracked, true);
  const usage = f.calls.find((x) => x.tool === 'track_token_usage')!.args!;
  assert.deepEqual({ message_id: usage.message_id, input: usage.input_tokens, output: usage.output_tokens, total: usage.total_tokens, model: usage.model }, { message_id: 'msg-7', input: 100, output: 20, total: 120, model: 'm' });
  await store.trace('team', 'agent-ops', { ...TRACE, subject: 'card-4' });
  assert.equal(f.calls.filter((x) => x.method === 'tools/list').length, 1, 'the tool list is read once');
});
