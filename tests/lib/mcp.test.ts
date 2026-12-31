// Real agents over MCP: the same desk, its checks and its memory, from any client that speaks the protocol.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import { DeskDb } from '../../src/desk/db.ts';
import { nameOf, outsideId } from '../../src/desk/agents.ts';
import { handleMcp } from '../../src/mcp.ts';
import { Room } from '../../src/room.ts';
import { FixedLlm } from '../../src/llm/recorded.ts';
import { call, withServer } from '../e2e/scene.ts';

const DRAFT = {
  situation: 'The booking page needs a place to keep its data. Which one should I set up?',
  options: [{ label: 'SQLite', consequence: 'Free, on the same machine. Fine for one shop.' }, { label: 'Postgres', consequence: 'About $15 a month. Room for more shops later.' }],
  recommended: 'SQLite', reason: 'There is only one shop today.', if_no_answer: 'The booking page waits until tomorrow.',
};
// One MCP client: it opens with its name and keeps the session it was given.
async function client(url: string, name: string) {
  let session: string | undefined, id = 0;
  const post = async (method: string, params?: unknown, note = false) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', ...(session ? { 'Mcp-Session-Id': session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...(note ? {} : { id: ++id }), method, params }) });
    session = r.headers.get('mcp-session-id') ?? session;
    return { status: r.status, json: r.status === 202 ? undefined : (await r.json()) as any };
  };
  const hello = await post('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } });
  assert.equal((await post('notifications/initialized', undefined, true)).status, 202);
  return { hello: hello.json.result, post, tool: async (tool: string, args: unknown) => (await post('tools/call', { name: tool, arguments: args })).json.result };
}

test('an agent goes by the name of its product, whatever its client is called', () => {
  const name = (client: string) => nameOf(outsideId(client));
  assert.deepEqual(['claude-code', 'gemini-cli-mcp-client', 'codex-mcp-client', 'cursor-vscode', 'client', ''].map(name), ['Claude Code', 'Gemini CLI', 'Codex', 'Cursor', 'Client', 'Agent']);
});

test('an agent says who it is, reads the tools and shows up on the desk', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const c = await client(`${base}/mcp`, 'claude-code');
    assert.equal(c.hello.protocolVersion, '2025-06-18');
    assert.match(c.hello.instructions, /ask_person/);
    const tools = (await c.post('tools/list')).json.result.tools;
    assert.deepEqual(tools.map((t: any) => t.name), ['ask_person', 'wait_for_answer', 'send_out']);
    const s = (await call(base, '/api/state')).json;
    assert.equal(s.connect, '/mcp');
    assert.deepEqual(s.agents.filter((a: any) => a.since).map((a: any) => [a.id, a.name]), [['ext-claude-code', 'Claude Code']]);
  });
});

test('ask, wait, get the answer', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const c = await client(`${base}/mcp`, 'claude-code');
    const asked = await c.tool('ask_person', DRAFT);
    assert.equal(asked.structuredContent.status, 'waiting');
    const id = asked.structuredContent.question_id;
    const wait = c.tool('wait_for_answer', { id });
    assert.equal((await call(base, `/api/cards/${id}/answer`, { kind: 'option', optionId: 'option-1' })).status, 200);
    const got = await wait;
    assert.equal(got.structuredContent.status, 'answered');
    assert.equal(got.structuredContent.choice, 'SQLite');
    assert.match(got.content[0].text, /^Mina chose: SQLite\./);
  });
});

test('a second agent brings options of its own to a settled question: it gets what Mina chose, in her words, and none of its own options', async () => {
  const same = new FixedLlm({ judge: JSON.stringify({ verdicts: [{ id: 'd1', about: 'same', new_fact: '', changes_choice: 'no', why: 'The same database for the same page.' }] }) });
  await withServer(new MemoryStoreDouble(), async (base) => {
    const first = await client(`${base}/mcp`, 'claude-code');
    const id = (await first.tool('ask_person', DRAFT)).structuredContent.question_id;
    await call(base, `/api/cards/${id}/answer`, { kind: 'option', optionId: 'option-1' });
    const second = await client(`${base}/mcp`, 'codex-mcp-client');
    const got = await second.tool('ask_person', { ...DRAFT, situation: 'Where should the bookings be saved?', options: [{ label: 'MySQL', consequence: 'Runs on a server we rent.' }, { label: 'A spreadsheet', consequence: 'Anyone can edit it.' }], recommended: 'MySQL' });
    assert.equal(got.structuredContent.status, 'already_decided');
    assert.equal(got.structuredContent.choice, 'SQLite');
    assert.match(got.content[0].text, /^Already decided on \w{3} \d{1,2}, so Mina was not asked again\. Mina chose: SQLite\. Free, on the same machine\./);
    assert.match(got.content[0].text, /even when it is not one of your options\. If something has changed since then, ask again and say what changed\./);
    assert.ok(!/MySQL|spreadsheet/.test(got.content[0].text), 'the desk never picks one of the agent\'s options for Mina');
    const later = await second.tool('wait_for_answer', { id: got.structuredContent.question_id });
    assert.deepEqual(later.structuredContent, got.structuredContent, 'waiting for it gives the same answer');
    assert.equal((await call(base, '/api/state')).json.cards.filter((x: any) => x.state === 'shown').length, 0, 'nothing new is waiting for Mina');
  }, undefined, same);
});

