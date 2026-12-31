// Integration tests against a running Meko (local by default). Skipped unless MEKO_URL and MEKO_TOKEN_FILE are set.
// Run: MEKO_URL=http://127.0.0.1:7791/mcp MEKO_TOKEN_FILE=<data>/client.token node --test tests/integration/*.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MekoClient } from '../../src/meko/client.ts';
import { MekoError, contextBuckets } from '../../src/meko/parse.ts';

const url = process.env.MEKO_URL;
const tokenFile = process.env.MEKO_TOKEN_FILE;
const skip = !url || !tokenFile ? 'set MEKO_URL and MEKO_TOKEN_FILE to run' : false;
const client = () => new MekoClient({ url: url!, token: readFileSync(tokenFile!, 'utf8').trim() });
const stamp = Date.now().toString(36);
let seq = 0; // datapack names must be unique per account (Meko answers CONFLICT otherwise)

async function newDatapack(c: MekoClient, name: string): Promise<string> {
  const boot = (await c.call('conversation_create', { agent_id: 'setup', title: 'setup' })) as { id: string };
  const dp = (await c.call('datapack_create', { name: `${name}-${stamp}-${++seq}`, conversation_id: boot.id })) as { datapack_id: string };
  assert.ok(dp.datapack_id, 'datapack id');
  return dp.datapack_id;
}

test('TRACE-01 live: a call without conversation_id fails loudly, not silently', { skip }, async () => {
  const c = client();
  await assert.rejects(c.call('memory_add', { text: 'x', agent_id: 'a' }), (e: unknown) => e instanceof MekoError && e.code === 'conversation_id_required');
});

test('ASK-05 live: a decision saved by one agent is found by another agent asking in other words', { skip }, async () => {
  const c = client();
  const team = await newDatapack(c, 'team');
  const id = await c.memoryAdd(team, 'mina-ops', 'Team decision (approved by Mina): register new developer platform accounts with the team address team@example.com.', { type: 'decision', status: 'approved' });
  assert.equal(await c.verifyRecall(team, 'joon-dev', id, 'Which email address should I use to sign up for a new developer platform?', [0, 1000, 3000]), 'remembered');
});

test('FEED-06 live: a rule kept in Mina\'s own datapack is not found by an agent searching the team datapack', { skip }, async () => {
  const c = client();
  const team = await newDatapack(c, 'team');
  const minaOnly = await newDatapack(c, 'mina');
  await c.memoryAdd(minaOnly, 'mina-ops', 'Question rule for Mina: offer at most two options and say what changes for each.', { type: 'question_rule', scope: 'personal', person: 'mina' });
  const fromTeam = await c.memorySearch(team, 'joon-dev', 'How should questions to Mina be written?', 5);
  assert.equal(fromTeam.filter((h) => h.memory.includes('Question rule for Mina')).length, 0);
  const fromMina = await c.memorySearch(minaOnly, 'mina-ops', 'How should questions to Mina be written?', 5);
  assert.ok(fromMina.some((h) => h.memory.includes('Question rule for Mina')));
});

test('FEED-03 live: a promoted team rule shows up in the knowledge bucket of context search', { skip }, async () => {
  const c = client();
  const team = await newDatapack(c, 'team');
  const id = await c.memoryAdd(team, 'mina-ops', 'Team question rule: never use abbreviations in questions to people.', { type: 'question_rule', scope: 'team' });
  const conv = await c.conversationFor(team, 'mina-ops');
  const pr = (await c.call('memory_promote', { memory_ids: [id], agent_id: 'mina-ops', datapack_id: team, conversation_id: conv })) as { inserted_ids: string[] };
  assert.deepEqual(pr.inserted_ids, [id]);
  const convJ = await c.conversationFor(team, 'joon-dev');
  const b = contextBuckets(await c.call('context_search', { query: 'How should questions to people be written?', agent_id: 'joon-dev', datapack_id: team, conversation_id: convJ, limit: 5 }));
  assert.ok(b.knowledge.some((k) => k.text.includes('never use abbreviations')));
});
