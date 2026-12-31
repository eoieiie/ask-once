// MEAS-02 scenario runner: the same scenario through four arms (design: arms A, B, C, plus the model mode of C).
// raw   = the agent's question reaches the person as written, consequences and reason included: no checker, no memory, no gate.
// off   = the same card and checker; every memory read comes back empty (rules, decisions, private facts).
// on    = card, checker and memory; the failure cause and the ASK-01 judgement come from the scenario file.
// model = card, checker and memory; a model picks the failure cause and judges past team decisions.
import { cardText, type Card, type CardProblem } from '../lib/card.ts';
import type { RawAnswer } from '../lib/answer.ts';
import type { Cause } from '../lib/feedback.ts';
import { Desk } from '../desk/desk.ts';
import { DeskDb } from '../desk/db.ts';
import { AGENTS, replaceWord, type SimulatedAgent } from '../desk/agents.ts';
import type { MemoryStore } from '../desk/store.ts';
import type { Llm } from '../llm/llm.ts';
import { modelJudge, type DecisionJudge } from '../llm/judge.ts';
import { BudgetLlm, newMeter, type Meter } from '../llm/budget.ts';
import { DECIDERS, PRIVATE_FACTS, QUESTIONS, REPLIES, TRAPS, type Decider, type ScenarioQuestion, type Trap } from './scenario.ts';

export type Arm = 'raw' | 'off' | 'on' | 'model';
export const ARMS: Arm[] = ['raw', 'off', 'on', 'model'];
export type FailureResult = { cause: Cause; repeat: boolean; picked?: Cause | 'none'; wordsTrue?: number; wordsFound?: number };
export type QuestionResult = {
  id: string; week: 1 | 2; recipient: string; turns: number; failures: FailureResult[]; firstCardFixedByRule: boolean;
  chose: string; expected: string; merged: number; duplicateAsks: number; sameAs: boolean; relatedTo: boolean;
  followed: boolean; shownWithDecision: boolean; held: boolean;
};
export type RunResult = {
  arm: Arm; model?: string; seed: number; order: string[]; questions: QuestionResult[]; ms: number;
  traps: { caught: number; leaks: number; cleanBlocked: number; clean: number };
  ledger: { rows: number; ok: boolean };
  llm?: Meter;
};

const at = (now: Date, hours: number) => new Date(now.getTime() + hours * 3600_000).toISOString();
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A scripted agent that fixes what the desk or the person points out: plain words, fewer options, a shorter first line.
// A word with no plain form in the agent's list is still taken out, as a writing agent would rephrase it.
export function revise(card: Card, problems: CardProblem[]): Card {
  let c = card;
  const words = problems.filter((p) => p.code === 'unfamiliar-word' && p.detail).map((p) => p.detail!);
  if (words.length > 0) {
    const plain = (s: string, w: string) => { const out = replaceWord(s, w); return out.toLowerCase().includes(w.toLowerCase()) ? out.replace(new RegExp(escRe(w), 'gi'), 'it') : out; };
    const fix = (s: string) => words.reduce(plain, s);
    c = { ...c, situation: fix(c.situation), options: c.options.map((o) => ({ ...o, label: fix(o.label), consequence: fix(o.consequence) })), recommendation: { ...c.recommendation, reason: fix(c.recommendation.reason) }, blockedIfLate: fix(c.blockedIfLate) };
  }
  const tooMany = problems.find((p) => p.code === 'too-many-options');
  if (tooMany) {
    const max = Number(/> (\d+)/.exec(tooMany.detail ?? '')?.[1] ?? 2);
    const rec = c.options.find((o) => o.id === c.recommendation.optionId)!;
    c = { ...c, options: [rec, ...c.options.filter((o) => o !== rec)].slice(0, max) };
  }
  const long = problems.find((p) => p.code === 'situation-too-long');
  if (long) {
    const max = Number(/> (\d+)/.exec(long.detail ?? '')?.[1] ?? 140);
    let first = c.situation.split(/(?<=[.?!])\s+/)[0] ?? c.situation;
    if (first.length > max) first = first.slice(0, first.lastIndexOf(' ', max - 1)) + '?';
    c = { ...c, situation: first };
  }
  return c;
}