test('two agents ask the same open question in their own words: Mina gets one card, and both get her answer', async () => {
  const same = new FixedLlm({ judge: JSON.stringify({ verdicts: [] }), waiting: JSON.stringify({ waiting: [{ id: 'd1', about: 'same', new_fact: '', changes_choice: 'no', why: 'Both ask where bookings are saved.' }] }) });
  await withServer(new MemoryStoreDouble(), async (base) => {
    const first = await client(`${base}/mcp`, 'claude-code'), second = await client(`${base}/mcp`, 'codex-mcp-client');
    const id = (await first.tool('ask_person', DRAFT)).structuredContent.question_id;
    const got = await second.tool('ask_person', { ...DRAFT, situation: 'Where should the bookings be saved?', options: [{ label: 'MySQL', consequence: 'Runs on a server we rent.' }, { label: 'A spreadsheet', consequence: 'Anyone can edit it.' }], recommended: 'MySQL' });
    assert.deepEqual([got.structuredContent.status, got.structuredContent.question_id, got.structuredContent.joined], ['waiting', id, true]);
    assert.match(got.content[0].text, /^Another agent already asked Mina this, so one answer goes to both of you\. Mina sees: "The booking page needs/);
    const waits = [first, second].map((c) => c.tool('wait_for_answer', { id }));
    await call(base, `/api/cards/${id}/answer`, { kind: 'option', optionId: 'option-1' });
    const [a, b] = await Promise.all(waits);
    assert.deepEqual([a.structuredContent.choice, b.structuredContent.choice], ['SQLite', 'SQLite']);
    assert.doesNotMatch(a.content[0].text, /one of your options/);
    assert.match(b.content[0].text, /Go with that, even when it is not one of your options\.$/);
    const cards = (await call(base, '/api/state')).json.cards;
    assert.deepEqual(cards.map((c: any) => c.card.askedBy.length), [2], 'one card for both');
  }, undefined, same);
});

test('a rule Mina approved holds for a real agent: the draft goes back until it is plain, then she sees it', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const first = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
    const failed = (await call(base, `/api/cards/${first.card.id}/answer`, { kind: 'text', text: 'What is p95?' })).json;
    const rule = (await call(base, `/api/failures/${failed.failureId}/cause`, { cause: 'unfamiliar_words', words: ['p95'] })).json;
    await call(base, `/api/rules/${rule.id}/approve`, {});
    const c = await client(`${base}/mcp`, 'codex-mcp-client');
    const back = await c.tool('ask_person', { ...DRAFT, reason: 'It keeps p95 low.' });
    assert.equal(back.structuredContent.status, 'say_it_again');
    assert.match(back.content[0].text, /p95/);
    assert.equal((await call(base, '/api/state')).json.cards.filter((x: any) => x.state === 'shown').length, 0, 'Mina has not seen it');
    const other = await client(`${base}/mcp`, 'cursor-vscode');
    assert.equal((await other.tool('ask_person', { ...DRAFT, question_id: back.structuredContent.question_id })).isError, true, 'another agent cannot take the draft over');
    const again = await c.tool('ask_person', { ...DRAFT, reason: 'Pages stay fast.', question_id: back.structuredContent.question_id });
    assert.equal(again.structuredContent.status, 'waiting');
    const dc = (await call(base, '/api/state')).json.cards.at(-1);
    assert.equal(dc.card.id, back.structuredContent.question_id);
    assert.equal(dc.attempts.length, 2, 'both drafts are on the record');
    assert.equal(dc.card.recommendation.reason, 'Pages stay fast.');
  });
});

