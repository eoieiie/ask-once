// ASK-01..03: whether to ask at all, merging the same question from several agents, and when to show it.

export type Verdict = 'yes' | 'partly' | 'no' | 'error';

export type MemoryCandidate = {
  id: string;
  kind: 'decision';
  status: 'approved' | 'candidate' | 'superseded';
  verdict: Verdict;     // LLM judgment: does this decision answer the question?
  score: number;        // search score, used only to pick candidates (never to decide)
  approvedAt?: string;
};

export type AskDecision =
  | { action: 'apply'; decisionId: string }
  | { action: 'ask_with_suggestion'; decisionId: string }
  | { action: 'ask' };

export function decideAsk(cands: MemoryCandidate[], memoryAvailable = true): AskDecision {
  if (!memoryAvailable) return { action: 'ask' }; // fail safe: unknown memory means ask
  const live = cands.filter((c) => c.status !== 'superseded');
  const byNewest = (a: MemoryCandidate, b: MemoryCandidate) => (b.approvedAt ?? '').localeCompare(a.approvedAt ?? '');
  const yes = live.filter((c) => c.status === 'approved' && c.verdict === 'yes').sort(byNewest);
  if (yes.length > 0) return { action: 'apply', decisionId: yes[0]!.id };
  const partly = live.filter((c) => c.status === 'approved' && c.verdict === 'partly').sort(byNewest);
  if (partly.length > 0) return { action: 'ask_with_suggestion', decisionId: partly[0]!.id };
  return { action: 'ask' };
}

export type OpenQuestion = { cardId: string; recipient: string; decisionKey?: string; askedBy: string[] };

// ASK-02: same recipient and same decision (same key, or known to be the same) become one card.
export function mergeQuestion(open: OpenQuestion[], incoming: { recipient: string; decisionKey?: string; askedBy: string }, sameAs: (cardId: string) => boolean = () => false):
  { merged: true; cardId: string; open: OpenQuestion[] } | { merged: false; open: OpenQuestion[] } {
  const hit = open.find((q) => q.recipient === incoming.recipient && ((!!incoming.decisionKey && q.decisionKey === incoming.decisionKey) || sameAs(q.cardId)));
  if (!hit) return { merged: false, open };
  const next = open.map((q) => (q === hit && !q.askedBy.includes(incoming.askedBy) ? { ...q, askedBy: [...q.askedBy, incoming.askedBy] } : q));
  return { merged: true, cardId: hit.cardId, open: next };
}

// ASK-03: urgent cards go now; others wait for the person's review window.
export function whenToShow(deadlineIso: string, nextReviewIso: string, nowIso: string): 'now' | 'next_review' {
  const deadline = Date.parse(deadlineIso), review = Date.parse(nextReviewIso), now = Date.parse(nowIso);
  if ([deadline, review, now].some(Number.isNaN)) return 'now';
  return deadline <= review ? 'now' : 'next_review';
}