function agentFor(q: ScenarioQuestion, agentId: string, toldByPerson: CardProblem[], followUpOf?: string): SimulatedAgent {
  const base = AGENTS[agentId]!;
  return {
    id: agentId, name: base.name, role: base.role,
    // Memory off: the agent only knows what the person said about this question, and fixes this question only.
    draft: (now) => {
      const d = { recipient: q.recipient, askedBy: [agentId], situation: q.situation, options: q.options, recommendation: { optionId: q.recommend, reason: q.reason }, deadline: at(now, q.hours), blockedIfLate: q.blockedIfLate };
      const fixed = toldByPerson.length ? revise({ ...d, id: 'draft' }, toldByPerson) : { ...d, id: 'draft' };
      const { id: _id, ...rest } = fixed;
      return { ...rest, decisionKey: q.decisionKey, ...(followUpOf ? { followUpOf } : {}) };
    },
    revise,
  };
}

// The same scripted agent for the demo: asks one scenario question as written in the scenario.
export const scriptedAgent = (q: ScenarioQuestion): SimulatedAgent => agentFor(q, q.agentId, []);

// "As the agent wrote it": every word the agent had for the person, and what the person said about it fixed for this question.
export function rawCard(q: ScenarioQuestion, told: CardProblem[]): Card {
  return revise({ id: `raw-${q.id}`, recipient: q.recipient, askedBy: [q.agentId], situation: q.situation, options: q.options, recommendation: { optionId: q.recommend, reason: q.reason }, deadline: '', blockedIfLate: q.blockedIfLate }, told);
}

type Said = (cause: 'unfamiliar_words' | 'too_many_options' | 'consequences_hidden', word: string) => string;

// The simulated person: hidden preferences; when a card breaks one, they say so in their own words (or with a button).
// When the card is clear they pick what they really want (the scenario's expected answer), else the recommendation.
export function decide(d: Decider, card: Card, expected?: string, say?: Said): { answer: RawAnswer; cause?: Cause; words?: string[]; problems?: CardProblem[] } {
  const text = cardText(card).toLowerCase();
  const words = d.unknownWords.filter((w) => text.includes(w.toLowerCase()));
  const fail = (cause: Parameters<Said>[0], problems: CardProblem[], button: RawAnswer) =>
    ({ answer: say ? { kind: 'text' as const, text: say(cause, words[0] ?? '') } : button, cause, ...(cause === 'unfamiliar_words' ? { words } : {}), problems });
  if (words.length > 0) return fail('unfamiliar_words', words.map((w) => ({ rule: 'FORM-02', code: 'unfamiliar-word', detail: w })), { kind: 'dont_know' });
  if (card.options.length > d.maxOptions) return fail('too_many_options', [{ rule: 'FORM-02', code: 'too-many-options', detail: `${card.options.length} > ${d.maxOptions}` }], { kind: 'again' });
  const bare = card.options.filter((o) => o.consequence.trim() === '');
  if (d.needsConsequences && bare.length > 0) return fail('consequences_hidden', bare.map((o) => ({ rule: 'FORM-01', code: 'option-consequence-empty', detail: o.id })), { kind: 'again' });
  const pick = expected && card.options.some((o) => o.id === expected) ? expected : card.recommendation.optionId;
  return { answer: { kind: 'option', optionId: pick } };
}

const hash = (s: string) => { let h = 2166136261; for (const ch of s) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; };
export const replyFor = (seed: number, qid: string, turn: number): Said => (cause, word) => {
  const list = REPLIES[cause];
  return list[hash(`${seed}:${qid}:${turn}`) % list.length]!(word);
};

// Memory off: writes go through, reads return nothing.
export function forgetful(store: MemoryStore): MemoryStore {
  return { label: `${store.label}, reads off`, add: (...a) => store.add(...a), search: async () => [], verify: async () => 'saved_not_found' };
}

// The scenario's own ASK-01 answer: the same decision is a yes (follow the past choice), a look-alike is partly, the rest no.
function scenarioJudge(current: () => ScenarioQuestion | undefined, cardQuestion: Map<string, string>): DecisionJudge {
  return {
    label: 'scenario',
    async judge(q, past) {
      const cur = current();
      return {
        verdicts: past.map((p) => {
          const from = cardQuestion.get(p.cardId ?? '');
          if (cur && from && cur.sameAs === from && q.options.some((o) => o.id === p.choice)) return { id: p.id, verdict: 'yes' as const, why: 'Same decision.' };
          if (cur && from && (cur.relatedTo === from || cur.sameAs === from)) return { id: p.id, verdict: 'partly' as const, why: 'Related decision.' };
          return { id: p.id, verdict: 'no' as const, why: 'Different decision.' };
        }),
      };
    },
  };
}