test('sending out: checked, then approved word for word; what stopped it is not given away', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    await call(base, '/api/private', { fact: 'Mina is out Friday afternoon for a dentist appointment.', phrases: ['dentist'] });
    const c = await client(`${base}/mcp`, 'claude-code');
    const stopped = await c.tool('send_out', { kind: 'send', to: 'newsletter', content: 'Mina is at the dentist on Friday.' });
    assert.equal(stopped.structuredContent.status, 'stopped');
    assert.doesNotMatch(JSON.stringify(stopped), /dentist|Friday/);
    const ok = await c.tool('send_out', { kind: 'send', to: 'newsletter', content: 'The sale starts Friday.' });
    const wait = c.tool('wait_for_answer', { id: ok.structuredContent.approval_id });
    await call(base, `/api/actions/${ok.structuredContent.approval_id}/approve`, {});
    assert.equal((await wait).structuredContent.status, 'approved');
    // Seen with a real agent: it put the approved text up again before sending it. Mina is not asked a second time.
    const same = await c.tool('send_out', { kind: 'send', to: 'newsletter', content: 'The sale starts Friday.' });
    assert.deepEqual([same.structuredContent.status, same.structuredContent.approval_id], ['approved', ok.structuredContent.approval_id]);
    const two = [await c.tool('send_out', { kind: 'send', to: 'newsletter', content: 'We open at nine.' }), await c.tool('send_out', { kind: 'send', to: 'newsletter', content: 'We open at nine.' })];
    assert.equal(two[0].structuredContent.approval_id, two[1].structuredContent.approval_id, 'one request while it waits');
    const other = await client(`${base}/mcp`, 'cursor-vscode');
    assert.notEqual((await other.tool('send_out', { kind: 'send', to: 'newsletter', content: 'The sale starts Friday.' })).structuredContent.status, 'approved', 'an approval belongs to the agent that asked');
    // The tools have no way to approve, and an agent that calls the API without a person is refused.
    const third = await c.tool('send_out', { kind: 'send', to: 'newsletter', content: 'Second mail.' });
    assert.equal((await call(base, `/api/actions/${third.structuredContent.approval_id}/approve`, { agentId: 'ext-claude-code' }, null)).status, 403);
  });
});

test('protocol edges: bad input is an answer the agent can read, unknown names are errors, nothing to listen to', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const c = await client(`${base}/mcp`, 'claude-code');
    const short = await c.tool('ask_person', { ...DRAFT, options: [DRAFT.options[0]] });
    assert.equal(short.isError, true);
    assert.match(short.content[0].text, /two to six/);
    assert.equal((await c.tool('ask_person', { ...DRAFT, recommended: 'MySQL' })).isError, true);
    assert.equal((await c.post('tools/call', { name: 'approve_everything', arguments: {} })).json.error.code, -32602);
    assert.equal((await c.post('resources/list')).json.error.code, -32601);
    assert.equal((await fetch(`${base}/mcp`)).status, 405);
    assert.equal((await fetch(`${base}/mcp`, { method: 'DELETE' })).status, 405);
    assert.equal((await fetch(`${base}/mcp/${'x'.repeat(22)}`, { method: 'POST', body: '{}' })).status, 404);
    assert.equal((await fetch(`${base}/mcp`, { method: 'POST', headers: { 'MCP-Protocol-Version': '1999-01-01' }, body: '{}' })).status, 400);
    assert.equal((await fetch(`${base}/mcp`, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' })).status, 403);
  });
});

test('waiting ends on its own, when the client hangs up, and when the desk is started over', async () => {
  const room = new Room(new MemoryStoreDouble(), new DeskDb());
  const say = async (name: string, args: unknown, o = {}) => ((await handleMcp(room, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, 'ext-claude-code.1', o)).body as any).result.structuredContent;
  const { question_id: id } = await say('ask_person', DRAFT);
  assert.equal((await say('wait_for_answer', { id }, { waitMs: 20, pollMs: 5 })).status, 'waiting');
  const gone = new AbortController();
  const t = Date.now();
  setTimeout(() => gone.abort(), 20);
  assert.equal((await say('wait_for_answer', { id }, { pollMs: 5, signal: gone.signal })).status, 'waiting');
  assert.ok(Date.now() - t < 2000);
  setTimeout(() => void room.discard(), 20);
  assert.equal((await say('wait_for_answer', { id }, { pollMs: 5 })).status, 'gone');
});
