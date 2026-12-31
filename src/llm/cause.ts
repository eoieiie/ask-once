// FEED-02 with a model: read the person's own words and suggest the cause and the words they did not know.
// Read loosely (code fences, extra text), judge strictly (cause from the list, words must be on the card,
// no inner talk, META-01). The person still confirms; a failed suggestion just leaves the chips unpicked.
import { cardText, type Card } from '../lib/card.ts';
import { CAUSES, type Cause } from '../lib/feedback.ts';
import { findMeta } from '../lib/meta.ts';
import { LlmError, type Llm, type LlmUsage } from './llm.ts';

export type CauseSuggestion = { cause: Cause; words: string[]; reason: string; usage: LlmUsage; model: string };

export const CAUSE_SYSTEM = [
  'You help a person who could not answer a question card from an AI agent.',
  'Read the card and the person\'s reply. Pick the one main reason the card failed, from this list:',
  'missing_context = the first line did not say what is going on; consequences_hidden = options did not say what changes;',
  'unfamiliar_words = the card used words the person did not know; too_many_options = too many options;',
  'needs_other_window = the person had to open something else to decide; no_reason = the recommendation had no reason.',
  'If the reason is unfamiliar_words, list the exact words from the card the person did not know.',
  'Write "reason" as one plain sentence about the card. Answer with JSON only.',
].join(' ');

export const CAUSE_SCHEMA = {
  type: 'object',
  properties: { cause: { type: 'string', enum: [...CAUSES] }, words: { type: 'array', items: { type: 'string' } }, reason: { type: 'string' } },
  required: ['cause', 'words', 'reason'],
};

export function causePrompt(card: Card, reply: string): string {
  return `Card:\n${cardText(card)}\n\nPerson's reply:\n${reply}`;
}

export function readSuggestion(text: string, card: Card): Omit<CauseSuggestion, 'usage' | 'model'> {
  const body = text.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '');
  const start = body.indexOf('{'), end = body.lastIndexOf('}');
  let j: any;
  try { j = JSON.parse(body.slice(start, end + 1)); } catch { throw new LlmError('bad_json', 'reply has no readable JSON object'); }
  if (!CAUSES.includes(j?.cause)) throw new LlmError('bad_answer', `cause "${String(j?.cause)}" is not in the list`);
  const reason = typeof j.reason === 'string' ? j.reason.trim() : '';
  if (findMeta(reason).length > 0) throw new LlmError('meta_talk', 'reason contains the model\'s inner talk');
  const onCard = cardText(card).toLowerCase();
  const raw: unknown[] = Array.isArray(j.words) ? j.words : [];
  const words = raw.filter((w): w is string => typeof w === 'string').map((w) => w.trim()).filter((w) => w !== '' && onCard.includes(w.toLowerCase()));
  return { cause: j.cause as Cause, words: [...new Set(words)], reason };
}

export async function suggestCause(llm: Llm, card: Card, reply: string): Promise<CauseSuggestion> {
  const r = await llm.complete({ system: CAUSE_SYSTEM, prompt: causePrompt(card, reply), schema: CAUSE_SCHEMA });
  return { ...readSuggestion(r.text, card), usage: r.usage, model: r.model };
}
