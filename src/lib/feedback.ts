// FEED-02..06: a failed question becomes a question rule for that person, after the person approves it.
import type { Card, CardConstraints } from './card.ts';
import { checkCard, DEFAULT_CONSTRAINTS, mergeConstraints } from './card.ts';

export const CAUSES = [
  'missing_context',      // the situation line did not say what is going on
  'consequences_hidden',  // options did not say what changes
  'unfamiliar_words',     // words the person did not know
  'too_many_options',
  'needs_other_window',   // the person had to open something else to decide
  'no_reason',            // the recommendation had no reason
] as const;
export type Cause = (typeof CAUSES)[number];

export type RuleScope = 'personal' | 'team';
export type RuleStatus = 'candidate' | 'approved' | 'superseded';

export type QuestionRule = {
  id: string;
  person: string;                 // whose rule (FEED-06)
  cause: Cause;
  text: string;                   // one line, as approved by the person
  constraint: Partial<CardConstraints>;
  scope: RuleScope;               // default personal
  status: RuleStatus;
  findQuestion: string;           // the question a future card writer will ask (write/read contract)
  fromFailureId: string;
  approvedAt?: string;
  approvedBy?: string;
  supersedes?: string;
};

export function findQuestionFor(person: string): string {
  // Writers and readers share this exact stem (see design 3, write/read contract).
  return `How should questions to ${person} be written?`;
}

export function ruleCandidate(args: { id: string; person: string; cause: Cause; failureId: string; words?: string[]; maxOptions?: number }): QuestionRule {
  const base = { id: args.id, person: args.person, cause: args.cause, scope: 'personal' as const, status: 'candidate' as const, findQuestion: findQuestionFor(args.person), fromFailureId: args.failureId };
  switch (args.cause) {
    case 'missing_context':
      return { ...base, text: 'Start with one line on what is happening and why a decision is needed now.', constraint: { maxSituationChars: 140 } };
    case 'consequences_hidden':
      return { ...base, text: 'For each option, say what changes if it is chosen.', constraint: {} };
    case 'unfamiliar_words': {
      const words = args.words ?? [];
      return { ...base, text: `Do not use these words; say them plainly: ${words.join(', ')}.`, constraint: { unfamiliarWords: words } };
    }
    case 'too_many_options': {
      const n = Math.max(2, args.maxOptions ?? 2);
      return { ...base, text: `Offer at most ${n} options.`, constraint: { maxOptions: n } };
    }
    case 'needs_other_window':
      return { ...base, text: 'Put everything needed to decide on the card; links are extras only.', constraint: { forbidLinkOnlyContext: true } };
    case 'no_reason':
      return { ...base, text: 'Give the reason for the recommendation in one line.', constraint: {} };
  }
}

// FEED-03: only the person can approve, and only a human can approve.
export function approveRule(rule: QuestionRule, by: { id: string; kind: 'human' | 'agent' }, at: string, editedText?: string, scope: RuleScope = 'personal'): QuestionRule {
  if (by.kind !== 'human') throw new Error('FEED-03: only a human can approve a question rule');
  if (scope === 'personal' && by.id !== rule.person) throw new Error('FEED-03: a personal rule is approved by its person');
  if (rule.status !== 'candidate') throw new Error(`FEED-03: cannot approve a ${rule.status} rule`);
  const text = editedText?.trim() || rule.text, before = rule.constraint.unfamiliarWords;
  const constraint = before && text !== rule.text ? { ...rule.constraint, unfamiliarWords: wordsNamed(text, before) } : rule.constraint;
  return { ...rule, text, constraint, status: 'approved', approvedAt: at, approvedBy: by.id, scope };
}

// The words a rule's sentence names are the words every question is checked for, so whoever edits the sentence edits the check.
function wordsNamed(text: string, before: string[]): string[] {
  const list = /(?:(?:do not|don['’]t) know|say them plainly:)\s+(.+?)(?:[.!?](?:\s|$)|$)/i.exec(text)?.[1]?.toLowerCase();
  if (!list) return before;
  const kept = before.filter((w) => list.includes(w.toLowerCase()));
  const rest = kept.reduce((t, w) => t.replace(w.toLowerCase(), ''), list);
  return [...kept, ...rest.split(/,|\b(?:or|and)\b/).map((w) => w.replace(/["'“”‘’]/g, '').trim()).filter(Boolean)];
}

// FEED-04 and FEED-06: which rules shape a card for this recipient.
export function rulesForRecipient(all: QuestionRule[], recipient: string): QuestionRule[] {
  return all.filter((r) => r.status === 'approved' && (r.scope === 'team' || r.person === recipient));
}

export function constraintsFor(all: QuestionRule[], recipient: string): CardConstraints {
  return mergeConstraints(DEFAULT_CONSTRAINTS, rulesForRecipient(all, recipient).map((r) => r.constraint));
}

// ASK-06 for rules: a newer approved rule with the same person and cause replaces the older one.
// The older rule is kept with status "superseded" (never deleted).
export function supersede(all: QuestionRule[], newer: QuestionRule): QuestionRule[] {
  if (newer.status !== 'approved') throw new Error('ASK-06: only an approved rule can supersede');
  const older = all.find((r) => r.id !== newer.id && r.status === 'approved' && r.person === newer.person && r.cause === newer.cause);
  const marked = all.map((r) => (older && r.id === older.id ? { ...r, status: 'superseded' as const } : r));
  const placed = { ...newer, supersedes: older?.id };
  return marked.some((r) => r.id === newer.id) ? marked.map((r) => (r.id === newer.id ? placed : r)) : [...marked, placed];
}

export type RepeatKind = 'first' | 'repeat_not_found' | 'repeat_not_followed';

// FEED-05: was there already an approved rule for this cause when the failed card was built?
export function classifyRepeat(failedCard: Card, cause: Cause, rulesAtBuildTime: QuestionRule[]): { kind: RepeatKind; ruleId?: string } {
  const prior = rulesAtBuildTime.find((r) => r.status === 'approved' && r.cause === cause && (r.scope === 'team' || r.person === failedCard.recipient));
  if (!prior) return { kind: 'first' };
  const retrieved = failedCard.retrievedRuleIds ?? [];
  if (!retrieved.includes(prior.id)) return { kind: 'repeat_not_found', ruleId: prior.id };
  return { kind: 'repeat_not_followed', ruleId: prior.id };
}

// A card follows a rule if the card checker finds no problem under that rule's constraint
// and the card says it applied the rule.
export function cardFollowsRule(card: Card, rule: QuestionRule): boolean {
  const c = mergeConstraints(DEFAULT_CONSTRAINTS, [rule.constraint]);
  return checkCard(card, c).length === 0 && (card.appliedRuleIds ?? []).includes(rule.id);
}
