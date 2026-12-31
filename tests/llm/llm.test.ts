// Gemini adapter, recorded replies, and the cause suggestion parser (read loosely, judge strictly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { GeminiLlm, type FetchLike } from '../../src/llm/gemini.ts';
import { ReplayLlm } from '../../src/llm/recorded.ts';
import { readSuggestion, suggestCause } from '../../src/llm/cause.ts';
import { LlmError } from '../../src/llm/llm.ts';
import { buildAgent } from '../../src/desk/agents.ts';
import { QUESTIONS } from '../../src/measure/scenario.ts';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import { call, withServer } from '../e2e/scene.ts';
import { makeServer } from '../../src/server.ts';
import type { AddressInfo } from 'node:net';

const TAPE = fileURLToPath(new URL('./gemini_recorded.json', import.meta.url));
const demo = { ...buildAgent.draft(new Date('2026-12-20T09:00:00Z')), id: 'card-1' };
const j1 = QUESTIONS.find((q) => q.id === 'j1')!;
const joon = { id: 'card-j1', recipient: 'joon', askedBy: [j1.agentId], situation: j1.situation, options: j1.options, recommendation: { optionId: j1.recommend, reason: j1.reason }, deadline: '2026-12-21T10:00:00Z', blockedIfLate: j1.blockedIfLate };
const is = (code: string) => (e: unknown) => e instanceof LlmError && e.code === code;

test('recorded real Gemini replies parse into the right cause and words', async () => {
  const llm = new ReplayLlm(TAPE);
  const a = await suggestCause(llm, demo, "I don't get it. What is a canary? What is p95?");
  assert.equal(a.cause, 'unfamiliar_words');
  assert.deepEqual(a.words.sort(), ['canary', 'p95']);
  assert.ok(a.usage.input > 0 && a.usage.output > 0);
  const b = await suggestCause(llm, joon, 'Too many choices, just give me two.');
  assert.equal(b.cause, 'too_many_options');
  await assert.rejects(suggestCause(llm, demo, 'something never recorded'), is('not_recorded'));
});

test('read loosely, judge strictly: fences are fine, unknown causes, inner talk and words not on the card are not', () => {
  assert.equal(readSuggestion('```json\n{"cause":"no_reason","words":[],"reason":"No reason given."}\n```', demo).cause, 'no_reason');
  assert.equal(readSuggestion('Here you go: {"cause":"no_reason","words":[],"reason":"x"} thanks', demo).cause, 'no_reason');
  assert.throws(() => readSuggestion('{"cause":"bad_vibes","words":[],"reason":"x"}', demo), is('bad_answer'));
  assert.throws(() => readSuggestion('not json at all', demo), is('bad_json'));
  assert.throws(() => readSuggestion('{"cause":"unfamiliar_words","words":["p95"],"reason":"As an AI, I think p95 is hard."}', demo), is('meta_talk'));
  assert.deepEqual(readSuggestion('{"cause":"unfamiliar_words","words":["p95","kubernetes"," "],"reason":"Jargon."}', demo).words, ['p95']);
});

function fakeFetch(replies: Array<{ status: number; body: unknown }>) {
  let n = 0;
  const f: FetchLike = async () => { const r = replies[Math.min(n++, replies.length - 1)]!; return { status: r.status, text: async () => JSON.stringify(r.body) }; };
  return { f, calls: () => n };
}
const OK = { candidates: [{ content: { parts: [{ text: '{"cause":"no_reason","words":[],"reason":"x"}' }] } }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5 }, modelVersion: 'test-model' };

test('a "per day" 429 stops automatic calls until tomorrow; a per-minute 429 does not', async () => {
  const day = fakeFetch([{ status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } } }, { status: 200, body: OK }]);
  let now = new Date('2026-12-20T09:00:00Z');
  const g = new GeminiLlm({ apiKey: 'test', fetchImpl: day.f, now: () => now });
  const req = { system: 's', prompt: 'p' };
  await assert.rejects(g.complete(req), is('daily_limit'));
  await assert.rejects(g.complete(req), is('daily_limit'));
  assert.equal(day.calls(), 1, 'the second call never reached the API');
  now = new Date('2026-12-21T09:00:00Z');
  assert.equal((await g.complete(req)).usage.input, 12, 'a new day starts again');
  const minute = fakeFetch([{ status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }] } } }, { status: 200, body: OK }]);
  const g2 = new GeminiLlm({ apiKey: 'test', fetchImpl: minute.f });
  await assert.rejects(g2.complete(req), is('rate_limited'));
  assert.equal((await g2.complete(req)).model, 'test-model');
});

test('own daily cap, empty replies and HTTP errors are clear failures', async () => {
  const ok = fakeFetch([{ status: 200, body: OK }]);
  const g = new GeminiLlm({ apiKey: 'test', fetchImpl: ok.f, maxCallsPerDay: 2 });
  await g.complete({ system: 's', prompt: 'p' });
  await g.complete({ system: 's', prompt: 'p' });
  await assert.rejects(g.complete({ system: 's', prompt: 'p' }), is('daily_limit'));
  assert.equal(ok.calls(), 2);
  await assert.rejects(new GeminiLlm({ apiKey: 't', fetchImpl: fakeFetch([{ status: 200, body: { candidates: [{ finishReason: 'SAFETY' }] } }]).f }).complete({ system: 's', prompt: 'p' }), is('empty'));
  await assert.rejects(new GeminiLlm({ apiKey: 't', fetchImpl: fakeFetch([{ status: 503, body: {} }]).f }).complete({ system: 's', prompt: 'p' }), is('busy'));
  await assert.rejects(new GeminiLlm({ apiKey: 't', fetchImpl: fakeFetch([{ status: 400, body: {} }]).f }).complete({ system: 's', prompt: 'p' }), is('http'));
});

test('suggest endpoint: with a model it suggests and logs tokens; without one the person picks by hand', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const c = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
    const f = (await call(base, `/api/cards/${c.card.id}/answer`, { kind: 'text', text: "I don't get it. What is a canary? What is p95?" })).json;
    assert.equal((await call(base, `/api/failures/${f.failureId}/suggest`, {})).status, 409);
  });
  const { server } = makeServer(new MemoryStoreDouble(), undefined, new ReplayLlm(TAPE));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const c = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
    const f = (await call(base, `/api/cards/${c.card.id}/answer`, { kind: 'text', text: "I don't get it. What is a canary? What is p95?" })).json;
    const s = (await call(base, `/api/failures/${f.failureId}/suggest`, {})).json;
    assert.equal(s.cause, 'unfamiliar_words');
    const rows = (await call(base, '/api/ledger')).json.rows.filter((r: any) => r.kind === 'cause_suggested');
    assert.equal(rows.length, 1);
    assert.ok(rows[0].body.tokens.input > 0);
  } finally { await new Promise((r) => server.close(r)); }
});
