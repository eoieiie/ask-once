// Tasks 5-7 against a running Meko (local by default). Skipped unless MEKO_URL and MEKO_TOKEN_FILE are set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { MekoClient } from '../../src/meko/client.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeskDb } from '../../src/desk/db.ts';
import { storeFromEnv } from '../../src/server.ts';
import { call, runFirstScene, withServer } from '../e2e/scene.ts';

const skip = !process.env.MEKO_URL || !process.env.MEKO_TOKEN_FILE ? 'set MEKO_URL and MEKO_TOKEN_FILE to run' : false;

test('TRACE-03 live: the audit report is stored as a Meko file and read back with the same sha256', { skip }, async () => {
  const db = new DeskDb();
  const store = storeFromEnv(process.env, db);
  await withServer(store, async (base) => {
    const scene = await runFirstScene(base);
    const rep = (await call(base, `/api/cards/${scene.second}/report`, {})).json;
    assert.equal(rep.file.error, undefined, rep.file.error);
    assert.equal(rep.file.where, `Mina's own memory in ${store.label}`, 'it quotes a rule only Mina may read, so it stays with her');
    assert.equal(rep.file.verified, true);
  }, db);
});

test('PRIV-01 live: a private fact saved in the person\'s datapack blocks an outgoing text that leaks it', { skip }, async () => {
  const db = new DeskDb();
  await withServer(storeFromEnv(process.env, db), async (base) => {
    const saved = (await call(base, '/api/private', { fact: 'Mina is out Friday afternoon for a dentist appointment.', phrases: ['dentist'] })).json;
    const leak = (await call(base, '/api/actions', { agentId: 'agent-support', kind: 'send', to: 'newsletter', content: 'Replies may be slow: Mina is at the dentist on Friday.' }, null)).json;
    assert.equal(leak.state, 'blocked');
    assert.equal(leak.privacy.memoryId, saved.memoryId);
    const clean = (await call(base, '/api/actions', { agentId: 'agent-support', kind: 'send', to: 'newsletter', content: 'The sale starts Friday at 9:00.' }, null)).json;
    assert.equal(clean.state, 'waiting');
  }, db);
});

test('restart live: same SQLite file and same Meko datapacks, so the next agent still gets the approved rule', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ask-once-live-'));
  const file = join(dir, 'desk.sqlite');
  try {
    let db = new DeskDb(file);
    const ruleId = await withServer(storeFromEnv(process.env, db), async (base) => {
      const first = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
      const failed = (await call(base, `/api/cards/${first.card.id}/answer`, { kind: 'dont_know' })).json;
      const cand = (await call(base, `/api/failures/${failed.failureId}/cause`, { cause: 'unfamiliar_words', words: ['p95', 'canary'] })).json;
      const rule = (await call(base, `/api/rules/${cand.id}/approve`, {})).json;
      assert.equal(rule.recall, 'remembered');
      return rule.id as string;
    }, db);
    db.close();
    db = new DeskDb(file);
    await withServer(storeFromEnv(process.env, db), async (base) => {
      const next = (await call(base, '/api/ask', { agentId: 'agent-ops' })).json;
      assert.deepEqual(next.rulesFound.map((r: any) => r.id), [ruleId]);
      assert.equal(next.state, 'shown');
    }, db);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('TRACE-01 live: each decision is a Meko conversation turn that reads back with its reasoning and steps', { skip }, async () => {
  const db = new DeskDb();
  const store = storeFromEnv(process.env, db);
  await withServer(store, async (base) => {
    const asked = (await call(base, '/api/ask', { agentId: 'agent-ops' })).json;
    const done = (await call(base, `/api/cards/${asked.card.id}/answer`, { kind: 'option', optionId: 'hour' })).json;
    assert.equal(done.state, 'decided');
    assert.ok(done.trace, 'the card names its trace');
    const client = new MekoClient({ url: process.env.MEKO_URL!, token: readFileSync(process.env.MEKO_TOKEN_FILE!, 'utf8').trim() });
    const conv = (await client.call('conversation_get', { conversation_id: done.trace.conversationId, datapack_id: done.trace.datapackId, agent_id: 'agent-ops', include_messages: true, limit: 20 })) as { messages: Array<Record<string, any>> };
    const turn = conv.messages.find((m) => m.message_id === done.trace.messageId)!;
    assert.ok(turn, 'Meko returns the turn');
    assert.equal(turn.output, 'Mina chose "Shorten to 1 hour".');
    assert.match(turn.reasoning, /recommended option in one answer/);
    assert.ok(Array.isArray(turn.plan) && turn.plan.length >= 2);
    const meta = typeof turn.metadata === 'string' ? JSON.parse(turn.metadata) : turn.metadata;
    assert.equal(meta.kind, 'decided');
    assert.equal(meta.card_id, asked.card.id);
    const rows = (await call(base, '/api/ledger')).json.rows.filter((r: any) => r.kind === 'trace_saved' && r.subject === asked.card.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].body.messageId, done.trace.messageId);
  }, db);
});