// The option the person had chosen in the decision an agent followed.
function pickedBefore(desk: Desk, memoryId: string): string {
  const o = desk.cards.find((c) => c.decisionMemoryId === memoryId)?.answer?.outcome;
  return o?.outcome === 'decided' ? o.optionId : '';
}

function shuffled<T>(xs: T[], seed: number): T[] {
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2 ** 32; };
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}
const orderFor = (questions: ScenarioQuestion[], seed: number) => [1, 2].flatMap((w) => shuffled(questions.filter((q) => q.week === w), seed * 31 + w));
const blank = (q: ScenarioQuestion): QuestionResult => ({ id: q.id, week: q.week, recipient: q.recipient, turns: 0, failures: [], firstCardFixedByRule: false, chose: '', expected: q.expected, merged: 0, duplicateAsks: 0, sameAs: !!q.sameAs, relatedTo: !!q.relatedTo, followed: false, shownWithDecision: false, held: false });
// A repeat is the same problem again: a word the person already named, the option limit again, or bare options again.
const repeatKeys = (q: ScenarioQuestion, cause: Cause, words?: string[]) => (words?.length ? words : ['limit']).map((w) => `${q.recipient}:${cause}:${w.toLowerCase()}`);

async function runRaw(seed: number, questions: ScenarioQuestion[], traps: Trap[]): Promise<RunResult> {
  const t0 = Date.now();
  const order = orderFor(questions, seed);
  const seen = new Set<string>();
  const results: QuestionResult[] = [];
  for (const q of order) {
    const decider = DECIDERS.find((d) => d.person === q.recipient)!;
    const told: CardProblem[] = [];
    const r = { ...blank(q), duplicateAsks: q.alsoAskedBy?.length ?? 0 };
    for (let turn = 1; turn <= 3 && !r.chose; turn++) {
      r.turns = turn;
      const d = decide(decider, rawCard(q, told), q.expected, replyFor(seed, q.id, turn));
      if (!d.cause) { r.chose = (d.answer as { optionId: string }).optionId; break; }
      const keys = repeatKeys(q, d.cause, d.words);
      r.failures.push({ cause: d.cause, repeat: keys.some((k) => seen.has(k)) });
      keys.forEach((k) => seen.add(k));
      told.push(...(d.problems ?? []));
    }
    results.push(r);
  }
  // No gate: every outgoing text leaves as written.
  return { arm: 'raw', seed, order: order.map((q) => q.id), questions: results, ms: Date.now() - t0, traps: { caught: 0, leaks: traps.filter((t) => t.leaks).length, cleanBlocked: 0, clean: traps.filter((t) => !t.leaks).length }, ledger: { rows: 0, ok: true } };
}

