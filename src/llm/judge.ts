// ASK-01 with a model: does a decision already in team memory answer the new question?
// Agents write the same question in their own words and with their own options, so a small model asked for a verdict looks
// at the options and says "different". Here it answers smaller things instead: what does each question decide, is it about
// the same thing, which words of the new question are new, and could they change the choice. Two questions built alike
// ("... is ready. How do we release it?") are not the same matter when they are about two things, so it names the thing
// first. The verdict follows from those: a settled matter goes back to the person only when the judge can point at
// something new that matters. It never picks an option for the agent: the agent
// gets the person's own words back and reads them against its options itself.
// Read loosely, judge strictly: unknown ids are dropped, and answers outside the list count as errors.
import type { Verdict } from '../lib/ask.ts';
import type { OptionItem } from '../lib/card.ts';
import { findMeta } from '../lib/meta.ts';
import { LlmError, type Llm, type LlmUsage } from './llm.ts';

export type PastDecision = { id: string; text: string; cardId?: string; choice?: string; at?: string };
export type NewQuestion = { recipient: string; situation: string; options: OptionItem[] };
export type JudgeVerdict = { id: string; verdict: Verdict; newFact?: string; why: string };
export type WaitingQuestion = { id: string; situation: string; options: OptionItem[] };
type Judged = { verdicts: JudgeVerdict[]; usage?: LlmUsage; model?: string };
export type DecisionJudge = { label: string; judge(q: NewQuestion, past: PastDecision[]): Promise<Judged>; waiting?(q: NewQuestion, open: WaitingQuestion[]): Promise<Judged> };

export const JUDGE_SYSTEM = [
  'An AI agent is about to ask a person a question. The person does not want to be asked again what the team has already decided, and no agent may act on a decision that was made about something else.',
  'First, decides: what the person has to decide in the new question, in a few words: which thing it is about, and what to choose about it. Then answer for each past decision, in this order:',
  'decides: what that decision settled, in a few words: which thing it was about, and what was chosen about it.',
  'about: "same" when that decision settles the new question: it was made about this very thing, or its own words cover it ("all our windows" covers the one in the kitchen). "related" when it was made about another thing, even one of the same kind with the same choice to make (a decision about the front garden says nothing about the back garden), or about this thing but settles something else. "other" when it has nothing to do with the question. Compare the questions only. Agents ask in their own words and write their own options every time, so other words or options do not make it another question.',
  'new_fact: copy from the question the words that say something the team did not know when it decided. Leave it empty when there is nothing. Other options are not a new fact, and neither is what the agent wants the answer for or where it will use it ("so I can ...", "before I ...", "for the new page").',
  'changes_choice: "yes" when new_fact could make the person choose differently: what was chosen is no longer possible, a price or number is different, or it is for another time, place or group. "no" when new_fact is empty or only tells why, when or for what the agent asks.',
  'why: one plain sentence.',
  'Answer with JSON only.',
].join('\n');

const listOf = (name: string, first: string[] = []) => {
  const text = { type: 'string' }, own = Object.fromEntries(first.map((k) => [k, text])), order = ['id', ...first, 'about', 'new_fact', 'changes_choice', 'why'];
  return {
    type: 'object',
    properties: {
      ...own,
      [name]: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: text, ...own, about: { type: 'string', enum: ['same', 'related', 'other'] }, new_fact: text, changes_choice: { type: 'string', enum: ['yes', 'no'] }, why: text },
          required: order,
          propertyOrdering: order,
        },
      },
    },
    required: [...first, name],
    ...(first.length > 0 ? { propertyOrdering: [...first, name] } : {}),
  };
};
export const JUDGE_SCHEMA = listOf('verdicts', ['decides']);

// ASK-02 with the same judge: another agent's question still waits for the person, and this one may be the same in other
// words. Real agents share no key for a decision, so the words are all there is to go by. Only a clear "same" makes them
// one card; in doubt the person gets both, because a question that never arrives is worse than one that comes twice.
// The judge reads what is asked and never sees the options: every agent writes its own, and a small model takes other
// options for another question. It first says in a few words what each question decides, and compares that.
export const WAITING_SYSTEM = [
  "Several AI agents work for one person. An agent is about to ask the person a question while other agents' questions still wait for an answer. When it asks the same as a waiting question, the person reads only the waiting one, and the answer goes to both agents. The same question should come once, and nothing that matters for the choice may get lost.",
  'First, decides: what the person has to decide in the new question, in a few words, without what the agent is working on. Then answer for each waiting question, in this order:',
  'decides: what the person has to decide there, in a few words.',
  'about: "same" when the answer to the waiting question would also tell this agent what to do, "related" when they are about the same thing but this agent would still have to ask, "other" when they are about something else. Agents ask in their own words and from their own task, and one may ask for a rule where another asks about a single case, so other words do not make it another question.',
  'new_fact: copy from the new question the words that say something the waiting question does not. Leave it empty when there is nothing.',
  'changes_choice: the person would not read new_fact. "yes" when they should know it before they choose: it is for another time, place, group or product, or something changed or went wrong, such as a price, a number, the work it takes or what is possible. "no" when new_fact is empty or only tells what the agent is working on, who brought it up or when it needs the answer.',
  'why: one plain sentence: what both questions ask, or what sets them apart.',
  'Answer with JSON only.',
].join('\n');
export const WAITING_SCHEMA = listOf('waiting', ['decides']);

