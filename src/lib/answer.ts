// FORM-04 and FEED-01: how a human answered a card.

export type RawAnswer =
  | { kind: 'option'; optionId: string }
  | { kind: 'dont_know' }
  | { kind: 'again' }
  | { kind: 'text'; text: string };

export type AnswerOutcome =
  | { outcome: 'decided'; optionId: string }
  | { outcome: 'own_answer'; text: string }
  | { outcome: 'failed'; signal: 'dont_know' | 'again' | 'confused'; text?: string };

// Phrases that mean "I could not decide from this question". Korean and English.
const CONFUSED = [
  /모르겠/, /뭔\s*말/, /무슨\s*(말|뜻)/, /다시\s*(질문|물어|설명|정리|줘|해\s*봐)/, /이해\s*(가|를|이)?\s*안/, /헷갈/,
  /\bdon['’]?t\s+(get|understand|know)\b/i, /\b(no idea|never heard)\b/i, /\bask\s+(me\s+)?again\b/i, /\bwhat\s+do\s+you\s+mean\b/i, /\bnot\s+clear\b/i,
];

// A question back is not an answer: "What is p95?", "why", "Canary?". A sentence that tells the agent what to do and ends
// with "ok?" still is one.
const ASKS_OPENLY = /^(?:what(?:['’]?s| is| are| does| do)|why|how (?:is|are|do|does|much|many|long|come)|huh)\b/i;
const ASKS = /^(?:(?:and|but|so|ok|wait|sorry|um),?\s+)*(?:what|why|how|who|whose|which|when|where|is|are|was|does|do|did|can|could|would|should|will)\b/i;
// A complaint about the question is not an answer either: "Too long", "this is confusing", "simpler please". It has to be
// everything that was said, next to words about oneself ("I am busy"): "Too long, make it 1 hour" is an answer.
const COMPLAINT = new RegExp(`^(?:${[
  /(?:(?:this|that|it|the question)(?:['’]s| is| was)? )?(?:way |far |just |really |so )?too (?:long|much|many words|complicated|technical|hard|vague|wordy|confusing)(?: (?:to (?:read|follow|understand)|for me|text|jargon|info|information))*/,
  /(?:(?:this|that|it|the question)(?:['’]s| is| was) )?(?:so |really |very |pretty )?(?:confusing|complicated|unclear|gibberish|hard to (?:read|follow|understand))/,
  /(?:i['’]?m |i am )?(?:so |totally |completely |a bit )?(?:lost|confused)/, /(?:i have )?no clue/,
  /(?:please )?(?:(?:can|could) you )?(?:please )?(?:explain|simplify)(?: (?:this|that|it|the question|please|more|again|better|simply|to me|in (?:plain|simple|normal) (?:words|english|terms)))*/,
  /(?:please )?(?:say|make|put|write) (?:it|this|that|the question) (?:simpler|in (?:plain|simple|normal) (?:words|english|terms))(?: please)?/,
  /(?:simpler|(?:in )?(?:plain|simple|normal) (?:words|english|terms)|(?:a )?(?:shorter|simpler) (?:question|version))(?: please)?/,
  /(?:너무|좀)\s*(?:길|복잡|어렵|어려)\S*/,
].map((re) => re.source).join('|')})$`, 'i');
const ABOUT_ME = /^(?:sorry|please|thanks?|hmm+|ugh|busy|no time|not now|(?:i['’]?m|i am) (?:\w+ )?(?:busy|driving|tired|away|out|in a meeting|at work)|i (?:have|got) no time)\b/i;
const complains = (t: string) => {
  const parts = t.split(/[.,;!\n]+|\s+-\s+/).map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
  return parts.some((x) => COMPLAINT.test(x)) && parts.every((x) => COMPLAINT.test(x) || ABOUT_ME.test(x));
};

const asksBack = (t: string) => t.split(/(?<=[.!?？。])\s+|\n+/).some((s) => {
  const x = s.trim();
  return ASKS_OPENLY.test(x) || (/[?？]$/.test(x) && (ASKS.test(x) || /[가-힣]/.test(x) || x.split(/\s+/).length <= 3));
});

export function classifyAnswer(a: RawAnswer, optionIds: string[]): AnswerOutcome {
  switch (a.kind) {
    case 'option':
      if (!optionIds.includes(a.optionId)) throw new Error(`unknown option ${a.optionId}`);
      return { outcome: 'decided', optionId: a.optionId };
    case 'dont_know':
      return { outcome: 'failed', signal: 'dont_know' };
    case 'again':
      return { outcome: 'failed', signal: 'again' };
    case 'text': {
      const t = a.text.trim();
      if (t === '' || CONFUSED.some((re) => re.test(t)) || asksBack(t) || complains(t)) return { outcome: 'failed', signal: 'confused', text: a.text };
      return { outcome: 'own_answer', text: a.text };
    }
  }
}
