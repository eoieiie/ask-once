// TRACE-02: the five steps a reader follows, made from decision traces: the one the decision left in the team's memory,
// and the ones about one person's own rules, which stay in that person's memory. The same lines come out of the trace the
// desk wrote and of the one read back from Meko, so what a person reads is what the record says.
import { nameOf } from './agents.ts';
import type { Band, TraceBody } from './store.ts';
import { and, sentence, when } from './words.ts';

export type WhyPanel = { step: number; title: string; lines: string[] };
// card: the decision's own trace. rules: the person's rules the card was checked against. draft: what a rule sent back.
export type Walk = { card: TraceBody; rules: TraceBody[]; draft?: TraceBody };

type Meta = {
  choice?: string; recommended?: string; merged_from?: string[]; merged?: Array<{ agent: string; asked: string; why?: string }>; rewritten?: boolean; recall?: string; store?: string; answered_at?: string;
  rules_read?: boolean; rule_use?: Record<string, 'changed' | 'followed'>;
  earlier_decision?: { text: string; new_fact?: string; why?: string };
  learned?: { before: Band; after: Band; match?: number; by?: 'meko' }; first_match?: number | null;
  decision_text?: string; decided_at?: string; found_in?: 'memory' | 'knowledge';
};
const steps = (xs: Array<[string, string[]]>): WhyPanel[] => xs.map(([title, lines], i) => ({ step: i + 1, title, lines }));
const firstLine = (s: string) => s.split('\n')[0]!;
export const mergedLine = (agents: string[], to: string) => `${and(agents.map(nameOf))} asked the same thing, so ${to} saw one card and one answer covers ${agents.length > 1 ? 'all of them' : 'both'}.`;
// The other agents' own words for the same question, when they are not the ones on the card.
export const otherWords = (merged: NonNullable<Meta['merged']>, said: string) => merged.filter((x) => !said.includes(x.asked)).map((x) => `${nameOf(x.agent)} had put it this way: "${x.asked}"${x.why ? ` ${sentence(x.why)}` : ''}`);
export const RULE_USE = { changed: 'It changed this card: the first draft broke it and was rewritten.', followed: 'This card already followed it.' };

// asked: how this card opens. A rule learned from the same question does not repeat it.
function ruleLines(r: TraceBody, asked: string, use?: 'changed' | 'followed'): string[] {
  const m = r.metadata as { approved_at?: string; scope?: string; person?: string };
  const from = r.input.startsWith(`${asked} `) ? `Learned the first time this was asked.${r.input.slice(asked.length)}` : `Learned from this: ${r.input}`;
  return [r.output, `On ${when(m.approved_at)}, for ${m.scope === 'personal' ? `questions to ${nameOf(m.person ?? '')} only` : 'the whole team'}.`, from, ...(use ? [RULE_USE[use]] : [])];
}

// What the answer did for the next agent that searches: the asking agent's own search, before the answer and after it.
function searchLine(m: Meta): string {
  const l = m.learned;
  if (!l || l.before === 'high') return m.recall === 'remembered' ? 'A fresh search by the asking agent found it again.' : 'Saved, but a fresh search did not find it yet.';
  const before = m.first_match === null ? 'found nothing' : m.first_match === undefined ? 'found no good match'
    : `found only a ${l.before === 'low' ? 'weak' : 'partial'} match, ${m.first_match.toFixed(2)} out of 1`;
  return `Before the answer, the agent's search ${before}. ${l.by ? 'Meko ran the same search again and found this decision' : 'The same search now finds this decision'}${l.match === undefined ? '' : `, match ${l.match}`}.`;
}

// What the person was told when they chose: the agent's recommendation is the last line of what they read.
function recommendedLines(card: TraceBody, m: Meta): string[] {
  const line = card.input.split('\n').find((l) => l.startsWith('Recommended: '))?.slice('Recommended: '.length) ?? '';
  if (m.choice === 'own_answer') return line ? [`The agent had recommended: ${line}`] : [];
  if (m.choice !== m.recommended) return [line ? `Different from the recommendation, which was: ${line}` : 'Different from the recommendation.'];
  const picked = /"(.+)"/s.exec(card.output)?.[1] ?? '', reason = line.startsWith(sentence(picked)) ? line.slice(sentence(picked).length).trim() : '';
  return [reason ? `Same as the recommendation. The agent's reason for it: ${reason}` : 'Same as the recommendation.'];
}