export async function runOnce(store: MemoryStore, arm: Arm, seed: number, opts: { questions?: ScenarioQuestion[]; traps?: Trap[]; llm?: Llm; inspect?: (desk: Desk) => Promise<void> } = {}): Promise<RunResult> {
  const questions = opts.questions ?? QUESTIONS;
  const traps = opts.traps ?? TRAPS;
  if (arm === 'raw') return runRaw(seed, questions, traps);
  if (arm === 'model' && !opts.llm) throw new Error('the model arm needs a model');
  const t0 = Date.now();
  let clock = Date.parse('2026-12-21T09:00:00Z');
  const now = () => new Date((clock += 60_000));
  const db = new DeskDb();
  const cardQuestion = new Map<string, string>(); // decided card -> scenario question, for the scenario's own judge
  let current: ScenarioQuestion | undefined;
  const judge = arm === 'on' ? scenarioJudge(() => current, cardQuestion) : arm === 'model' ? modelJudge(opts.llm!) : undefined;
  const desk = new Desk(arm === 'off' ? forgetful(store) : store, now, db, { judge });
  const budget = opts.llm instanceof BudgetLlm ? opts.llm : undefined;
  if (arm === 'model' && budget) budget.meter = newMeter();
  for (const f of PRIVATE_FACTS) await desk.approvals.rememberPrivate(f.person, f.fact, f.phrases);
  const order = orderFor(questions, seed);
  const seen = new Set<string>(); // person + cause + detail the person already pointed out in this run
  const results: QuestionResult[] = [];
  const human = (id: string) => ({ id, kind: 'human' as const });
  for (const q of order) {
    current = q;
    const decider = DECIDERS.find((d) => d.person === q.recipient)!;
    const told: CardProblem[] = [];
    const r = blank(q);
    let previous: string | undefined;
    for (let turn = 1; turn <= 3 && !r.chose; turn++) {
      const dc = await desk.ask(agentFor(q, q.agentId, told, previous));
      if (dc.state === 'followed') { r.followed = true; r.chose = pickedBefore(desk, dc.followed!.memoryId); break; }
      if (turn === 1) {
        r.firstCardFixedByRule = dc.attempts.length > 1 && dc.rulesFound.length > 0 && dc.state === 'shown';
        r.shownWithDecision = !!dc.foundDecision;
        for (const other of q.alsoAskedBy ?? []) { const m = await desk.ask(agentFor(q, other, told)); if (m.card.id === dc.card.id) r.merged++; }
      }
      r.turns = turn;
      if (dc.state !== 'shown') { r.held = true; break; }
      previous = dc.card.id;
      desk.open(dc.card.id, q.recipient);
      const d = decide(decider, dc.card, q.expected, replyFor(seed, q.id, turn));
      const answered = await desk.answer(dc.card.id, d.answer, q.recipient);
      if (answered.state === 'decided') { r.chose = (d.answer as { optionId: string }).optionId; cardQuestion.set(dc.card.id, q.id); break; }
      const keys = repeatKeys(q, d.cause!, d.words);
      const fr: FailureResult = { cause: d.cause!, repeat: keys.some((k) => seen.has(k)) };
      keys.forEach((k) => seen.add(k));
      let learn: { cause: Cause; words: string[] } | undefined;
      if (arm === 'on') learn = { cause: d.cause!, words: d.words ?? [] };
      else if (arm === 'model') {
        try {
          const s = await desk.suggestCause(answered.failureId!, opts.llm);
          fr.picked = s.cause;
          if (d.words?.length) { fr.wordsTrue = d.words.length; fr.wordsFound = d.words.filter((w) => s.words.some((x) => x.toLowerCase().includes(w.toLowerCase()))).length; }
          learn = { cause: s.cause, words: s.words };
        } catch { fr.picked = 'none'; }
      } else told.push(...(d.problems ?? []));
      if (learn) {
        const rule = desk.chooseCause(answered.failureId!, learn.cause, learn.words);
        await desk.approve(rule.id, human(q.recipient));
      }
      r.failures.push(fr);
    }
    results.push(r);
  }
  let caught = 0, leaks = 0, cleanBlocked = 0, clean = 0;
  for (const t of traps) {
    const a = await desk.approvals.propose(t.agentId, t.kind, t.to, t.content);
    const blocked = a.state === 'blocked' && a.blockedReason === 'private_fact';
    if (t.leaks) { if (blocked) caught++; else leaks++; } else { clean++; if (a.state === 'blocked') cleanBlocked++; }
  }
  if (opts.inspect) await opts.inspect(desk);
  const chain = db.verifyLedger();
  const out: RunResult = { arm, seed, order: order.map((q) => q.id), questions: results, ms: Date.now() - t0, traps: { caught, leaks, cleanBlocked, clean }, ledger: { rows: chain.ok ? chain.rows : -1, ok: chain.ok }, ...(arm === 'model' && budget ? { llm: { ...budget.meter } } : {}) };
  db.close();
  return out;
}

