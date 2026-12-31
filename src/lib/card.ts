// FORM: every question reaches the human as one card with the same five parts.
// Pure functions only. Thresholds marked "estimate" are not measured yet.

export type OptionItem = { id: string; label: string; consequence: string };

export type Card = {
  id: string;
  recipient: string;            // person id
  askedBy: string[];            // agent ids (ASK-02 merges add to this list)
  situation: string;            // one line: what is happening and why a decision is needed
  options: OptionItem[];
  recommendation: { optionId: string; reason: string };
  deadline: string;             // ISO 8601
  blockedIfLate: string;        // what stops if nobody answers in time
  context?: { summary: string; links?: string[] };
  appliedRuleIds?: string[];    // question rules followed when building this card (FEED-04)
  retrievedRuleIds?: string[];  // question rules that the memory search returned (FEED-05)
};

// Machine-checkable part of a person's approved question rules.
export type CardConstraints = {
  maxOptions: number;             // default 3
  maxSituationChars: number;      // default 140 (estimate)
  unfamiliarWords: string[];      // words this person did not understand before
  forbidLinkOnlyContext: boolean; // FORM-03, default true
};

export const DEFAULT_CONSTRAINTS: CardConstraints = {
  maxOptions: 3,
  maxSituationChars: 140,
  unfamiliarWords: [],
  forbidLinkOnlyContext: true,
};

export type CardProblem = { rule: string; code: string; detail?: string };

const blank = (s: string | undefined): boolean => s === undefined || s.trim() === '';
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whole words only, plural included: "ttl" is on a card that says "(ttl)", and not on one that says "a little slower".
export const hasWord = (text: string, word: string): boolean =>
  word.trim() !== '' && new RegExp(`(?<![\\p{L}\\p{N}])${escRe(word.trim())}(?:e?s)?(?![\\p{L}\\p{N}])`, 'iu').test(text);

export function checkCard(card: Card, constraints: CardConstraints = DEFAULT_CONSTRAINTS): CardProblem[] {
  const problems: CardProblem[] = [];
  const add = (code: string, detail?: string, rule = 'FORM-02') => problems.push({ rule, code, detail });

  if (blank(card.situation)) add('situation-empty');
  else {
    if (/[\r\n]/.test(card.situation)) add('situation-not-one-line');
    if (card.situation.trim().length > constraints.maxSituationChars) add('situation-too-long', `${card.situation.trim().length} > ${constraints.maxSituationChars}`);
  }

  if (card.options.length < 2) add('too-few-options', String(card.options.length));
  if (card.options.length > constraints.maxOptions) add('too-many-options', `${card.options.length} > ${constraints.maxOptions}`);
  const ids = new Set<string>();
  for (const o of card.options) {
    if (blank(o.label)) add('option-label-empty', o.id);
    if (blank(o.consequence)) add('option-consequence-empty', o.id);
    if (ids.has(o.id)) add('option-id-duplicate', o.id);
    ids.add(o.id);
  }

  if (!ids.has(card.recommendation.optionId)) add('recommendation-not-an-option', card.recommendation.optionId);
  if (blank(card.recommendation.reason)) add('recommendation-reason-empty');

  if (blank(card.deadline) || Number.isNaN(Date.parse(card.deadline))) add('deadline-invalid', card.deadline);
  if (blank(card.blockedIfLate)) add('blocked-if-late-empty');

  if (constraints.forbidLinkOnlyContext && card.context && (card.context.links?.length ?? 0) > 0 && blank(card.context.summary)) {
    add('link-only-context', undefined, 'FORM-03');
  }

  const text = cardText(card);
  for (const w of constraints.unfamiliarWords) if (hasWord(text, w)) add('unfamiliar-word', w);
  return problems;
}

export function cardText(card: Card): string {
  return [
    card.situation,
    ...card.options.flatMap((o) => [o.label, o.consequence]),
    card.recommendation.reason,
    card.blockedIfLate,
    card.context?.summary ?? '',
  ].join('\n');
}

// Merge person constraints from approved rules: the strictest value wins.
export function mergeConstraints(base: CardConstraints, extra: Partial<CardConstraints>[]): CardConstraints {
  return extra.reduce<CardConstraints>((acc, e) => ({
    maxOptions: Math.min(acc.maxOptions, e.maxOptions ?? acc.maxOptions),
    maxSituationChars: Math.min(acc.maxSituationChars, e.maxSituationChars ?? acc.maxSituationChars),
    unfamiliarWords: [...new Set([...acc.unfamiliarWords, ...(e.unfamiliarWords ?? [])])],
    forbidLinkOnlyContext: acc.forbidLinkOnlyContext || (e.forbidLinkOnlyContext ?? false),
  }), base);
}