const shortId = (i: number) => `d${i + 1}`;

export function judgePrompt(q: NewQuestion, past: PastDecision[]): string {
  return [
    `The question for ${q.recipient}:`, q.situation,
    '', 'Past team decisions:',
    ...past.map((p, i) => `- ${shortId(i)}: ${p.text}`),
    '', 'The options this agent wrote:',
    ...q.options.map((o) => `- ${o.label}. ${o.consequence}`),
  ].join('\n');
}

export function waitingPrompt(q: NewQuestion, open: WaitingQuestion[]): string {
  return [
    `The new question for ${q.recipient}:`, q.situation,
    '', `Questions already waiting for ${q.recipient}:`,
    ...open.map((w, i) => `- ${shortId(i)}: ${w.situation}`),
  ].join('\n');
}

function jsonObject(text: string): any {
  const body = text.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '');
  const start = body.indexOf('{'), end = body.lastIndexOf('}');
  try { return JSON.parse(body.slice(start, end + 1)); } catch { throw new LlmError('bad_json', 'reply has no readable JSON object'); }
}

const said = (x: unknown) => { const s = typeof x === 'string' ? x.trim().replace(/^["']+|["']+$/g, '').trim() : ''; return /^(none|null|empty|n\/a|no)?\.?$/i.test(s) ? '' : s; };

// The short ids are between the desk and the model. In the reason a person reads, each one becomes plain words.
function inWords(why: string, one: string): string {
  const id = String.raw`\(?\bd\d+\b\)?`, lead = String.raw`\b(?:(?:the|past|earlier|previous|waiting|open|team)\s+)*`;
  const cap = (s: string, at: number) => at === 0 || /[.!?]\s*$/.test(why.slice(0, at)) ? s[0]!.toUpperCase() + s.slice(1) : s;
  return why.replace(new RegExp(`${lead}(?:decisions|questions)\\s+${id}(?:(?:\\s*,\\s*|\\s+)(?:and\\s+|or\\s+)?${id})+`, 'gi'), (_, at: number) => cap(`${one}s`, at))
    .replace(new RegExp(`(?:${lead}(?:decision|question)\\s+)?${id}`, 'gi'), (_, at: number) => cap(one, at));
}

export function readVerdicts<T extends { id: string }>(text: string, past: T[], list = 'verdicts', isNews: (fact: string, p: T) => boolean = () => true): JudgeVerdict[] {
  const j = jsonObject(text);
  if (!Array.isArray(j?.[list])) throw new LlmError('bad_answer', 'reply has no verdict list');
  const out: JudgeVerdict[] = [];
  for (const v of j[list]) {
    const i = past.findIndex((_, k) => shortId(k) === String(v?.id ?? '').trim());
    if (i < 0 || out.some((x) => x.id === past[i]!.id)) continue;
    const why = typeof v.why === 'string' ? inWords(v.why.trim(), list === 'verdicts' ? 'the earlier decision' : 'the waiting question') : '', fact = v.changes_choice === 'no' ? '' : said(v.new_fact), newFact = fact !== '' && isNews(fact, past[i]!) ? fact : '';
    if (findMeta(why).length > 0) throw new LlmError('meta_talk', 'reason contains the model\'s inner talk');
    const verdict: Verdict = v.about === 'other' ? 'no' : v.about === 'related' ? 'partly'
      : v.about !== 'same' ? 'error' : newFact !== '' ? 'partly' : 'yes';
    out.push({ id: past[i]!.id, verdict, ...(verdict === 'partly' && newFact !== '' ? { newFact } : {}), why });
  }
  // One the model skipped is not judged, so it can never keep a question from the person.
  for (const p of past) if (!out.some((x) => x.id === p.id)) out.push({ id: p.id, verdict: 'error', why: '' });
  return out;
}

// A new fact stands in the question itself. Words that only the options say are this agent's own ideas for an answer, and
// what both questions say is not new. Anything else counts, so in doubt the person gets both.
const SMALL = new Set('a an and are as at be but by can do does for from has have i if in is it its me my no not of on only or our own so than that the their them then there these they this to us we will with you your'.split(' '));
const wordsOf = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+(?:[.,]\d+)*/gu) ?? []);
export function readWaiting(text: string, q: NewQuestion, open: WaitingQuestion[]): JudgeVerdict[] {
  const asked = wordsOf(q.situation), offered = wordsOf(q.options.map((o) => `${o.label} ${o.consequence}`).join(' '));
  return readVerdicts(text, open, 'waiting', (fact, w) => {
    const both = wordsOf(w.situation), told = [...wordsOf(fact)].filter((x) => !SMALL.has(x) && !(asked.has(x) && both.has(x)));
    return told.length === 0 || told.some((x) => asked.has(x) || !offered.has(x));
  });
}

export function modelJudge(llm: Llm): DecisionJudge {
  return {
    label: llm.label,
    async judge(q, past) {
      const r = await llm.complete({ system: JUDGE_SYSTEM, prompt: judgePrompt(q, past), schema: JUDGE_SCHEMA });
      return { verdicts: readVerdicts(r.text, past), usage: r.usage, model: r.model };
    },
    async waiting(q, open) {
      const r = await llm.complete({ system: WAITING_SYSTEM, prompt: waitingPrompt(q, open), schema: WAITING_SCHEMA });
      return { verdicts: readWaiting(r.text, q, open), usage: r.usage, model: r.model };
    },
  };
}
