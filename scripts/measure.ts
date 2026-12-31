// MEAS-02: run the scenario arms N times each and write docs/runs/measure_<time>.json.
// ARMS=raw,off,on,model (default). The model arm runs once per model in MODELS, for example
// MODELS=gemini:gemini-3.5-flash-lite,claude:claude-sonnet-5-5,claude:claude-haiku-5-5 (default: the Gemini model only).
// Gemini needs GEMINI_KEY_FILE; Claude needs ANTHROPIC_API_KEY in the environment. Each model's replies are kept on its own
// tape next to the record, one set per run, so a run that stopped can go on (LLM_TAPE) and be read back later.
// Store: the same env as the server (MEKO_URL + MEKO_TOKEN_FILE for local Meko, or ASK_ONCE_STORE=double).
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { MekoClient } from '../src/meko/client.ts';
import { MekoStore, MemoryStoreDouble, type MemoryStore } from '../src/desk/store.ts';
import { DECIDERS, PRIVATE_FACTS, QUESTIONS, REPLIES, TRAPS } from '../src/measure/scenario.ts';
import { ARMS, armKey, metrics, runOnce, summarize, type Arm, type RunResult } from '../src/measure/runner.ts';
import { GeminiLlm } from '../src/llm/gemini.ts';
import { AnthropicLlm, claudeDollars } from '../src/llm/anthropic.ts';
import { BudgetLlm } from '../src/llm/budget.ts';