// What an agent wrote first and what the person read instead: the first line of the draft with a word the reason names,
// and the same line of the card that was shown.
function draftLines(d: TraceBody): string[] {
  const was = d.input.split('\n'), now = d.output.split('\n'), words = [...d.reasoning.matchAll(/"([^"]+)"/g)].map((x) => x[1]!.toLowerCase());
  const at = Math.max(0, was.findIndex((l) => words.some((w) => l.toLowerCase().includes(w))));
  const [, by, first] = /^(.+? first wrote): (.*)$/.exec(was[0]!) ?? [], [, to, shown] = /^(.+? saw): (.*)$/.exec(now[0]!) ?? [];
  if (!by || !to) return [was[0]!, d.reasoning, d.plan.at(-1)!];
  const said = (l?: string) => l?.replace(/^(Option \d+|Recommended): /, '');
  const before = at ? said(was[at]) : first, after = at ? said(now[at]) : shown;
  return [`${by}: "${before}"`, d.reasoning, d.plan.at(-1)!, ...(after && after !== before ? [`${to}: "${after}"`] : [])];
}

// later: what happened after the trace was written, and where these steps were read.
export function decidedSteps({ card, rules, draft }: Walk, to: string, later: string[] = []): WhyPanel[] {
  const m = card.metadata as Meta, e = m.earlier_decision, merged = m.merged_from ?? [];
  return steps([
    ['Question', [firstLine(card.input)]],
    ['Question rules found', [
      ...(m.rules_read === false ? ['Memory did not answer, so the card was asked without rules.'] : rules.length ? rules.flatMap((r) => ruleLines(r, firstLine(card.input), m.rule_use?.[String(r.metadata.rule_id)])) : [`No approved question rule for ${to} yet.`]),
      ...(e ? [`Related team decision shown on the card: "${e.text}"`, ...(e.new_fact ? [`New since then: "${e.new_fact}"`] : e.why ? [e.why] : [])] : []),
    ]],
    ['How the card was built', [
      ...(merged.length ? [mergedLine(merged, to)] : []),
      ...otherWords(m.merged ?? [], card.input),
      ...(!m.rewritten ? ['The first draft passed the card check.'] : draft ? draftLines(draft) : ['The first draft broke a rule, so the agent rewrote it before it was shown.']),
    ]],
    ['Answer', [card.output, ...recommendedLines(card, m)]],
    ['Result', [`Decision saved to team memory in ${m.store}.`, searchLine(m), ...later]],
  ]);
}

export function followedSteps({ card }: Walk, later: string[] = []): WhyPanel[] {
  const m = card.metadata as Meta;
  return steps([
    ['Question', [firstLine(card.input)]],
    ['Team decision found', [...(m.decision_text ? [`"${m.decision_text}"`] : []), card.plan[1] ?? '', `It was in ${m.found_in === 'knowledge' ? 'team knowledge' : 'team memory'}${m.decided_at ? `, decided on ${when(m.decided_at)}` : ''}.`].filter(Boolean)],
    ['Why it was not asked', [card.reasoning, 'Checked against team memory before asking.']],
    ['Answer', [card.output]],
    ['Result', ['The agent went ahead with the team decision, with the memory record linked as evidence.', ...(card.plan[3] ? [card.plan[3]] : []), ...later]],
  ]);
}

// Which parts of a trace read back from memory differ from what the desk wrote. A trace from an older version may hold
// fewer details; what it does hold has to be the same.
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? 'null';
export function differences(own: TraceBody, read: TraceBody): string[] {
  const text = (['input', 'output', 'reasoning', 'plan'] as const).filter((k) => canon(own[k]) !== canon(read[k]));
  const meta = Object.keys(read.metadata).filter((k) => !['kind', 'subject', 'tokens'].includes(k) && canon(own.metadata[k]) !== canon(read.metadata[k]));
  return [...text, ...meta.map((k) => k.replace(/_/g, ' '))];
}
