// LEDG-01 and restart: the desk keeps everything in SQLite, the ledger only grows and notices edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeskDb } from '../../src/desk/db.ts';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import { call, runFirstScene, withServer } from '../e2e/scene.ts';

test('LEDG-01 the ledger refuses UPDATE and DELETE, and a row changed behind its back breaks the chain', () => {
  const db = new DeskDb();
  db.append('person:mina', 'rule_approved', 'rule-3', { x: 1 }, '2026-12-20T09:00:00Z');
  db.append('agent:agent-ops', 'card_shown', 'card-4', { y: 2 }, '2026-12-20T09:00:01Z');
  assert.deepEqual(db.verifyLedger(), { ok: true, rows: 2 });
  assert.throws(() => db.unsafeExec("UPDATE ledger SET body = '{}' WHERE seq = 1"), /append-only/);
  assert.throws(() => db.unsafeExec('DELETE FROM ledger WHERE seq = 2'), /append-only/);
  db.unsafeExec('DROP TRIGGER ledger_no_update');
  db.unsafeExec(`UPDATE ledger SET actor = 'agent:agent-ops' WHERE seq = 1`);
  const v = db.verifyLedger();
  assert.equal(v.ok, false);
  assert.equal(v.ok === false && v.seq, 1);
});

test('restart: a new server on the same file shows the same cards and rules, and the next agent still gets the rule', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ask-once-'));
  const file = join(dir, 'desk.sqlite');
  const memory = new MemoryStoreDouble(); // stands in for Meko, which keeps its own data across restarts
  try {
    let db = new DeskDb(file);
    const before = await withServer(memory, async (base) => {
      const first = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
      await call(base, `/api/cards/${first.card.id}/answer`, { kind: 'dont_know' });
      const f = (await call(base, '/api/state')).json.failures[0];
      const cand = (await call(base, `/api/failures/${f.id}/cause`, { cause: 'unfamiliar_words', words: ['p95', 'canary'] })).json;
      await call(base, `/api/rules/${cand.id}/approve`, {});
      await call(base, '/api/private', { fact: 'Mina is out Friday afternoon for a dentist appointment.', phrases: ['dentist'] });
      return (await call(base, '/api/state')).json;
    }, db);
    db.close();

    db = new DeskDb(file);
    await withServer(memory, async (base) => {
      const after = (await call(base, '/api/state')).json;
      assert.equal(after.notes.length, 1);
      assert.deepEqual(after.notes, before.notes);
      assert.equal(after.run, before.run);
      assert.deepEqual(after.cards, before.cards);
      assert.deepEqual(after.rules, before.rules);
      assert.equal(after.ledgerRows, before.ledgerRows);
      const next = (await call(base, '/api/ask', { agentId: 'agent-ops' })).json;
      assert.notEqual(next.card.id, before.cards[0].card.id, 'ids keep counting after a restart');
      assert.deepEqual(next.rulesFound.map((r: any) => r.id), [before.rules[0].id]);
      assert.equal(next.state, 'shown');
      const ledger = (await call(base, '/api/ledger')).json;
      assert.equal(ledger.chain.ok, true);
    }, db);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reset starts a new run: the page is empty again, the old run stays in the ledger', async () => {
  const db = new DeskDb();
  await withServer(new MemoryStoreDouble(), async (base) => {
    await runFirstScene(base);
    const rowsBefore = db.ledger({ allRuns: true }).length;
    await call(base, '/api/reset', {});
    const s = (await call(base, '/api/state')).json;
    assert.equal(s.cards.length, 0);
    assert.equal(s.rules.length, 0);
    assert.equal(db.ledger({ allRuns: true }).length, rowsBefore);
    assert.equal(db.verifyLedger().ok, true);
  }, db);
});
