// Decisions that come back: does the desk follow what the team already decided when an agent asks again with options of
// its own, and does it still ask when something new could change the choice? Cases: src/measure/again.ts.
// CHECK=waiting asks the same cases while the first question still waits: does the second agent's question join its card?
// SET picks the cases: held (the default), fresh, twin, dev, several of them (fresh,twin) or all.
// Run: GEMINI_KEY_FILE=<key file> node scripts/again_check.ts   (free Gemini tier, one call per case; needs no Meko)
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GeminiLlm } from '../src/llm/gemini.ts';
import { BudgetLlm } from '../src/llm/budget.ts';
import { modelJudge } from '../src/llm/judge.ts';
import { AGAIN, checkAgain, checkWaiting } from '../src/measure/again.ts';

const git = (c: string) => { try { return execSync(`git ${c}`, { encoding: 'utf8' }).trim(); } catch { return ''; } };
const atStart = { commit: git('rev-parse --short HEAD'), dirty: git('status --porcelain --untracked-files=no') !== '' };
const stamp = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_');
const runs = fileURLToPath(new URL('../docs/runs/', import.meta.url));
const check = process.env.CHECK === 'waiting' ? 'waiting' : 'again', set = process.env.SET ?? 'held', model = process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite', tape = process.env.LLM_TAPE ?? `${runs}${check}_${stamp}_tape.json`;
const llm = new BudgetLlm(new GeminiLlm({ apiKey: readFileSync(process.env.GEMINI_KEY_FILE!, 'utf8').trim(), model, maxCallsPerDay: 80 }), { file: tape, gapMs: Number(process.env.GEMINI_GAP_MS ?? 4500), maxCalls: 80 });
const results = await (check === 'waiting' ? checkWaiting : checkAgain)(modelJudge(llm), AGAIN.filter((c) => set === 'all' || set.split(',').includes(c.set)));
const score = (kind: string, from = results) => { const xs = from.filter((r) => r.kind === kind); return { cases: xs.length, right: xs.filter((r) => r.right).length }; };
const out = { at: new Date().toISOString(), ...atStart, model: llm.label, check, set, calls: llm.sent, summary: { same: score('same'), other: score('other'), new: score('new') },
  bySet: Object.fromEntries([...new Set(results.map((r) => r.set))].map((s) => { const xs = results.filter((r) => r.set === s); return [s, { same: score('same', xs), other: score('other', xs), new: score('new', xs) }]; })), results };
const file = process.env.OUT ?? `${runs}${check}_${stamp}.json`;
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
for (const r of results.filter((x) => !x.right)) console.log(`not as expected: ${r.id} (${r.kind}) ${r.did}. ${r.why}`);
console.log(JSON.stringify(out.summary), `calls ${llm.sent.calls}`, 'wrote', file.split('/').slice(-3).join('/'));
