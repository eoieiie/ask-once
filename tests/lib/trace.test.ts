// TRACE-03 audit report, TRACE-04 replay, ASK-02 merge, MEAS-01 live numbers, and who may answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MemoryStoreDouble, type MemoryStore } from '../../src/desk/store.ts';
import { MekoError } from '../../src/meko/parse.ts';
import { call, runFirstScene, withServer } from '../e2e/scene.ts';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

test('TRACE-03 the audit report is saved as a file, read back by sha256, and holds the five panels and the ledger', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const scene = await runFirstScene(base);
    const rep = (await call(base, `/api/cards/${scene.second}/report`, {})).json;
    assert.equal(rep.sha256, sha(rep.text));
    assert.equal(rep.file.verified, true);
    assert.match(rep.text, /## 2\. Question rules found/);
    assert.match(rep.text, /rule approved/);
    assert.match(rep.text, /Ledger chain intact/);
    const back = (await call(base, `/api/reports/${rep.sha256}`)).json;
    assert.equal(back.text, rep.text);
    assert.equal(back.intact, true);
    assert.equal((await call(base, `/api/reports/${'0'.repeat(64)}`)).status, 404);
  });
});

test('TRACE-04 replaying the recorded card gives the same result', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const scene = await runFirstScene(base);
    for (const id of [scene.first, scene.second]) {
      const r = (await call(base, `/api/cards/${id}/replay`)).json;
      assert.equal(r.same, true, JSON.stringify(r.checks));
    }
  });
});

test('ASK-02 two agents asking the same decision become one card with both names, counted once', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const a = (await call(base, '/api/ask', { agentId: 'agent-support' })).json;
    const b = (await call(base, '/api/ask', { agentId: 'agent-finance' })).json;
    assert.equal(b.card.id, a.card.id);
    assert.deepEqual(b.card.askedBy, ['agent-support', 'agent-finance']);
    const s = (await call(base, '/api/state')).json;
    assert.equal(s.cards.length, 1);
    const n = (await call(base, '/api/numbers')).json.live.people[0];
    assert.equal(n.asked, 2);
    assert.equal(n.cards, 1);
    assert.equal(n.merged, 1);
    const why = (await call(base, `/api/cards/${a.card.id}/why`)).json;
    assert.match(why[2].lines.join(' '), /Books agent asked the same thing, so Mina saw one card and one answer covers both/);
  });
});

test('MEAS-01 live numbers after the first scene: one failed, one decided first time, one card fixed by a rule', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    await runFirstScene(base);
    const n = (await call(base, '/api/numbers')).json.live;
    const mina = n.people.find((p: any) => p.person === 'mina');
    assert.equal(mina.answered, 2);
    assert.equal(mina.decidedFirstTime, 1);
    assert.equal(mina.reAsks, 1);
    assert.equal(mina.rewrittenByRules, 1);
    assert.equal(n.rulesApproved, 1);
    assert.equal(n.ledger.ok, true);
    assert.equal(typeof mina.medianChooseMs, 'number');
  });
});

test('only the person a card is for can open or answer it; agents cannot answer for them', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const c = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
    assert.equal((await call(base, `/api/cards/${c.card.id}/answer`, { kind: 'option', optionId: 'canary' }, null)).status, 403);
    assert.equal((await call(base, `/api/cards/${c.card.id}/answer`, { kind: 'option', optionId: 'canary' }, 'joon')).status, 403);
    assert.equal((await call(base, `/api/cards/${c.card.id}/open`, {}, 'joon')).status, 403);
    const o = (await call(base, `/api/cards/${c.card.id}/open`, {})).json;
    assert.ok(o.openedAt);
  });
});

test('memory search down while asking: the card is still asked, marked as asked without rules', async () => {
  const store = new MemoryStoreDouble();
  const down: MemoryStore = { label: 'down', add: store.add.bind(store), verify: store.verify.bind(store), search: async () => { throw new MekoError('memory_search', 'http_503', ''); } };
  await withServer(down, async (base) => {
    const c = (await call(base, '/api/ask', { agentId: 'agent-ops' })).json;
    assert.equal(c.state, 'shown');
    assert.equal(c.memory, 'unknown');
    const why = (await call(base, `/api/cards/${c.card.id}/why`)).json;
    assert.match(why[1].lines[0], /Memory did not answer/);
  });
});
