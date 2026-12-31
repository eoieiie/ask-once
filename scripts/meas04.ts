// MEAS-04, two-minute test: can a reader who has never seen the product explain a decision from the "why" panel alone?
// The reader here is a model with no other context, standing in for a first-time person (the record says so).
// Five decisions of different kinds come from one scenario run with memory on. Each answer is checked by code:
// the chosen option, who decided, the reason, and where the decision is kept. Reading time is the panel's words at 200 a minute.
// Run: bash scripts/with_meko.sh env GEMINI_KEY_FILE=.secrets/gemini.key node scripts/meas04.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { MekoClient } from '../src/meko/client.ts';
import { MekoStore, MemoryStoreDouble, type MemoryStore } from '../src/desk/store.ts';
import { runOnce } from '../src/measure/runner.ts';
import { QUESTIONS } from '../src/measure/scenario.ts';
import { GeminiLlm } from '../src/llm/gemini.ts';
import { BudgetLlm } from '../src/llm/budget.ts';
import { findMeta } from '../src/lib/meta.ts';
import type { Desk, DeskCard } from '../src/desk/desk.ts';

const READER = [
  'You have never seen this product, this team or these people. You get one "why" panel from a question desk for AI agents.',
  'Read only the panel. Then explain the decision as you would to a friend.',
  'Fill in: decision = what was decided, in a few words; decidedBy = who decided; reason = why the card looked the way it did when the person saw it, or why the person was not asked;',
  'keptIn = where the decision is kept; explanation = at most four short plain sentences. Answer with JSON only.',
].join(' ');
const SCHEMA = { type: 'object', properties: { decision: { type: 'string' }, decidedBy: { type: 'string' }, reason: { type: 'string' }, keptIn: { type: 'string' }, explanation: { type: 'string' } }, required: ['decision', 'decidedBy', 'reason', 'keptIn', 'explanation'] };

// What each kind of decision must get across, besides the choice and the decider.
const KINDS: Array<{ kind: string; q: string; pick: (dcs: DeskCard[]) => DeskCard | undefined; reasonWords: string[] }> = [
  { kind: 'decided at the first ask', q: 'm2', pick: (d) => d.find((c) => c.state === 'decided'), reasonWords: ['passed', 'check', 'first draft', 'no change', 'as written', 'already followed', 'recommend'] },
  { kind: 'card rewritten by an approved rule', q: 'm8', pick: (d) => d.find((c) => c.state === 'decided' && c.attempts.length > 1 && c.rulesFound.length > 0), reasonWords: ['rule', 'plain', 'rewrote', 'rewritten', 'jargon', 'technical'] },
  { kind: 'one card for two agents', q: 'm7', pick: (d) => d.find((c) => c.state === 'decided' && c.merged.length > 0), reasonWords: ['also asked', 'both', 'two agents', 'once', 'same question', 'merged', 'store and books', 'books and store'] },
  { kind: 'not asked, team decision followed', q: 'm15', pick: (d) => d.find((c) => c.state === 'followed'), reasonWords: ['already', 'earlier', 'before', 'past', 'previous', 'team decision', 'same decision'] },
  { kind: 'failed once, then decided', q: 'j1', pick: (d) => (d.some((c) => c.state === 'failed') ? d.filter((c) => c.state === 'decided').at(-1) : undefined), reasonWords: ['fewer', 'too many', 'at most', 'held', 'rewrote', 'rewritten', 'rule'] },
];

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9$%. ]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
const has = (text: string, any: string[]) => any.some((w) => text.toLowerCase().includes(w));

const double = process.env.ASK_ONCE_STORE === 'double';
const store: MemoryStore = double ? new MemoryStoreDouble() : new MekoStore(new MekoClient({ url: process.env.MEKO_URL!, token: readFileSync(process.env.MEKO_TOKEN_FILE!, 'utf8').trim() }), `meas04-${Date.now().toString(36)}`, [0, 500, 2000]);
const key = readFileSync(process.env.GEMINI_KEY_FILE!, 'utf8').trim();
const stamp = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_');
const runsDir = fileURLToPath(new URL('../docs/runs/', import.meta.url));
const tapeFile = `${runsDir}meas04_${stamp}_tape.json`;
const llm = new BudgetLlm(new GeminiLlm({ apiKey: key, model: process.env.GEMINI_MODEL, maxCallsPerDay: 20 }), { file: tapeFile, gapMs: 4500, maxCalls: 12 });

