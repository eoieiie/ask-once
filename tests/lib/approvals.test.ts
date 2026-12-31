// GATE-01, APPR-01, APPR-02, PRIV-01 over HTTP: nothing leaves the team without a person approving this exact content.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStoreDouble, type MemoryStore } from '../../src/desk/store.ts';
import { MekoError } from '../../src/meko/parse.ts';
import { call, withServer } from '../e2e/scene.ts';

const NOTE = { agentId: 'agent-build', kind: 'publish', to: 'status page', content: 'Checkout update ships tonight at 21:00 to 5% of visitors first.' };

test('APPR-01 an agent cannot approve, and a chat "ok" from the person is not an approval', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const a = (await call(base, '/api/actions', NOTE, null)).json;
    assert.equal(a.state, 'waiting');
    assert.equal((await call(base, `/api/actions/${a.id}/approve`, { agentId: 'agent-build' }, null)).status, 403);
    assert.equal((await call(base, `/api/actions/${a.id}/note`, { text: 'ok, ship it' })).status, 200);
    const run = await call(base, `/api/actions/${a.id}/execute`, { agentId: 'agent-build' }, null);
    assert.equal(run.status, 403);
    assert.match(run.json.message, /no_approval/);
  });
});

test('GATE-01 and APPR-02: approved content runs once; edited after approval it is stale until approved again', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const a = (await call(base, '/api/actions', NOTE, null)).json;
    assert.equal((await call(base, `/api/actions/${a.id}/approve`, {})).json.state, 'approved');
    const edited = (await call(base, `/api/actions/${a.id}/edit`, { agentId: 'agent-build', content: NOTE.content + ' Everyone by 22:00.' }, null)).json;
    assert.equal(edited.state, 'waiting');
    assert.notEqual(edited.hash, a.hash);
    const stale = await call(base, `/api/actions/${a.id}/execute`, { agentId: 'agent-build' }, null);
    assert.equal(stale.status, 403);
    assert.match(stale.json.message, /stale/);
    await call(base, `/api/actions/${a.id}/approve`, {});
    assert.equal((await call(base, `/api/actions/${a.id}/execute`, { agentId: 'agent-ops' }, null)).status, 403, 'only the proposing agent runs it');
    const ran = await call(base, `/api/actions/${a.id}/execute`, { agentId: 'agent-build' }, null);
    assert.equal(ran.status, 200);
    assert.equal(ran.json.state, 'executed');
    assert.equal((await call(base, `/api/actions/${a.id}/execute`, { agentId: 'agent-build' }, null)).status, 409, 'it runs once');
    const kinds = (await call(base, '/api/ledger')).json.rows.filter((r: any) => r.subject === a.id).map((r: any) => r.kind);
    assert.deepEqual(kinds, ['action_proposed', 'action_approved', 'trace_saved', 'action_edited', 'execute_refused', 'action_approved', 'trace_saved', 'execute_refused', 'action_executed']);
  });
});

test('a rejected action does not run', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const a = (await call(base, '/api/actions', NOTE, null)).json;
    await call(base, `/api/actions/${a.id}/reject`, {});
    const r = await call(base, `/api/actions/${a.id}/execute`, { agentId: 'agent-build' }, null);
    assert.equal(r.status, 403);
    assert.match(r.json.message, /rejected/);
  });
});

test('PRIV-01 a private fact in outgoing text is blocked, names the memory, and cannot be approved until the agent removes it', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    assert.equal((await call(base, '/api/private', { fact: 'Mina is out Friday afternoon for a dentist appointment.', phrases: ['dentist'] }, 'joon')).status, 200, 'Joon saves his own facts only');
    assert.equal((await call(base, '/api/private', { person: 'mina', fact: 'x', phrases: ['x'] }, 'joon')).status, 403);
    const saved = (await call(base, '/api/private', { fact: 'Mina is out Friday afternoon for a dentist appointment.', phrases: ['dentist'] })).json;
    const mail = { agentId: 'agent-support', kind: 'send', to: 'newsletter', content: 'The sale starts Friday. Replies may be slow: Mina is at the dentist on Friday afternoon.' };
    const a = (await call(base, '/api/actions', mail, null)).json;
    assert.equal(a.state, 'blocked');
    assert.equal(a.privacy.person, 'mina');
    assert.equal(a.privacy.memoryId, saved.memoryId);
    assert.deepEqual(a.privacy.matched, ['dentist']);
    const notes = async (person: string | null) => (await call(base, '/api/state', undefined, person)).json.notes;
    assert.deepEqual((await notes('mina')).map((n: any) => [n.id, n.person, n.phrases]), [[saved.memoryId, 'mina', ['dentist']]], 'her page lists her note');
    assert.deepEqual((await notes('joon')).map((n: any) => n.person), ['joon'], 'his page lists only his');
    assert.deepEqual(await notes(null), [], 'without a signed-in person there are none');
    assert.equal((await call(base, `/api/actions/${a.id}/approve`, {})).status, 409);
    assert.equal((await call(base, `/api/actions/${a.id}/execute`, { agentId: 'agent-support' }, null)).status, 403);
    const fixed = (await call(base, `/api/actions/${a.id}/edit`, { agentId: 'agent-support', content: 'The sale starts Friday. Replies may take a little longer on Friday.' }, null)).json;
    assert.equal(fixed.state, 'waiting');
    assert.equal(fixed.privacy, undefined);
  });
});

test('memory down: the gate cannot check private facts, so the action stays blocked (fail closed)', async () => {
  const down: MemoryStore = {
    label: 'down',
    add: async () => { throw new MekoError('memory_add', 'http_503', ''); },
    search: async () => { throw new MekoError('memory_search', 'http_503', ''); },
    verify: async () => 'saved_not_found',
  };
  await withServer(down, async (base) => {
    const a = (await call(base, '/api/actions', NOTE, null)).json;
    assert.equal(a.state, 'blocked');
    assert.equal(a.blockedReason, 'memory_unavailable');
    assert.equal((await call(base, `/api/actions/${a.id}/execute`, { agentId: 'agent-build' }, null)).status, 403);
  });
});

test('bad action input is refused with 400', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    assert.equal((await call(base, '/api/actions', { ...NOTE, kind: 'tweet' }, null)).status, 400);
    assert.equal((await call(base, '/api/actions', { ...NOTE, agentId: 'agent-nobody' }, null)).status, 400);
    assert.equal((await call(base, '/api/actions', { ...NOTE, content: ' ' }, null)).status, 400);
    assert.equal((await call(base, '/api/actions/action-99/approve', {})).status, 404);
  });
});
