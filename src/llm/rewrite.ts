// FEED-04 with a model: the agent's second draft can still break a rule the person approved, because the agent has no
// other way to say it. The desk then asks its own model to say the same card again.
// Read loosely, judge strictly: the same options in the same order, every number kept, no inner talk.
// The desk checks the result like any other draft, so a rewrite that still breaks a rule is held back.
import { cardText, type Card } from '../lib/card.ts';
import { findMeta } from '../lib/meta.ts';
import { LlmError, type Llm, type LlmUsage } from './llm.ts';

export type RewriteAsk = { person: string; words: string[]; rules: string[]; maxSituationChars: number };
export type CardRewriter = { label: string; rewrite(card: Card, ask: RewriteAsk): Promise<{ card: Card; usage?: LlmUsage; model?: string }> };

export const REWRITE_SYSTEM = [
  'An AI agent wrote a question card for a person who runs a small shop. You write the same card again so that this person can decide at once.',
  'Follow every rule the person gave. Never use a word they said they do not know, nor another technical word for it: say what it means for the shop.',
  'Keep every number, price, name and time exactly as written. Keep the same options, with the same ids, in the same order.',
  'Use only facts that are on the card. Do not add facts, do not drop a consequence, do not change what is recommended.',
  'Short everyday sentences. Option labels stay short. Answer with JSON only.',
].join(' ');

export const REWRITE_SCHEMA = {
  type: 'object',
  properties: {
    situation: { type: 'string' },
    options: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, consequence: { type: 'string' } }, required: ['id', 'label', 'consequence'] } },
    reason: { type: 'string' },
    blockedIfLate: { type: 'string' },
  },
  required: ['situation', 'options', 'reason', 'blockedIfLate'],
};

export function rewritePrompt(card: Card, ask: RewriteAsk): string {
  return [
    ...(ask.words.length ? [`Words ${ask.person} does not know: ${ask.words.join(', ')}`] : []),
    ...(ask.rules.length ? [`Rules ${ask.person} gave:`, ...ask.rules.map((r) => `- ${r}`)] : []),
    `The situation is one line of at most ${ask.maxSituationChars} characters and ends with the question.`,
    'Card:',
    JSON.stringify({ situation: card.situation, options: card.options, reason: card.recommendation.reason, blockedIfLate: card.blockedIfLate }, null, 1),
  ].join('\n');
}

// Numbers a reader would miss if they were gone. "p95" is a word, not a number.
const numbers = (s: string) => new Set(s.match(/(?<![\p{L}\p{N}])\d+(?:[.,]\d+)*/gu) ?? []);

export function readRewrite(text: string, card: Card): Card {
  const body = text.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '');
  let j: any;
  try { j = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)); } catch { throw new LlmError('bad_json', 'reply has no readable JSON object'); }
  const line = (v: unknown, was: string): string => {
    if (typeof v !== 'string' || v.trim() === '') throw new LlmError('bad_answer', 'a line of the card is missing');
    const s = v.trim().replace(/\s*\n\s*/g, ' ');
    if (s.length > Math.max(120, was.length * 2.5)) throw new LlmError('bad_answer', 'a line of the card got much longer');
    return s;
  };
  if (!Array.isArray(j?.options) || j.options.length !== card.options.length || j.options.some((o: { id?: unknown }, i: number) => o?.id !== card.options[i]!.id)) {
    throw new LlmError('bad_answer', 'the options are not the same ones');
  }
  const out: Card = {
    ...card,
    situation: line(j.situation, card.situation),
    options: card.options.map((o, i) => ({ id: o.id, label: line(j.options[i].label, o.label), consequence: line(j.options[i].consequence, o.consequence) })),
    recommendation: { ...card.recommendation, reason: line(j.reason, card.recommendation.reason) },
    blockedIfLate: line(j.blockedIfLate, card.blockedIfLate),
  };
  const said = cardText(out);
  if (findMeta(said).length > 0) throw new LlmError('meta_talk', 'the card contains the model\'s inner talk');
  const kept = numbers(said);
  for (const n of numbers(cardText(card))) if (!kept.has(n)) throw new LlmError('bad_answer', `the number ${n} is gone`);
  return out;
}

export function modelRewriter(llm: Llm): CardRewriter {
  return {
    label: llm.label,
    async rewrite(card, ask) {
      const r = await llm.complete({ system: REWRITE_SYSTEM, prompt: rewritePrompt(card, ask), schema: REWRITE_SCHEMA });
      return { card: readRewrite(r.text, card), usage: r.usage, model: r.model };
    },
  };
}
