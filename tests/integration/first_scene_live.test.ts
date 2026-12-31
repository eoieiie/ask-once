// SCENE-01 against a running Meko (local by default). Skipped unless MEKO_URL and MEKO_TOKEN_FILE are set.
// Writes the measured timings to RUN_LOG if set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { storeFromEnv } from '../../src/server.ts';
import { runFirstScene, withServer } from '../e2e/scene.ts';

const skip = !process.env.MEKO_URL || !process.env.MEKO_TOKEN_FILE ? 'set MEKO_URL and MEKO_TOKEN_FILE to run' : false;

test('SCENE-01 live: "don\'t know" -> approved rule -> another agent\'s unseen question is fixed and decided once, on real Meko', { skip }, async () => {
  const store = storeFromEnv();
  assert.notEqual(store.label, 'this demo');
  const out = await withServer(store, runFirstScene);
  if (process.env.RUN_LOG) writeFileSync(process.env.RUN_LOG, JSON.stringify({ at: new Date().toISOString(), store: store.label, ...out }, null, 2));
});
