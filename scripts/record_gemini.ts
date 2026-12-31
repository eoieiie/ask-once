// One real call per demo reply to see the reply shape, recorded for the parser tests.
// Run: GEMINI_KEY_FILE=.secrets/gemini.key node scripts/record_gemini.ts   (fictional data only, free tier)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GeminiLlm } from '../src/llm/gemini.ts';
import { RecordingLlm } from '../src/llm/recorded.ts';
import { suggestCause } from '../src/llm/cause.ts';
import { buildAgent } from '../src/desk/agents.ts';
import { QUESTIONS } from '../src/measure/scenario.ts';

const key = readFileSync(process.env.GEMINI_KEY_FILE!, 'utf8').trim();
const llm = new RecordingLlm(new GeminiLlm({ apiKey: key, model: process.env.GEMINI_MODEL, maxCallsPerDay: 10 }), fileURLToPath(new URL('../tests/llm/gemini_recorded.json', import.meta.url)));
const now = new Date('2026-12-20T09:00:00Z');
const demo = { ...buildAgent.draft(now), id: 'card-1' };
const j1 = QUESTIONS.find((q) => q.id === 'j1')!;
const joon = { id: 'card-j1', recipient: 'joon', askedBy: [j1.agentId], situation: j1.situation, options: j1.options, recommendation: { optionId: j1.recommend, reason: j1.reason }, deadline: '2026-12-21T10:00:00Z', blockedIfLate: j1.blockedIfLate };
const cases = [
  { name: 'demo', card: demo, reply: "I don't get it. What is a canary? What is p95?" },
  { name: 'too many options', card: joon, reply: 'Too many choices, just give me two.' },
];
for (const c of cases) {
  const t0 = Date.now();
  const s = await suggestCause(llm, c.card, c.reply);
  console.log(`${c.name}: cause=${s.cause} words=${JSON.stringify(s.words)} tokens=${s.usage.input}+${s.usage.output} model=${s.model} ${Date.now() - t0} ms`);
}
