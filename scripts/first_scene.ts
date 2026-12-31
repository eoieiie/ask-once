// First scene timing: a question with words the person does not know fails, she names the cause and approves a rule,
// and the next agent's question comes back from memory already rewritten by that rule. No model, no waiting for people.
// Run: bash scripts/with_meko.sh bash -c 'PORT=7813 ASK_ONCE_DB=/tmp/first_scene.sqlite node src/server.ts & sleep 2; BASE=http://127.0.0.1:7813 node scripts/first_scene.ts; kill %1'
import { writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://127.0.0.1:7813';
const RUNS = Number(process.env.RUNS ?? 5);
async function call(path: string, body?: unknown) {
  const res = await fetch(BASE + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-ask-once-person': 'mina' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`);
  return res.json();
}
const git = (cmd: string) => { try { return execSync(`git ${cmd}`, { encoding: 'utf8' }).trim(); } catch { return ''; } };
const commit = git('rev-parse --short HEAD'), dirty = git('status --porcelain --untracked-files=no') !== '';

const runs = [];
for (let i = 0; i < RUNS; i++) {
  await call('/api/reset', {});
  const t = [performance.now()];
  const first = await call('/api/ask', { agentId: 'agent-build' });
  await call(`/api/cards/${first.card.id}/open`, {});
  t.push(performance.now());
  const failed = await call(`/api/cards/${first.card.id}/answer`, { kind: 'text', text: "I don't get it. What is a canary? What is p95?" });
  const cand = await call(`/api/failures/${failed.failureId}/cause`, { cause: 'unfamiliar_words', words: ['canary', 'p95', 'blast radius'] });
  t.push(performance.now());
  await call(`/api/rules/${cand.id}/approve`, { text: 'Use plain words. I do not know canary, p95 or blast radius.' });
  t.push(performance.now());
  const second = await call('/api/ask', { agentId: 'agent-ops' });
  t.push(performance.now());
  const why = await call(`/api/cards/${second.card.id}/why`);
  const ruleBack = JSON.stringify(why).includes('Use plain words');
  const ms = (a: number, b: number) => Math.round(t[b]! - t[a]!);
  runs.push({ first: first.card.id, second: second.card.id, ruleCameBackFromMemory: ruleBack, ms: { total: ms(0, 4), firstQuestion: ms(0, 1), failedAnswerAndCause: ms(1, 2), approveRule: ms(2, 3), askWithRule: ms(3, 4) } });
  console.log(`run ${i + 1}: ${ms(0, 4)} ms, rule came back from memory: ${ruleBack}`);
}
const totals = runs.map((r) => r.ms.total).sort((a, b) => a - b);
const state = await call('/api/state');
const out = { at: new Date().toISOString(), commit, dirty, store: state.store, runs: RUNS, medianMs: totals[Math.floor(totals.length / 2)], allRulesCameBack: runs.every((r) => r.ruleCameBackFromMemory), details: runs };
const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-: ]/g, '').slice(0, 12);
const file = fileURLToPath(new URL(`../docs/runs/first_scene_${stamp.slice(0, 8)}_${stamp.slice(8)}.json`, import.meta.url));
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log('wrote', file.split('/').slice(-3).join('/'), `median ${out.medianMs} ms of ${RUNS}, store ${out.store}, all rules came back: ${out.allRulesCameBack}`);
