// The first demo scene, driven through the HTTP API exactly as the page does it.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { makeServer } from '../../src/server.ts';
import type { Llm } from '../../src/llm/llm.ts';
import type { MemoryStore } from '../../src/desk/store.ts';
import type { DeskDb } from '../../src/desk/db.ts';

export async function withServer<T>(store: MemoryStore, fn: (base: string) => Promise<T>, db?: DeskDb, llm?: Llm): Promise<T> {
  const { server } = makeServer(store, db, llm);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { return await fn(base); } finally { await new Promise((r) => server.close(r)); }
}

export async function call(base: string, path: string, body?: unknown, person: string | null = 'mina') {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (person) headers['X-Ask-Once-Person'] = person;
  const r = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
}

// Returns timings so the run log can show how long each step took against the real memory.
export async function runFirstScene(base: string) {
  const t0 = Date.now();
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Ask Once/);

  const first = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
  assert.equal(first.state, 'shown');
  const failed = (await call(base, `/api/cards/${first.card.id}/answer`, { kind: 'text', text: "I don't get it. What is a canary? What is p95?" })).json;
  assert.equal(failed.state, 'failed');
  const cand = (await call(base, `/api/failures/${failed.failureId}/cause`, { cause: 'unfamiliar_words', words: ['canary', ' p95', 'blast radius'] })).json;
  assert.equal(cand.status, 'candidate');
  const refused = await call(base, `/api/rules/${cand.id}/approve`, {}, null);
  assert.equal(refused.status, 403, 'an agent without a signed-in person cannot approve');
  const t1 = Date.now();
  const rule = (await call(base, `/api/rules/${cand.id}/approve`, { text: 'Use plain words. I do not know canary, p95 or blast radius.' })).json;
  assert.equal(rule.status, 'approved');
  assert.equal(rule.text, 'Use plain words. I do not know canary, p95 or blast radius.', 'the person\'s edit is kept');
  assert.equal(rule.recall, 'remembered', 'ASK-05 a fresh search finds the rule');
  const t2 = Date.now();

  const second = (await call(base, '/api/ask', { agentId: 'agent-ops' })).json;
  assert.deepEqual(second.rulesFound.map((r: any) => r.id), [rule.id], 'the rule came back from memory');
  assert.ok(second.attempts[0].problems.some((p: any) => p.detail === 'p95'), 'the first draft was blocked');
  assert.equal(second.state, 'shown');
  assert.doesNotMatch(JSON.stringify(second.card.options), /p95/i);
  const t3 = Date.now();
  const decided = (await call(base, `/api/cards/${second.card.id}/answer`, { kind: 'option', optionId: second.card.recommendation.optionId })).json;
  assert.equal(decided.state, 'decided');
  assert.equal(decided.recall, 'remembered');
  const twice = await call(base, `/api/cards/${second.card.id}/answer`, { kind: 'option', optionId: 'keep' });
  assert.equal(twice.status, 409, 'a second click does not change the decision');
  const t4 = Date.now();

  const why = (await call(base, `/api/cards/${second.card.id}/why`)).json;
  assert.equal(why.length, 5);
  assert.match(why[1].lines.join(' '), /Mina approved the question rule/);
  assert.match(why[1].lines.join(' '), /Learned from this: Release agent asked Mina: The new checkout page/);
  return { first: first.card.id, second: second.card.id, ms: { total: Date.now() - t0, approveRule: t2 - t1, askWithRule: t3 - t2, decideAndRecall: t4 - t3 }, why };
}