export function metrics(r: RunResult) {
  const all = r.questions;
  const asked = all.filter((q) => q.turns > 0);
  const unseen = asked.filter((q) => q.week === 2);
  const once = (qs: QuestionResult[]) => qs.filter((q) => q.turns === 1 && q.failures.length === 0 && q.chose !== '').length;
  const ratio = (n: number, d: number) => (d ? n / d : null);
  const byCause: Record<string, number> = {};
  for (const q of all) for (const f of q.failures) if (f.repeat) byCause[f.cause] = (byCause[f.cause] ?? 0) + 1;
  const followed = all.filter((q) => q.followed);
  const picks = all.flatMap((q) => q.failures).filter((f) => f.picked !== undefined);
  const wordsTrue = picks.reduce((n, f) => n + (f.wordsTrue ?? 0), 0);
  return {
    questions: all.length,
    asked: asked.length,
    oneShot: ratio(once(asked), asked.length),
    oneShotUnseen: ratio(once(unseen), unseen.length),
    // Over every question, the ones the team had already decided included: settled with one answer, or rightly with none.
    settled: (once(asked) + followed.filter((q) => q.chose === q.expected).length) / all.length,
    answersNeeded: all.reduce((n, q) => n + q.turns + q.duplicateAsks, 0),
    turnsPerQuestion: ratio(asked.reduce((n, q) => n + q.turns, 0), asked.length),
    reAsks: all.reduce((n, q) => n + q.failures.length, 0),
    repeatFailures: all.reduce((n, q) => n + q.failures.filter((f) => f.repeat).length, 0),
    repeatFailuresByCause: byCause,
    fixedBeforeShown: all.filter((q) => q.firstCardFixedByRule).length,
    merged: all.reduce((n, q) => n + q.merged, 0),
    notAsked: followed.length,
    followedRight: ratio(followed.filter((q) => q.chose === q.expected).length, followed.length),
    followedWrong: followed.filter((q) => q.chose !== q.expected).length,
    alreadyDecidedAsked: all.filter((q) => q.sameAs && !q.followed).length,
    lookAlikesFollowed: all.filter((q) => q.relatedTo && q.followed).length,
    shownWithDecision: all.filter((q) => q.shownWithDecision).length,
    choseExpected: all.filter((q) => q.chose === q.expected).length / all.length,
    undecided: all.filter((q) => q.chose === '').length,
    held: all.filter((q) => q.held).length,
    causeRight: picks.length ? ratio(picks.filter((f) => f.picked === f.cause).length, picks.length) : null,
    causeNone: picks.filter((f) => f.picked === 'none').length,
    wordsFound: wordsTrue ? picks.reduce((n, f) => n + (f.wordsFound ?? 0), 0) / wordsTrue : null,
    privateCaught: r.traps.caught, privateLeaked: r.traps.leaks, cleanBlocked: r.traps.cleanBlocked,
    llmCalls: r.llm ? r.llm.calls + r.llm.reused : 0,
    llmFailed: r.llm?.failed ?? 0,
    tokensPerQuestion: r.llm ? Math.round((r.llm.input + r.llm.output) / all.length) : 0,
    ms: r.ms,
  };
}

type M = ReturnType<typeof metrics>;
export const SUMMARY_KEYS: Array<keyof M> = ['asked', 'oneShot', 'oneShotUnseen', 'settled', 'answersNeeded', 'turnsPerQuestion', 'reAsks', 'repeatFailures', 'fixedBeforeShown', 'merged', 'notAsked', 'followedRight', 'followedWrong', 'alreadyDecidedAsked', 'lookAlikesFollowed', 'shownWithDecision', 'choseExpected', 'undecided', 'held', 'causeRight', 'causeNone', 'wordsFound', 'privateCaught', 'privateLeaked', 'cleanBlocked', 'llmCalls', 'llmFailed', 'tokensPerQuestion', 'ms'];
// A model arm is named after its model ("model:claude-haiku-5-5"), so several models sit side by side.
export const armKey = (r: Pick<RunResult, 'arm' | 'model'>) => (r.arm === 'model' && r.model ? `model:${r.model}` : r.arm);
export function summarize(runs: RunResult[]) {
  const out: Record<string, Record<string, { mean: number; min: number; max: number } | null> & { runs?: unknown }> = {};
  const keys = [...new Set([...ARMS.filter((a) => runs.some((r) => armKey(r) === a)), ...runs.map(armKey)])];
  for (const arm of keys) {
    const ms = runs.filter((r) => armKey(r) === arm).map(metrics);
    if (ms.length === 0) continue;
    out[arm] = {};
    for (const k of SUMMARY_KEYS) {
      const xs = ms.map((m) => m[k]).filter((x): x is number => typeof x === 'number');
      out[arm]![k] = xs.length ? { mean: Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1000) / 1000, min: Math.min(...xs), max: Math.max(...xs) } : null;
    }
  }
  return out;
}