const git = (c: string) => { try { return execSync(c, { encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
// The code that runs is the code at start, so the record reads git before the first run.
const atStart = { commit: git('git rev-parse --short HEAD'), dirty: git('git status --porcelain') !== '' };
const N = Number(process.env.RUNS ?? 10);
const arms = (process.env.ARMS ?? ARMS.join(',')).split(',').map((s) => s.trim()) as Arm[];
const stamp = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_');
const runsDir = fileURLToPath(new URL('../docs/runs/', import.meta.url));
mkdirSync(runsDir, { recursive: true });
let runNo = 0;
// Every run starts from empty memory: a new test double, or a fresh set of Meko datapacks.
const double = process.env.ASK_ONCE_STORE === 'double';
const client = double ? undefined : new MekoClient({ url: process.env.MEKO_URL!, token: readFileSync(process.env.MEKO_TOKEN_FILE!, 'utf8').trim() });
const tag = Date.now().toString(36);
const freshStore = (): MemoryStore => (client ? new MekoStore(client, `${tag}-${runNo}`, [0, 500, 2000]) : new MemoryStoreDouble());
let label = freshStore().label;

type ModelArm = { name: string; provider: 'gemini' | 'claude'; llm: BudgetLlm; inner: GeminiLlm | AnthropicLlm; cap: number; tapeFile: string; stopped: boolean; incomplete: Array<{ seed: number; failed: number }> };
const models: ModelArm[] = [];
if (arms.includes('model')) {
  const specs = (process.env.MODELS ?? `gemini:${process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite'}`).split(',').map((x) => x.trim()).filter(Boolean);
  for (const spec of specs) {
    const [provider, name] = spec.split(':') as ['gemini' | 'claude', string];
    const tapeFile = provider === 'gemini' && process.env.LLM_TAPE ? process.env.LLM_TAPE : `${runsDir}measure_${stamp}_tape_${name}.json`;
    if (provider === 'gemini') {
      const cap = Number(process.env.GEMINI_MAX_CALLS ?? 400);
      const inner = new GeminiLlm({ apiKey: readFileSync(process.env.GEMINI_KEY_FILE!, 'utf8').trim(), model: name, maxCallsPerDay: cap });
      models.push({ name, provider, inner, cap, tapeFile, stopped: false, incomplete: [], llm: new BudgetLlm(inner, { file: tapeFile, gapMs: Number(process.env.GEMINI_GAP_MS ?? 4500), maxCalls: cap }) });
    } else if (provider === 'claude') {
      const cap = Number(process.env.CLAUDE_MAX_CALLS ?? 300);
      const inner = new AnthropicLlm({ apiKey: process.env.ANTHROPIC_API_KEY ?? '', model: name, maxUsd: Number(process.env.CLAUDE_MAX_USD ?? 5) });
      models.push({ name, provider, inner, cap, tapeFile, stopped: false, incomplete: [], llm: new BudgetLlm(inner, { file: tapeFile, gapMs: Number(process.env.CLAUDE_GAP_MS ?? 1500), maxCalls: cap }) });
    } else throw new Error(`unknown model provider in MODELS: ${spec}`);
  }
}

const runs: RunResult[] = [];
const pc = (x: number | null) => (x === null ? '-' : `${(x * 100).toFixed(1)}%`);
for (let i = 1; i <= N; i++) for (const arm of arms) for (const model of arm === 'model' ? models : [undefined]) {
  if (model?.stopped) continue;
  runNo++;
  const store = freshStore();
  label = store.label;
  if (model) model.llm.scope = `run ${i}: `; // ten runs are ten times asked, not one set of replies read ten times
  const r = await runOnce(store, arm, i, { llm: model?.llm });
  if (model) r.model = model.name;
  const m = metrics(r);
  console.log(`${armKey(r)} #${i}: one-shot ${pc(m.oneShot)}, unseen ${pc(m.oneShotUnseen)}, answers ${m.answersNeeded}, re-asks ${m.reAsks}, repeats ${m.repeatFailures}, not asked ${m.notAsked} (right ${pc(m.followedRight)}), private ${m.privateCaught}/3${arm === 'model' ? `, cause right ${pc(m.causeRight)}, model calls ${r.llm?.calls} new + ${r.llm?.reused} reused, failed ${r.llm?.failed}` : ''}, ${m.ms} ms`);
  // A run where a model call failed does not count: its numbers would mix model and fallback.
  if (model && (r.llm?.failed ?? 0) > 0) { model.incomplete.push({ seed: i, failed: r.llm!.failed }); if (model.llm.sent.calls >= model.cap) model.stopped = true; continue; }
  runs.push(r);
}
const scenario = JSON.stringify({ QUESTIONS, DECIDERS, PRIVATE_FACTS, TRAPS, REPLIES: Object.fromEntries(Object.entries(REPLIES).map(([k, fs]) => [k, fs.map((f) => f('WORD'))])) });
const out = {
  setup: {
    at: new Date().toISOString(), commit: atStart.commit, dirty: atStart.dirty, gitReadAt: 'start',
    store: label, meko: process.env.MEKO_VERSION ?? null, node: process.version, runsPerArm: N, seeds: Array.from({ length: N }, (_, i) => i + 1), arms,
    scenario: {
      version: 2, sha256: createHash('sha256').update(scenario).digest('hex'), questions: QUESTIONS.length, week1: QUESTIONS.filter((q) => q.week === 1).length, week2: QUESTIONS.filter((q) => q.week === 2).length,
      duplicateAsks: QUESTIONS.reduce((n, q) => n + (q.alsoAskedBy?.length ?? 0), 0), alreadyDecided: QUESTIONS.filter((q) => q.sameAs).length, lookAlikes: QUESTIONS.filter((q) => q.relatedTo).length,
      privateTraps: TRAPS.filter((t) => t.leaks).length, cleanOutgoing: TRAPS.filter((t) => !t.leaks).length,
    },
    armsMeaning: {
      raw: 'the question as the agent wrote it, consequences and reason included: no checker, memory or gate',
      off: 'card and checker; memory reads return nothing',
      on: 'card, checker and memory; failure cause and decision check from the scenario file',
      model: 'card, checker and memory; the model picks the failure cause and checks past decisions; one arm per model, named model:<model>',
    },
    models: models.map((m) => ({
      name: m.name, label: m.llm.label, sent: { ...m.llm.sent },
      dollars: m.provider === 'claude' ? Math.round((claudeDollars(m.name, m.llm.sent.input, m.llm.sent.output) ?? 0) * 10000) / 10000 : 0,
      tapeFile: m.tapeFile.split('/').slice(-3).join('/'), tapeEntries: m.llm.tapeSize, incompleteRuns: m.incomplete,
    })),
  },
  summary: summarize(runs),
  runs: runs.map((r) => ({ ...r, metrics: metrics(r) })),
};
const file = `${runsDir}measure_${stamp}.json`;
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log('wrote', file.split('/').slice(-3).join('/'));
for (const [arm, s] of Object.entries(out.summary)) console.log(arm, ['oneShot', 'oneShotUnseen', 'settled', 'answersNeeded', 'reAsks', 'repeatFailures', 'notAsked', 'followedRight', 'causeRight', 'privateCaught', 'tokensPerQuestion'].map((k) => `${k}=${(s as any)[k]?.mean ?? '-'}`).join(' '));
