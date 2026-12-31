// The demo's agents. Each follows a script, so the scene plays the same way for every visitor.
// Each one drafts a card and, when the desk returns problems, rewrites it in plain words.
import type { Card, CardProblem } from '../lib/card.ts';

// cardId: an outside agent that was sent back to rewrite its draft returns with the number it was given.
export type Draft = Omit<Card, 'id' | 'appliedRuleIds' | 'retrievedRuleIds'> & { decisionKey?: string; followUpOf?: string; cardId?: string };

export type SimulatedAgent = {
  id: string;
  name: string;
  role: string;
  draft(now: Date): Draft;
  revise(card: Card, problems: CardProblem[]): Card;
};

// Plain-word replacements the simulated agents know. A real agent would rewrite with its own model.
export const PLAIN: Record<string, string> = {
  'canary': 'small trial',
  'p95': 'slowest 1 in 20',
  'blast radius': 'how many customers a bug can reach',
  'ttl': 'how long saved results are kept',
  'rollback': 'switch back to the old version',
  'chargeback': 'bank-forced refund',
  'aov': 'average order size',
};

// Whole phrases first, so the sentence still reads naturally after the swap.
export const PLAIN_PHRASES: Record<string, Record<string, string>> = {
  'p95': { 'slower at p95': 'slower for the slowest 1 in 20 visits', 'if p95 rises': 'if pages get slower' },
  'blast radius': { 'larger blast radius': 'a bug would reach every customer', 'smaller blast radius': 'fewer customers are hit' },
};

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "Chargebacks" and "chargeback" are the same word to a person, so look both up.
export function plainKey(word: string): string {
  const k = word.toLowerCase().trim();
  if (PLAIN[k] || PLAIN_PHRASES[k]) return k;
  for (const cut of [k.replace(/es$/, ''), k.replace(/s$/, '')]) if (PLAIN[cut]) return cut;
  return k;
}

export function replaceWord(text: string, word: string): string {
  const key = plainKey(word);
  let out = text;
  for (const [phrase, plain] of Object.entries(PLAIN_PHRASES[key] ?? {})) out = out.replace(new RegExp(escRe(phrase), 'gi'), plain);
  const plain = PLAIN[key];
  if (!plain) return out;
  return out.replace(new RegExp(`\\b${escRe(key)}(e?s)?\\b`, 'gi'), (m, plural: string | undefined, offset: number, whole: string) => {
    const startOfSentence = offset === 0 || /[.!?]\s*$/.test(whole.slice(0, offset));
    const p = plural && !plain.endsWith('s') ? `${plain}s` : plain;
    return startOfSentence || m[0] === m[0]!.toUpperCase() && /[A-Z]/.test(m[0]!) ? p[0]!.toUpperCase() + p.slice(1) : p;
  });
}

function rewriteWords(card: Card, problems: CardProblem[]): Card {
  const words = problems.filter((p) => p.code === 'unfamiliar-word' && p.detail).map((p) => p.detail!);
  if (words.length === 0) return card;
  const fix = (s: string) => words.reduce(replaceWord, s);
  return {
    ...card,
    situation: fix(card.situation),
    options: card.options.map((o) => ({ ...o, label: fix(o.label), consequence: fix(o.consequence) })),
    recommendation: { ...card.recommendation, reason: fix(card.recommendation.reason) },
    blockedIfLate: fix(card.blockedIfLate),
    context: card.context ? { ...card.context, summary: fix(card.context.summary) } : undefined,
  };
}

const at = (now: Date, hours: number) => new Date(now.getTime() + hours * 3600_000).toISOString();

// Asks first. Its card uses words Mina does not know.
export const buildAgent: SimulatedAgent = {
  id: 'agent-build',
  name: 'Release agent',
  role: 'Ships code for Joon',
  draft: (now) => ({
    recipient: 'mina',
    askedBy: ['agent-build'],
    situation: 'The new checkout page is ready to ship tonight. Pick how to release it.',
    options: [
      { id: 'canary', label: 'Canary at 5% for one hour', consequence: 'Rollback is automatic if p95 rises.' },
      { id: 'full', label: 'Ship to everyone now', consequence: 'Done tonight, larger blast radius.' },
    ],
    recommendation: { optionId: 'canary', reason: 'Smaller blast radius if something breaks.' },
    deadline: at(now, 3),
    blockedIfLate: 'Tonight\'s release waits until tomorrow.',
  }),
  revise: rewriteWords,
};

