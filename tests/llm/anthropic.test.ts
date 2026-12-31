import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnthropicLlm, claudeDollars } from '../../src/llm/anthropic.ts';
import { LlmError } from '../../src/llm/llm.ts';

const is = (code: string) => (e: unknown) => e instanceof LlmError && e.code === code;
function fake(replies: Array<{ status: number; body: unknown }>) {
  const seen: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
  const f = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const r = replies.shift()!;
    return { status: r.status, async text() { return JSON.stringify(r.body); } };
  };
  return { f, seen };
}
const ok = (text: string) => ({ status: 200, body: { model: 'claude-haiku-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 200 } } });

test('Claude: one message with the system prompt and the schema line, no temperature; text, tokens and dollars come back', async () => {
  const { f, seen } = fake([ok('{"cause":"too_many_options"}')]);
  const c = new AnthropicLlm({ apiKey: 'k', model: 'claude-haiku-5-5', fetchImpl: f });
  const r = await c.complete({ system: 'Pick the cause.', prompt: 'card', schema: { type: 'object' } });
  assert.equal(r.text, '{"cause":"too_many_options"}');
  assert.deepEqual(r.usage, { input: 1000, output: 200 });
  assert.equal(seen[0]!.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen[0]!.headers['anthropic-version'], '2023-06-01');
  assert.equal(seen[0]!.body.model, 'claude-haiku-5-5');
  assert.equal('temperature' in seen[0]!.body, false);
  assert.match(seen[0]!.body.system, /^Pick the cause\.\n\nAnswer with one JSON object of this shape/);
  assert.deepEqual(seen[0]!.body.messages, [{ role: 'user', content: 'card' }]);
  assert.equal(c.spentUsd, claudeDollars('claude-haiku-5-5', 1000, 200));
  assert.equal(claudeDollars('claude-sonnet-5-5', 1_000_000, 100_000), 3);
});

test('Claude: limits, busy service, other HTTP errors, empty replies and the own dollar cap are clear failures', async () => {
  const run = async (status: number, body: unknown = {}) => new AnthropicLlm({ apiKey: 'k', model: 'claude-sonnet-5-5', fetchImpl: fake([{ status, body }]).f }).complete({ system: 's', prompt: 'p' });
  await assert.rejects(run(429), is('rate_limited'));
  await assert.rejects(run(529), is('busy'));
  await assert.rejects(run(401, { error: { type: 'authentication_error' } }), (e: unknown) => is('http')(e) && /401, authentication_error/.test((e as Error).message));
  await assert.rejects(run(200, { content: [], stop_reason: 'max_tokens', usage: {} }), is('empty'));
  const capped = new AnthropicLlm({ apiKey: 'k', model: 'claude-sonnet-5-5', maxUsd: 0.000001, fetchImpl: fake([ok('{}'), ok('{}')]).f });
  await capped.complete({ system: 's', prompt: 'p' });
  await assert.rejects(capped.complete({ system: 's', prompt: 'p' }), is('daily_limit'));
  assert.throws(() => new AnthropicLlm({ apiKey: '', model: 'claude-haiku-5-5' }), is('http'));
});