const git = (c: string) => { try { return execSync(c, { encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
// Read before the run writes its own tape file, so the record names the code that ran.
const atStart = { commit: git('git rev-parse --short HEAD'), dirty: git('git status --porcelain') !== '' };
const cases: unknown[] = [];
await runOnce(store, 'on', 1, {
  inspect: async (desk: Desk) => {
    for (const k of KINDS) {
      const q = QUESTIONS.find((x) => x.id === k.q)!;
      // The question's cards: the same first draft, or a later ask to the same person with a subset of its options.
      const mine = desk.cards.filter((c) => c.attempts[0]!.card.situation === q.situation
        || (c.card.recipient === q.recipient && c.card.options.length > 1 && c.card.options.every((o) => q.options.some((x) => x.id === o.id))));
      const dc = k.pick(mine);
      if (!dc) { cases.push({ kind: k.kind, question: k.q, found: false }); continue; }
      const panels = await desk.why(dc.card.id);
      const panelText = panels.map((p) => `${p.step}. ${p.title}\n${p.lines.join('\n')}`).join('\n\n');
      const wordCount = panelText.split(/\s+/).filter(Boolean).length;
      const t0 = Date.now();
      const r = await llm.complete({ system: READER, prompt: panelText, schema: SCHEMA });
      const ms = Date.now() - t0;
      let a: Record<string, string> = {};
      try { a = JSON.parse(r.text.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '')); } catch { /* checked below */ }
      const chosen = (dc.answer?.outcome as { optionId?: string })?.optionId;
      const label = dc.followed?.choice ?? dc.card.options.find((o) => o.id === chosen)?.label ?? '';
      const labelWords = words(label);
      const decisionWords = words(`${a.decision ?? ''} ${a.explanation ?? ''}`);
      const checks = {
        choice: labelWords.filter((w) => decisionWords.includes(w)).length >= Math.ceil(labelWords.length / 2),
        decider: has(`${a.decidedBy ?? ''} ${a.explanation ?? ''}`, [q.recipient]),
        reason: has(`${a.reason ?? ''} ${a.explanation ?? ''}`, k.reasonWords),
        keptIn: has(`${a.keptIn ?? ''} ${a.explanation ?? ''}`, ['memory', 'meko']),
        plain: (a.explanation ?? '').split(/[.!?](\s|$)/).filter((x) => x && x.trim()).length <= 4 && findMeta(a.explanation ?? '').length === 0,
      };
      const readSeconds = Math.round((wordCount / 200) * 60);
      cases.push({ kind: k.kind, question: k.q, cardId: dc.card.id, chosen: label, panel: panelText, reasonWords: k.reasonWords, panelWords: wordCount, readSeconds, modelMs: ms, tokens: r.usage, answer: a, checks, pass: Object.values(checks).every(Boolean) && readSeconds <= 120 });
      console.log(`${k.kind}: ${Object.values(checks).every(Boolean) ? 'explained' : 'missed ' + Object.entries(checks).filter(([, v]) => !v).map(([n]) => n).join(',')}, panel ${wordCount} words, about ${readSeconds} s to read`);
    }
  },
});
const passed = cases.filter((c) => (c as { pass?: boolean }).pass).length;
const out = {
  setup: { checker: 2, previous: 'docs/runs/meas04_20261219_2320.json (same checker, same five kinds of decision)', at: new Date().toISOString(), commit: atStart.commit, dirty: atStart.dirty, gitReadAt: 'start', store: store.label, reader: `${llm.label}, no other context, standing in for a first-time person`, readingSpeedWordsPerMinute: 200, limitSeconds: 120, scenarioRun: 'arm on, seed 1' },
  summary: { cases: cases.length, explainedWithinTwoMinutes: passed, maxReadSeconds: Math.max(...cases.map((c) => (c as { readSeconds?: number }).readSeconds ?? 0)), modelCalls: llm.sent.calls, repliesFromTape: llm.meter.reused, tape: tapeFile.split('/').slice(-3).join('/') },
  cases,
};
const file = `${runsDir}meas04_${stamp}.json`;
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log('wrote', file.split('/').slice(-3).join('/'), JSON.stringify(out.summary));
