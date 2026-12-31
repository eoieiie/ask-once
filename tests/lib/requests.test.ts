// HAND-01, TEXT-01, EVID-01, CLAIM-01, LEDG-02: agents asking each other for work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Desk } from '../../src/desk/desk.ts';
import { DeskDb } from '../../src/desk/db.ts';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import { RECEIVED, STALL_MS } from '../../src/desk/requests.ts';
import { call, withServer } from '../e2e/scene.ts';

const TEXT = 'Hold tonight\'s checkout release until the 1-hour price refresh is live.\nThen tell me the release time. 가격 갱신 먼저, 배포는 그다음 ✅';

test('TEXT-01 and HAND-01: the full text comes back with the same length and fingerprint; accepting says only "Received."', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const r = (await call(base, '/api/requests', { from: 'agent-ops', to: 'agent-build', text: TEXT }, null)).json;
    assert.equal(r.state, 'new');
    assert.equal(r.chars, [...TEXT].length);
    const back = (await call(base, `/api/requests/${r.id}`)).json;
    assert.equal(back.request.text, TEXT);
    assert.equal(back.intact, true);
    const acc = (await call(base, `/api/requests/${r.id}/accept`, { by: 'agent-build' }, null)).json;
    assert.equal(acc.state, 'accepted');
    assert.deepEqual(acc.messages.map((m: any) => m.text), [RECEIVED]);
    assert.equal((await call(base, `/api/requests/${r.id}/accept`, { by: 'agent-ops' }, null)).status, 403, 'only the receiver accepts');
  });
});

test('CLAIM-01 and EVID-01: no "done" talk before done, and done needs evidence', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const r = (await call(base, '/api/requests', { from: 'agent-ops', to: 'agent-build', text: TEXT }, null)).json;
    assert.equal((await call(base, `/api/requests/${r.id}/finish`, { by: 'agent-build', evidence: ['x'] }, null)).status, 409, 'cannot finish before accepting');
    await call(base, `/api/requests/${r.id}/accept`, { by: 'agent-build' }, null);
    const claim = await call(base, `/api/requests/${r.id}/say`, { by: 'agent-build', text: 'Done, the release is held.' }, null);
    assert.equal(claim.status, 403);
    assert.match(claim.json.message, /CLAIM-01/);
    assert.equal((await call(base, `/api/requests/${r.id}/say`, { by: 'agent-build', text: 'Waiting for the price refresh to finish.' }, null)).status, 200);
    const bare = await call(base, `/api/requests/${r.id}/finish`, { by: 'agent-build', evidence: [' '] }, null);
    assert.equal(bare.status, 400);
    assert.match(bare.json.message, /EVID-01/);
    const done = (await call(base, `/api/requests/${r.id}/finish`, { by: 'agent-build', evidence: ['release log: held at 20:40', 'price refresh job 1h: live 20:52'] }, null)).json;
    assert.equal(done.state, 'done');
    assert.equal(done.evidence.length, 2);
    assert.equal((await call(base, `/api/requests/${r.id}/decline`, { by: 'agent-build', reason: 'late' }, null)).status, 409);
  });
});

test('LEDG-02 an agent stops half-way; another agent picks it up from the record with the full text and every step', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const r = (await call(base, '/api/requests', { from: 'agent-ops', to: 'agent-build', text: TEXT }, null)).json;
    await call(base, `/api/requests/${r.id}/accept`, { by: 'agent-build' }, null);
    assert.equal((await call(base, `/api/requests/${r.id}/takeover`, { by: 'agent-support' }, null)).status, 409, 'no takeover while the agent is still working');
    await call(base, `/api/requests/${r.id}/say`, { by: 'agent-build', text: 'Paused the release job.' }, null);
    await call(base, `/api/requests/${r.id}/stop`, { by: 'agent-build' }, null);
    const t = (await call(base, `/api/requests/${r.id}/takeover`, { by: 'agent-support' }, null)).json;
    assert.equal(t.intact, true);
    assert.equal(t.request.to, 'agent-support');
    assert.equal(t.request.text, TEXT);
    assert.deepEqual(t.trail.map((x: any) => x.kind), ['request_new', 'request_accepted', 'takeover_refused', 'request_message', 'agent_stopped', 'request_taken_over']);
    assert.deepEqual(t.request.messages.map((m: any) => m.text), [RECEIVED, 'Paused the release job.', RECEIVED]);
    assert.equal((await call(base, `/api/requests/${r.id}/finish`, { by: 'agent-build', evidence: ['x'] }, null)).status, 403, 'the stopped agent no longer owns it');
    assert.equal((await call(base, `/api/requests/${r.id}/finish`, { by: 'agent-support', evidence: ['release log: held'] }, null)).json.state, 'done');
  });
});

test('LEDG-02 silence counts as stopped: after 30 minutes without an update another agent can take over', () => {
  let t = Date.parse('2026-12-20T09:00:00Z');
  const desk = new Desk(new MemoryStoreDouble(), () => new Date(t), new DeskDb());
  const r = desk.requests.create('agent-ops', 'agent-build', TEXT);
  desk.requests.accept(r.id, 'agent-build');
  assert.throws(() => desk.requests.takeover(r.id, 'agent-support'), /still working/);
  t += STALL_MS + 1000;
  assert.equal(desk.requests.takeover(r.id, 'agent-support').request.to, 'agent-support');
});

test('bad request input is refused', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    assert.equal((await call(base, '/api/requests', { from: 'agent-ops', to: 'agent-ops', text: 'x' }, null)).status, 400);
    assert.equal((await call(base, '/api/requests', { from: 'agent-ops', to: 'agent-nobody', text: 'x' }, null)).status, 400);
    assert.equal((await call(base, '/api/requests', { from: 'agent-ops', to: 'agent-build', text: '' }, null)).status, 400);
    assert.equal((await call(base, '/api/requests/request-9/accept', { by: 'agent-build' }, null)).status, 404);
  });
});