// Asks second, about something Mina was never asked before.
export const opsAgent: SimulatedAgent = {
  id: 'agent-ops',
  name: 'Store agent',
  role: 'Runs the shop for Mina',
  draft: (now) => ({
    recipient: 'mina',
    askedBy: ['agent-ops'],
    situation: 'Search results are saved for 24 hours, so sale prices can show a day late. Change it?',
    options: [
      { id: 'keep', label: 'Keep 24 hours', consequence: 'No change. Sale prices can lag up to a day.' },
      { id: 'hour', label: 'Shorten to 1 hour', consequence: 'Prices update within an hour. Pages load 40 ms slower at p95.' },
    ],
    recommendation: { optionId: 'hour', reason: 'The weekend sale starts Friday and late prices cause refunds.' },
    deadline: at(now, 20),
    blockedIfLate: 'The weekend sale starts with day-old prices.',
  }),
  revise: rewriteWords,
};

// Two agents that ask Mina the same decision, under one key: the desk shows it once, asked by both (ASK-02).
const refundDraft = (now: Date, by: string): Draft => ({
  recipient: 'mina',
  askedBy: [by],
  decisionKey: 'refund-late-sale-price',
  situation: 'During last weekend\'s flash sale, 31 orders were charged full price. Refund the difference?',
  options: [
    { id: 'refund-all', label: 'Refund all 31 orders now', consequence: 'About $412 goes back today. No customer has to ask.' },
    { id: 'on-request', label: 'Refund only when asked', consequence: 'Costs less, but expect around 10 support emails.' },
  ],
  recommendation: { optionId: 'refund-all', reason: 'Late refunds after the last sale brought 1-star reviews.' },
  deadline: at(now, 6),
  blockedIfLate: 'Customers who notice first write to support before we refund.',
});

export const supportAgent: SimulatedAgent = { id: 'agent-support', name: 'Support agent', role: 'Answers customers for Mina', draft: (now) => refundDraft(now, 'agent-support'), revise: rewriteWords };
export const financeAgent: SimulatedAgent = { id: 'agent-finance', name: 'Books agent', role: 'Keeps the books for Mina', draft: (now) => refundDraft(now, 'agent-finance'), revise: rewriteWords };

export const AGENTS: Record<string, SimulatedAgent> = Object.fromEntries([buildAgent, opsAgent, supportAgent, financeAgent].map((a) => [a.id, a]));

// The Books agent meets the refund question from its side: its own words, its own options and no key. The desk's model sees
// that one answer settles both.
export const owedAgent: SimulatedAgent = {
  ...financeAgent,
  draft: (now) => ({
    recipient: 'mina',
    askedBy: ['agent-finance'],
    situation: 'The books show 31 orders from last weekend\'s sale paid at full price. Do we give those customers the difference back?',
    options: [
      { id: 'give-back', label: 'Yes, give it back', consequence: 'The $412 leaves this month\'s sales.' },
      { id: 'wait', label: 'No, wait until they ask', consequence: 'The $412 stays open in the books.' },
    ],
    recommendation: { optionId: 'give-back', reason: 'The month can be closed only when this is settled.' },
    deadline: at(now, 8),
    blockedIfLate: 'The books for this month stay open.',
  }),
};

// The Books agent needs what the Store agent already asked, in its own words.
export const priceAgent: SimulatedAgent = {
  ...financeAgent,
  draft: (now) => ({
    recipient: 'mina',
    askedBy: ['agent-finance'],
    situation: 'The refund note for the sale says how late new prices can show in search. Which one should it say?',
    options: [
      { id: 'daily', label: 'Up to a day', consequence: 'Right if search results stay saved for 24 hours.' },
      { id: 'hourly', label: 'Up to an hour', consequence: 'Right only if they are saved for 1 hour.' },
    ],
    recommendation: { optionId: 'daily', reason: 'That is how search works today.' },
    deadline: at(now, 20),
    blockedIfLate: 'The refund note misses the start of the sale.',
  }),
};

// The fictional team (PRIV-02). People approve; agents only ask, propose and report.
export const PEOPLE: Record<string, { id: string; name: string; role: string }> = {
  mina: { id: 'mina', name: 'Mina', role: 'Owns the shop' },
  joon: { id: 'joon', name: 'Joon', role: 'Builds the site' },
};

// Agents that connect from outside (src/mcp.ts) are known by the name their client gives: "claude-code" is Claude Code.
export const OUTSIDE = 'ext-';
// "gemini-cli-mcp-client" is Gemini CLI, "codex-mcp-client" is Codex.
const CLIENT: Record<string, string> = { 'cursor-vscode': 'cursor' };
export const outsideId = (client: string) => OUTSIDE + (CLIENT[client.toLowerCase()] ?? client).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(?<=.)(-mcp)?-client$/, '').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '').replace(/^$/, 'agent');
const titled = (slug: string) => slug.split('-').map((w) => (w === 'cli' ? 'CLI' : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');

export function nameOf(id: string): string {
  const bare = id.replace(/^(agent|person):/, '');
  if (bare.startsWith(OUTSIDE)) return titled(bare.slice(OUTSIDE.length));
  return PEOPLE[bare]?.name ?? AGENTS[bare]?.name ?? (bare === 'ask-once-desk' ? 'Ask Once' : bare);
}
