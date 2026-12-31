// The question desk: agents hand it a draft, the person sees one card, answers once.
// A failed answer becomes a question rule after the person approves it; later cards to that
// person are checked against the rule before they are shown (FORM-02, FEED-01..05, ASK-02, ASK-05, TRACE-02..04).
// Everything is kept in SQLite (survives a restart) and every decision is appended to the ledger (LEDG-01).
import { cardText, checkCard, type Card, type CardProblem } from '../lib/card.ts';
import { classifyAnswer, type RawAnswer } from '../lib/answer.ts';
import { decideAsk, mergeQuestion } from '../lib/ask.ts';
import { approveRule, classifyRepeat, constraintsFor, findQuestionFor, ruleCandidate, type Cause, type QuestionRule } from '../lib/feedback.ts';
import { DeskDb, sha256 } from './db.ts';
import { DeskError } from './errors.ts';
import { DESK, personSpace, type DeskCtx } from './ctx.ts';
import { Approvals } from './outside.ts';
import { Requests } from './requests.ts';
import { nameOf, type SimulatedAgent } from './agents.ts';
import { bandOf, type Band, type DecisionTrace, type MemoryStore, type RecallHit, type Space, type TraceBody, type TraceRef, type TraceTokens } from './store.ts';
import { RULE_USE, decidedSteps, differences, followedSteps, mergedLine, otherWords, type Walk, type WhyPanel } from './walk.ts';
import { and, or, sentence, utc, when } from './words.ts';
import { MekoError } from '../meko/parse.ts';
import { suggestCause } from '../llm/cause.ts';
import { LlmError, type Llm } from '../llm/llm.ts';
import type { DecisionJudge, JudgeVerdict, PastDecision } from '../llm/judge.ts';
import type { CardRewriter } from '../llm/rewrite.ts';

export { DeskError } from './errors.ts';
export type { WhyPanel } from './walk.ts';
type Kept = Omit<TraceRef, 'tokensTracked'>;

export type CardState = 'shown' | 'held' | 'decided' | 'failed' | 'followed';
export type Attempt = { card: Card; problems: CardProblem[]; by?: 'desk' }; // by: the desk's own model said the card again
export type DeskCard = {
  card: Card;
  state: CardState;
  attempts: Attempt[];            // drafts in order; the last one is what the person saw (or what was held)
  rulesFound: QuestionRule[];     // approved rules the search returned when the card was built
  memory: 'read' | 'unknown';     // unknown = memory was down, so the card was asked without rules
  decisionKey?: string;
  followUpOf?: string;            // the card this one asks again, after its answer became a rule
  merged: Array<{ agentId: string; at: string; situation: string; why?: string; judge?: string; tokens?: TraceTokens }>; // ASK-02: another agent asked for the same decision; why the judge took it for the same
  askedAt: string;
  openedAt?: string;
  answeredAt?: string;
  answer?: { raw: RawAnswer; outcome: ReturnType<typeof classifyAnswer> };
  decisionMemoryId?: string;
  recall?: 'remembered' | 'saved_not_found';
  failureId?: string;
  followed?: { memoryId: string; text: string; choice: string; means?: string; at?: string; why: string; judge: string; from?: 'memory' | 'knowledge' }; // ASK-01: not asked, the team decision was followed
  foundDecision?: { memoryId: string; text: string; why: string; newFact?: string };          // ASK-01: related decision shown on the card, and what is new since
  askNextTime?: { at: string };   // ASK-04: the person took the decision back, so agents ask again instead of following it
  memoryChecked?: boolean;        // ASK-01 ran: team memory was searched for an earlier decision before asking
  checkTokens?: TraceTokens;      // model tokens the decision check used
  waitingTokens?: TraceTokens;    // and the check against questions already waiting, when it told them apart
  rewriteTokens?: TraceTokens;    // model tokens the desk used to say the card again
  firstLook?: { band: Band; best?: number };              // how well team memory answered the question before it was asked
  learned?: { before: Band; after: Band; match?: number; by?: 'meko' }; // the same search again, once the answer was saved; by Meko itself when it can
  promoted?: { at: string; after: string };               // another agent followed this decision (card id), so it moved into team knowledge
  trace?: Kept;                   // TRACE-01: where the decision trace is kept
  draftTrace?: Kept;              // and the trace of a first draft a rule sent back
};
export type Failure = { id: string; cardId: string; signal: string; text?: string; at: string; suggestTokens?: TraceTokens; repeat?: ReturnType<typeof classifyRepeat>; cause?: Cause; causeBy?: 'desk'; ruleId?: string }; // causeBy: the model read the cause in the answer
export type RuleEntry = QuestionRule & { memoryId?: string; recall?: 'remembered' | 'saved_not_found'; trace?: Kept };

// A word from the card, spelled the way the person wrote it back. If they did not, a capital that only opens a line goes.
const asWritten = (w: string, said: string, lines: string[]) => {
  const i = said.toLowerCase().indexOf(w.toLowerCase());
  if (i >= 0) return said.slice(i, i + w.length);
  return /^[A-Z][a-z]/.test(w) && !lines.some((l) => l.indexOf(w) > 0) ? w[0]!.toLowerCase() + w.slice(1) : w;
};
export const problemText = (p: CardProblem, to: string) =>
  p.code === 'unfamiliar-word' ? `a word ${to} does not know ("${p.detail}")`
  : p.code === 'too-many-options' ? `too many options (${p.detail})`
  : p.code.replace(/-/g, ' ') + (p.detail ? ` (${p.detail})` : '');
// The words one draft broke are named together.
const problemsText = (ps: CardProblem[], to: string) => {
  const words = ps.filter((p) => p.code === 'unfamiliar-word');
  return (words.length < 2 ? ps.map((p) => problemText(p, to))
    : [`words ${to} does not know (${words.map((p) => `"${p.detail}"`).join(', ')})`, ...ps.filter((p) => p.code !== 'unfamiliar-word').map((p) => problemText(p, to))]).join(', ');
};
// Did this rule change the card? Only rules with a check can say so; the others are written into the draft by the agent.
const ruleUse = (r: QuestionRule, problems: CardProblem[]): 'changed' | 'followed' | undefined => {
  const c = r.constraint;
  const broke = (c.unfamiliarWords?.length && problems.some((p) => p.code === 'unfamiliar-word' && c.unfamiliarWords!.includes(p.detail ?? '')))
    || (c.maxOptions !== undefined && problems.some((p) => p.code === 'too-many-options'))
    || (c.maxSituationChars !== undefined && problems.some((p) => p.code === 'situation-too-long'))
    || (c.forbidLinkOnlyContext && problems.some((p) => p.code === 'link-only-context'));
  if (broke) return 'changed';
  const checkable = !!c.unfamiliarWords?.length || c.maxOptions !== undefined || c.maxSituationChars !== undefined || !!c.forbidLinkOnlyContext;
  return checkable ? 'followed' : undefined;
};
const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};
const CAUSE_TEXT: Record<Cause, string> = {
  missing_context: 'the card did not say what was going on',
  consequences_hidden: 'the options did not say what each one changes',
  unfamiliar_words: 'the card used words the person did not know',
  too_many_options: 'the card had too many options',
  needs_other_window: 'the person had to open something else to decide',
  no_reason: 'the recommendation had no reason',
};
const tokensOf = (dc: DeskCard): { tokens?: TraceTokens[] } => {
  const all = [dc.checkTokens, dc.waitingTokens, ...dc.merged.map((m) => m.tokens), dc.rewriteTokens].filter((x): x is TraceTokens => !!x);
  return all.length ? { tokens: all } : {};
};
const mergedWords = (dc: DeskCard) => dc.merged.map((m) => ({ agent: m.agentId, asked: m.situation, ...(m.why ? { why: m.why } : {}) }));
const kept = ({ datapackId, conversationId, messageId }: TraceRef): Kept => ({ datapackId, conversationId, messageId });
const codes = (ps: CardProblem[]) => ps.map((p) => p.code + (p.detail ? `:${p.detail}` : '')).sort().join(', ') || 'none';

export class Desk {
  readonly cards: DeskCard[];
  readonly failures: Failure[];
  readonly rules: RuleEntry[];
  readonly approvals: Approvals;
  readonly requests: Requests;
  readonly db: DeskDb;
  private readonly store: MemoryStore;
  private readonly now: () => Date;
  private readonly ctx: DeskCtx;
  private readonly judge?: DecisionJudge;
  private readonly rewriter?: CardRewriter;
  private readonly learn: boolean;
  private readonly readBack = new Map<string, TraceBody>(); // traces read back from memory: once written, a trace stays as it is
  private readonly looked = new Map<string, Awaited<ReturnType<Desk['lookUp']>>>(); // memory already checked for a draft that went back to its agent
  private readonly apart = new Map<string, string[]>(); // waiting questions that draft was already told apart from
  // judge: a model checks whether a past decision already answers a question. rewriter: a model says a card again when
  // the agent's own second draft still breaks a rule. learn: search memory and team knowledge together, check after each
  // answer that the same search now finds it, and move a decision into team knowledge once another agent has followed it.
  constructor(store: MemoryStore, now: () => Date = () => new Date(), db: DeskDb = new DeskDb(), opts: { judge?: DecisionJudge; rewriter?: CardRewriter; learn?: boolean } = {}) {
    this.store = store; this.now = now; this.db = db; this.judge = opts.judge; this.rewriter = opts.rewriter; this.learn = !!opts.learn;
    this.cards = db.list<DeskCard>('card');
    this.failures = db.list<Failure>('failure');
    this.rules = db.list<RuleEntry>('rule');
    this.ctx = {
      db, store,
      iso: () => this.now().toISOString(),
      id: (prefix) => `${prefix}-${db.nextNumber()}`,
      log: (actor, kind, subject, body) => db.append(actor, kind, subject, body ?? null, this.now().toISOString()),
      trace: async (agentId, t, space = 'team') => {
        if (!store.trace) return undefined;
        try {
          const ref = await store.trace(space, agentId, t);
          db.append(DESK, 'trace_saved', t.subject, { kind: t.kind, datapackId: ref.datapackId, conversationId: ref.conversationId, messageId: ref.messageId, tokensTracked: ref.tokensTracked, ...(t.tokens?.length ? { tokens: t.tokens.reduce((n, u) => n + u.input + u.output, 0) } : {}) }, this.now().toISOString());
          return ref;
        } catch (e) {
          db.append(DESK, 'trace_not_saved', t.subject, { kind: t.kind, error: e instanceof MekoError ? e.code : (e as Error).name }, this.now().toISOString());
          return undefined;
        }
      },
    };
    this.approvals = new Approvals(this.ctx);
    this.requests = new Requests(this.ctx);
  }

  get storeLabel() { return this.store.label; }
  private iso() { return this.ctx.iso(); }
  private saveCard(dc: DeskCard) { this.db.put('card', dc.card.id, dc); }
  private saveFailure(f: Failure) { this.db.put('failure', f.id, f); }
  private saveRule(r: RuleEntry) { this.db.put('rule', r.id, r); }
  card(id: string): DeskCard {
    const c = this.cards.find((x) => x.card.id === id);
    if (!c) throw new DeskError('not_found', `no card ${id}`);
    return c;
  }

  // FEED-04/05: read the person's approved rules from memory, never from the desk's own list.
  async rulesFromMemory(person: string, agentId: string): Promise<QuestionRule[]> {
    const hits = await this.store.search(personSpace(person), agentId, findQuestionFor(person), 10);
    const out: QuestionRule[] = [];
    for (const h of hits) {
      const m = h.metadata;
      if (m.type !== 'question_rule' || m.person !== person || m.status !== 'approved' || typeof m.rule !== 'string') continue;
      try { out.push(JSON.parse(m.rule) as QuestionRule); } catch { /* skip unreadable rows */ }
    }
    return out;
  }

  // An agent asks. The team may have decided it (ASK-01), or another agent may be waiting for the same answer (ASK-02).
  // Otherwise the desk checks the draft against the person's rules, lets the agent fix it once, then shows or holds it.
  async ask(agent: SimulatedAgent): Promise<DeskCard> {
    const { decisionKey, followUpOf, cardId: given, ...draft } = agent.draft(this.now());
    const actor = `agent:${agent.id}`;
    // The same for sure: the same key, the same agent sending the same words again, or a second try at one failed question.
    const open = this.cards.filter((c) => c.state === 'shown').map((c) => ({ cardId: c.card.id, recipient: c.card.recipient, decisionKey: c.decisionKey, askedBy: c.card.askedBy }));
    const known = mergeQuestion(open, { recipient: draft.recipient, decisionKey, askedBy: agent.id }, (id) => {
      const c = this.card(id);
      return (!!followUpOf && c.followUpOf === followUpOf) || (c.card.askedBy.includes(agent.id) && c.attempts.some((a) => a.card.situation === draft.situation));
    });
    if (known.merged) return this.join(this.card(known.cardId), agent.id, draft.situation, decisionKey ? { decisionKey } : {});
    const cardId = given ?? this.ctx.id('card');
    let look: Awaited<ReturnType<Desk['lookUp']>>;
    let found: DeskCard['foundDecision'];
    let checked: Pick<DeskCard, 'memoryChecked' | 'checkTokens' | 'waitingTokens' | 'firstLook'> = {};
    // A follow-up after a failed answer is the same question; memory was already checked for it.
    if ((this.judge || this.learn) && !followUpOf) {
      look = this.looked.get(cardId) ?? await this.lookUp(cardId, draft, agent.id);
      if (look) checked = { ...(this.judge ? { memoryChecked: true } : {}), ...(look.tokens ? { checkTokens: look.tokens } : {}), ...(look.firstLook ? { firstLook: look.firstLook } : {}) };
      if (look?.action === 'apply') {
        const card: Card = { ...draft, id: cardId, retrievedRuleIds: [], appliedRuleIds: [] };
        const dc: DeskCard = { card, state: 'followed', attempts: [{ card, problems: [] }], rulesFound: [], memory: 'read', decisionKey, merged: [], askedAt: this.iso(), followed: look.followed, ...checked };
        this.cards.push(dc);
        this.saveCard(dc);
        this.ctx.log(actor, 'decision_followed', cardId, { memoryId: look.followed.memoryId, choice: look.followed.choice });
        await this.promoteFollowed(dc);
        await this.keepTraces(dc);
        return dc;
      }
      if (look?.action === 'ask_with_suggestion') found = look.found;
    }
    if (!followUpOf) {
      const w = await this.waitingToo(cardId, draft, agent.id);
      if (w?.same) { this.looked.delete(cardId); return this.join(w.same, agent.id, draft.situation, {}, { why: w.why, judge: this.judge!.label, ...(w.tokens ? { tokens: w.tokens } : {}) }); }
      if (w?.tokens) checked.waitingTokens = w.tokens;
    }
    let rulesFound: QuestionRule[] = [];
    let memory: DeskCard['memory'] = 'read';
    try { rulesFound = await this.rulesFromMemory(draft.recipient, agent.id); } catch { memory = 'unknown'; }
    const constraints = constraintsFor(rulesFound, draft.recipient);
    const ruleIds = rulesFound.map((r) => r.id);
    let card: Card = { ...draft, id: cardId, retrievedRuleIds: ruleIds, appliedRuleIds: ruleIds };
    const attempts: Attempt[] = [{ card, problems: checkCard(card, constraints) }];
    if (attempts[0]!.problems.length > 0) {
      if (look) this.looked.set(cardId, look);
      card = agent.revise(card, attempts[0]!.problems); // an outside agent throws DraftReturned here, and comes back with a second draft
      this.looked.delete(cardId);
      this.apart.delete(cardId);
      attempts.push({ card, problems: checkCard(card, constraints) });
    }
    // The agent has no other way to say it: the desk's model says the same card again, and the result is checked like any draft.
    let rewriteTokens: TraceTokens | undefined;
    if (this.rewriter && attempts[attempts.length - 1]!.problems.length > 0) {
      try {
        const words = [...new Set([...(constraints.unfamiliarWords ?? []), ...attempts.flatMap((a) => a.problems).filter((p) => p.code === 'unfamiliar-word' && p.detail).map((p) => p.detail!)])].slice(0, 30);
        const r = await this.rewriter.rewrite(card, { person: nameOf(draft.recipient), words, rules: rulesFound.map((x) => x.text), maxSituationChars: constraints.maxSituationChars });
        card = r.card;
        attempts.push({ card, problems: checkCard(card, constraints), by: 'desk' });
        if (r.usage) rewriteTokens = { name: 'card rewrite', model: r.model ?? this.rewriter.label, input: r.usage.input, output: r.usage.output };
        this.ctx.log(DESK, 'card_rewritten', cardId, { model: r.model ?? this.rewriter.label, result: codes(attempts[attempts.length - 1]!.problems), ...(r.usage ? { tokens: r.usage } : {}) });
      } catch (e) {
        this.ctx.log(DESK, 'card_rewrite_failed', cardId, { code: e instanceof LlmError ? e.code : 'error' });
      }
    }
    const last = attempts[attempts.length - 1]!;
    const dc: DeskCard = { card: last.card, state: last.problems.length === 0 ? 'shown' : 'held', attempts, rulesFound, memory, decisionKey, ...(followUpOf ? { followUpOf } : {}), merged: [], askedAt: this.iso(), ...(found ? { foundDecision: found } : {}), ...checked, ...(rewriteTokens ? { rewriteTokens } : {}) };
    this.cards.push(dc);
    this.saveCard(dc);
    this.ctx.log(actor, dc.state === 'shown' ? 'card_shown' : 'card_held', card.id, { recipient: card.recipient, memory, rulesFound: ruleIds, firstDraft: codes(attempts[0]!.problems), rewritten: attempts.length > 1 });
    if (dc.state === 'shown' && attempts.length > 1) await this.traceDraft(dc);
    return dc;
  }

  // One card, one answer, for every agent that needs it. An agent that sends the same question again gets its card back.
  private join(dc: DeskCard, agentId: string, situation: string, body: Record<string, unknown>, by: Pick<DeskCard['merged'][number], 'why' | 'judge' | 'tokens'> = {}): DeskCard {
    const first = !dc.card.askedBy.includes(agentId);
    if (first) {
      dc.card.askedBy = [...dc.card.askedBy, agentId];
      dc.merged.push({ agentId, at: this.iso(), situation, ...by });
      this.saveCard(dc);
    }
    this.ctx.log(`agent:${agentId}`, first ? 'question_merged' : 'question_repeated', dc.card.id, { ...body, askedBy: dc.card.askedBy, ...(by.judge ? { why: by.why, judge: by.judge } : {}), ...(by.tokens ? { tokens: { input: by.tokens.input, output: by.tokens.output } } : {}) });
    return dc;
  }

  // Another agent's question may wait for the same person in other words. The judge says whether one answer settles both.
  // Without a judge, or when it does not answer, the person gets both.
  private async waitingToo(cardId: string, draft: { recipient: string; situation: string; options: Card['options'] }, agentId: string) {
    const told = this.apart.get(cardId) ?? [];
    const open = this.cards.filter((c) => c.state === 'shown' && c.card.recipient === draft.recipient && !c.card.askedBy.includes(agentId) && !told.includes(c.card.id)).slice(-8);
    if (!this.judge?.waiting || open.length === 0) return undefined;
    try {
      const { verdicts, usage, model } = await this.judge.waiting({ recipient: draft.recipient, situation: draft.situation, options: draft.options }, open.map((c) => ({ id: c.card.id, situation: c.card.situation, options: c.card.options })));
      const v = verdicts.find((x) => x.verdict === 'yes'), same = v && open.find((c) => c.card.id === v.id && c.state === 'shown');
      this.ctx.log(DESK, 'waiting_checked', cardId, { same: same?.card.id ?? null, verdicts: verdicts.map((x) => x.verdict), judge: this.judge.label, ...(usage ? { tokens: usage } : {}) });
      this.apart.set(cardId, [...told, ...open.filter((c) => c !== same).map((c) => c.card.id)]);
      const tokens: TraceTokens | undefined = usage ? { name: 'waiting check', model: model ?? this.judge.label, input: usage.input, output: usage.output } : undefined;
      return { same, why: v?.why ?? '', tokens };
    } catch (e) {
      this.ctx.log(DESK, 'waiting_check_failed', cardId, { code: e instanceof LlmError ? e.code : 'error' });
      return undefined;
    }
  }

  // ASK-01: before asking, look for an approved team decision that already answers the question.
  // The judge decides (a search score never does); "partly" shows the decision on the card; any failure means ask.
  private async lookUp(cardId: string, draft: { recipient: string; situation: string; options: Card['options'] }, agentId: string) {
    let past: PastDecision[];
    let firstLook: DeskCard['firstLook'];
    const inKnowledge = new Set<string>();
    try {
      if (this.learn && this.store.recall) {
        const r = await this.store.recall('team', agentId, draft.situation, 8);
        firstLook = { band: r.band, ...(this.store.scores && r.best !== undefined ? { best: r.best } : {}) };
        for (const h of r.hits) if (h.from === 'knowledge') inKnowledge.add(h.id);
        past = this.decisionsIn(r.hits);
      } else {
        const hits = await this.store.search('team', agentId, draft.situation, 8);
        past = hits.filter((h) => h.metadata.type === 'decision' && h.metadata.status === 'approved').slice(0, 3)
          .map((h) => ({ id: h.id, text: h.memory, cardId: String(h.metadata.card_id ?? ''), choice: String(h.metadata.choice ?? ''), at: String(h.metadata.at ?? '') }));
      }
    } catch {
      this.ctx.log(DESK, 'memory_check_failed', cardId, { step: 'search' });
      return undefined;
    }
    if (!this.judge) {
      // No model to compare other words. The very same question with the same choices is still never asked twice.
      const said = (c: { situation: string; options: Card['options'] }) => [c.situation, ...c.options.map((o) => o.label)].map((x) => x.trim().replace(/\s+/g, ' ')).join('\n');
      const same = past.filter((x) => { const src = this.decisionFrom(x.id); return !!src && !src.askNextTime && src.card.recipient === draft.recipient && said(src.card) === said(draft); });
      const p = same.sort((x, y) => (y.at ?? '').localeCompare(x.at ?? ''))[0];
      if (!p) return { action: 'ask' as const, tokens: undefined, firstLook };
      const judge = 'same words';
      this.ctx.log(DESK, 'memory_checked', cardId, { action: 'apply', verdicts: ['yes'], judge });
      return { action: 'apply' as const, followed: { memoryId: p.id, text: p.text, ...this.chosen(p), ...(p.at ? { at: p.at } : {}), why: 'It is the same question, word for word.', judge, from: inKnowledge.has(p.id) ? 'knowledge' as const : 'memory' as const }, tokens: undefined, firstLook };
    }
    if (past.length === 0) return { action: 'ask' as const, tokens: undefined, firstLook };
    let verdicts: JudgeVerdict[];
    let usage: { input: number; output: number } | undefined;
    let model: string | undefined;
    try { ({ verdicts, usage, model } = await this.judge!.judge({ recipient: draft.recipient, situation: draft.situation, options: draft.options }, past)); } catch (e) {
      this.ctx.log(DESK, 'memory_check_failed', cardId, { step: 'judge', code: e instanceof LlmError ? e.code : 'error' });
      return undefined;
    }
    const takenBack = (id: string) => !!this.decisionFrom(id)?.askNextTime;
    const d = decideAsk(verdicts.map((v) => ({ id: v.id, kind: 'decision' as const, status: 'approved' as const, verdict: v.verdict === 'yes' && takenBack(v.id) ? 'partly' as const : v.verdict, score: 0, approvedAt: past.find((p) => p.id === v.id)?.at })));
    this.ctx.log(DESK, 'memory_checked', cardId, { action: d.action, verdicts: verdicts.map((v) => v.verdict), judge: this.judge!.label, ...(usage ? { tokens: usage } : {}) });
    const tokens: TraceTokens | undefined = usage ? { name: 'decision check', model: model ?? this.judge!.label, input: usage.input, output: usage.output } : undefined;
    if (d.action === 'ask') return { action: 'ask' as const, tokens, firstLook };
    const v = verdicts.find((x) => x.id === d.decisionId)!;
    const p = past.find((x) => x.id === d.decisionId)!;
    if (d.action === 'apply') return { action: 'apply' as const, followed: { memoryId: p.id, text: p.text, ...this.chosen(p), ...(p.at ? { at: p.at } : {}), why: v.why, judge: this.judge!.label, from: inKnowledge.has(p.id) ? 'knowledge' as const : 'memory' as const }, tokens, firstLook };
    const why = v.verdict === 'yes' ? `${nameOf(draft.recipient)} wanted to be asked next time.` : v.why;
    return { action: 'ask_with_suggestion' as const, found: { memoryId: p.id, text: p.text, why, ...(v.newFact ? { newFact: v.newFact } : {}) }, tokens, firstLook };
  }

  // Approved decisions among the hits, best match first. Team knowledge keeps the text and the id of the memory it came
  // from, so the desk's own record says which card and which choice it was.
  private decisionsIn(hits: RecallHit[]): PastDecision[] {
    const out: PastDecision[] = [];
    for (const h of hits) {
      if (out.length >= 3) break;
      if (out.some((p) => p.id === h.id)) continue;
      if (h.from === 'knowledge') {
        const src = this.decisionFrom(h.id);
        if (src) out.push({ id: h.id, text: h.memory, cardId: src.card.id, choice: src.answer?.outcome.outcome === 'decided' ? src.answer.outcome.optionId : 'own_answer', at: src.answeredAt });
      } else if (h.metadata.type === 'decision' && h.metadata.status === 'approved') {
        out.push({ id: h.id, text: h.memory, cardId: String(h.metadata.card_id ?? ''), choice: String(h.metadata.choice ?? ''), at: String(h.metadata.at ?? '') });
      }
    }
    return out;
  }
  private decisionFrom(memoryId: string) { return this.cards.find((c) => c.state === 'decided' && c.decisionMemoryId === memoryId); }

  // What the person chose, in the words the person read then: from the desk's own card, or out of the saved text when another desk saved it.
  private chosen(p: PastDecision): { choice: string; means?: string } {
    const src = this.decisionFrom(p.id), o = src?.answer?.outcome;
    const opt = o?.outcome === 'decided' ? src!.card.options.find((x) => x.id === o.optionId) : undefined;
    if (opt) return { choice: opt.label, means: opt.consequence };
    if (src) return { choice: this.picked(src) };
    const m = / Chosen: (.+?)(?:, which means: (.+?))?(?: Not chosen: .*)?$/.exec(p.text);
    return m ? { choice: m[1]!.replace(/\.$/, ''), ...(m[2] ? { means: m[2] } : {}) } : { choice: p.text };
  }

  // A decision a second agent followed is worth more than one person's note: it moves into the team's knowledge.
  // The person already approved the decision itself, so nothing new needs approval; a failed move changes nothing else.
  private async promoteFollowed(dc: DeskCard) {
    const memoryId = dc.followed!.memoryId, src = this.decisionFrom(memoryId);
    if (!this.learn || !this.store.promote || !src || src.promoted) return;
    if (dc.card.askedBy.every((a) => src.card.askedBy.includes(a))) return; // the agent that asked it first, coming back
    try {
      if (!(await this.store.promote('team', DESK, [memoryId])).includes(memoryId)) return;
      src.promoted = { at: this.iso(), after: dc.card.id };
      this.saveCard(src);
      this.ctx.log(DESK, 'decision_promoted', src.card.id, { memoryId, followedOn: dc.card.id });
    } catch (e) {
      this.ctx.log(DESK, 'decision_not_promoted', src.card.id, { memoryId, error: e instanceof MekoError ? e.code : (e as Error).name });
    }
  }

  // ASK-05: a decision counts as remembered only when a fresh search finds it. With learning on, that search is the one
  // the agent ran before asking, word for word, so the desk can say what the answer taught it.
  private async recheck(dc: DeskCard, memoryId: string): Promise<'remembered' | 'saved_not_found'> {
    const agentId = dc.card.askedBy[0] ?? DESK, asked = dc.attempts[0]!.card.situation, first = dc.firstLook;
    if (this.learn && first) {
      const found = (hit: { similarity: number } | undefined, before: Band, by?: 'meko') => {
        if (hit) dc.learned = { before, after: bandOf(hit.similarity), ...(by || this.store.scores ? { match: Math.round(hit.similarity * 100) / 100 } : {}), ...(by ? { by } : {}) };
        return !!hit;
      };
      try {
        const r = await this.store.replay?.('team', agentId, asked);
        if (r && found(r.found.find((h) => h.id === memoryId), r.before, 'meko')) return 'remembered';
      } catch { /* the desk runs the search itself */ }
      try {
        if (this.store.recall && found((await this.store.recall('team', agentId, asked, 8)).hits.find((h) => h.id === memoryId), first.band)) return 'remembered';
      } catch { /* the plain check below decides */ }
    }
    return this.store.verify('team', agentId, memoryId, dc.card.situation);
  }

  // MEAS-01: "asked -> opened" and "opened -> chosen" are timed apart.
  open(cardId: string, person: string): DeskCard {
    const dc = this.card(cardId);
    if (person !== dc.card.recipient) throw new DeskError('forbidden', `card ${cardId} is for ${dc.card.recipient}`);
    if (!dc.openedAt && dc.state === 'shown') {
      dc.openedAt = this.iso();
      this.saveCard(dc);
      this.ctx.log(`person:${person}`, 'card_opened', cardId, {});
    }
    return dc;
  }

  // FORM-04 one click, FEED-01 failure, ASK-05 a decision counts only when found again.
  async answer(cardId: string, raw: RawAnswer, by?: string): Promise<DeskCard> {
    const dc = this.card(cardId);
    if (by !== undefined && by !== dc.card.recipient) throw new DeskError('forbidden', `card ${cardId} is for ${dc.card.recipient}`);
    if (dc.state !== 'shown') throw new DeskError('not_open', `card ${cardId} is ${dc.state}`);
    let outcome: ReturnType<typeof classifyAnswer>;
    try { outcome = classifyAnswer(raw, dc.card.options.map((o) => o.id)); } catch (e) { throw new DeskError('bad_input', (e as Error).message); }
    const at = this.iso();
    const who = `person:${dc.card.recipient}`;
    dc.openedAt ??= at;
    if (outcome.outcome === 'failed') {
      dc.answer = { raw, outcome };
      dc.answeredAt = at;
      const f: Failure = { id: this.ctx.id('failure'), cardId, signal: outcome.signal, text: outcome.text, at };
      this.failures.push(f);
      dc.state = 'failed';
      dc.failureId = f.id;
      this.saveFailure(f); this.saveCard(dc);
      this.ctx.log(who, 'answer_failed', cardId, { signal: outcome.signal, failureId: f.id });
      return dc;
    }
    const opt = outcome.outcome === 'decided' ? dc.card.options.find((o) => o.id === outcome.optionId)! : undefined;
    // The record keeps what the person knew when deciding: the chosen option, what it changes, and what was not chosen.
    // A later check can then tell a known trade-off from a new fact.
    const others = dc.card.options.filter((o) => o.id !== opt?.id).map((o) => o.label).join('; ');
    const text = opt
      ? `Decision by ${nameOf(dc.card.recipient)}: ${dc.card.situation} Chosen: ${opt.label}, which means: ${opt.consequence.replace(/\.?$/, '.')} Not chosen: ${others}.`
      : `Decision by ${nameOf(dc.card.recipient)}: ${dc.card.situation} Chosen: ${outcome.outcome === 'own_answer' ? outcome.text : ''}.`;
    // Nothing is marked answered until memory accepted the decision (a failed save leaves the card open).
    try {
      dc.decisionMemoryId = await this.store.add('team', DESK, text, { type: 'decision', status: 'approved', approved_by: dc.card.recipient, card_id: cardId, choice: opt?.id ?? 'own_answer', asked_by: dc.card.askedBy.join(','), at });
    } catch (e) {
      this.ctx.log(who, 'decision_not_saved', cardId, { error: (e as Error).name });
      throw e;
    }
    dc.answer = { raw, outcome };
    dc.answeredAt = at;
    dc.recall = await this.recheck(dc, dc.decisionMemoryId);
    dc.state = 'decided';
    this.saveCard(dc);
    this.ctx.log(who, 'decision_saved', cardId, { choice: opt?.id ?? 'own_answer', memoryId: dc.decisionMemoryId, recall: dc.recall, ...(dc.learned ? { learned: dc.learned } : {}) });
    await this.keepTraces(dc);
    return dc;
  }

  // ASK-04: a person can take a decision back, and give it back. The decision stays in memory as what was chosen then.
  async askNextTime(cardId: string, on: boolean, by: string): Promise<DeskCard> {
    const dc = this.card(cardId);
    if (dc.state !== 'decided') throw new DeskError('not_open', `${cardId} is ${dc.state}, not decided`);
    if (by !== dc.card.recipient) throw new DeskError('forbidden', `${cardId} was decided by ${nameOf(dc.card.recipient)}`);
    if (!!dc.askNextTime === on) return dc;
    const at = this.iso(), to = nameOf(by);
    if (on) dc.askNextTime = { at }; else delete dc.askNextTime;
    this.saveCard(dc);
    this.ctx.log(by, on ? 'decision_taken_back' : 'decision_given_back', cardId, { memoryId: dc.decisionMemoryId });
    if (on) await this.ctx.trace(DESK, {
      kind: 'ask_next_time', subject: cardId, seed: `${cardId}:${at}`,
      input: `${to} had chosen "${this.picked(dc)}" when ${and(dc.card.askedBy.map(nameOf))} asked: ${dc.card.situation}`,
      output: `${to} wants to be asked next time.`,
      reasoning: 'A decision stands only as long as the person who made it wants it to.',
      plan: ['Kept the decision in team memory as what was chosen then.', `Agents ask ${to} again instead of following it, with the earlier choice on the card.`],
      metadata: { card_id: cardId, decision_memory_id: dc.decisionMemoryId, taken_back_at: at, store: this.store.label },
    });
    return dc;
  }

  // TRACE-01: what each decision trace says. Plain sentences, so the Meko portal reads like the "why" panel.
  // A decision never waits for its trace. One that could not be written then is written after the next decision, or when
  // its audit report is asked for: the same seed makes it the same turn, never a second one.
  private async keepTraces(dc: DeskCard) {
    const late = this.cards.filter((c) => c !== dc && !c.trace && (c.state === 'decided' || c.state === 'followed'));
    for (const c of [dc, ...late]) if (!c.trace && !(await this.traceCard(c))) return;
  }
  private async traceCard(dc: DeskCard) {
    const ref = await this.ctx.trace(dc.card.askedBy[0] ?? DESK, dc.state === 'followed' ? this.followedTrace(dc) : this.decidedTrace(dc));
    if (ref) { dc.trace = kept(ref); this.saveCard(dc); }
    return !!ref;
  }
  // What a draft said before a rule changed it can show what one person does not know, so it stays with that person.
  private async traceDraft(dc: DeskCard) {
    const ref = await this.ctx.trace(DESK, this.draftTrace(dc), this.hasOwnRule(dc) ? personSpace(dc.card.recipient) : 'team');
    if (ref) { dc.draftTrace = kept(ref); this.saveCard(dc); }
  }
  private hasOwnRule(dc: DeskCard) { return dc.rulesFound.some((r) => r.scope === 'personal'); }
  private cardInput(c: Card, opening = `${and(c.askedBy.map(nameOf))} asked ${nameOf(c.recipient)}:`) {
    const rec = c.options.find((o) => o.id === c.recommendation.optionId)?.label ?? c.recommendation.optionId;
    return [
      `${opening} ${sentence(c.situation)}`,
      ...c.options.map((o, i) => `Option ${i + 1}: ${sentence(o.label)} ${sentence(o.consequence)}`),
      `Recommended: ${sentence(rec)} ${sentence(c.recommendation.reason)}`,
    ].join('\n');
  }
  private picked(dc: DeskCard) {
    const o = dc.answer!.outcome;
    return o.outcome === 'decided' ? dc.card.options.find((x) => x.id === o.optionId)?.label ?? o.optionId : o.outcome === 'own_answer' ? o.text : '';
  }
  private decidedTrace(dc: DeskCard): DecisionTrace {
    const c = dc.card;
    const to = nameOf(c.recipient);
    const o = dc.answer!.outcome;
    const picked = this.picked(dc);
    const rewritten = dc.attempts.length > 1;
    const n = dc.rulesFound.length;
    return {
      kind: 'decided', subject: c.id,
      input: this.cardInput(c),
      output: o.outcome === 'decided' ? `${to} chose "${picked}".` : `${to} wrote their own answer: "${picked}".`,
      reasoning: [
        o.outcome === 'decided' && o.optionId === c.recommendation.optionId ? `${to} chose the recommended option in one answer.` : `${to} decided in one answer.`,
        n > 0 ? `The card followed ${n === 1 ? 'an approved question rule' : `${n} approved question rules`} for ${to}.` : `No question rule for ${to} was needed.`,
        !rewritten ? 'The first draft passed the card check.' : dc.attempts.at(-1)!.by === 'desk' ? 'The first draft broke a rule, so the desk said it again in plain words before it was shown.' : 'The first draft broke a rule, so the agent rewrote it before it was shown.',
      ].join(' '),
      plan: [
        dc.memoryChecked ? 'Searched team memory for an earlier decision before asking.' : 'Read the approved question rules from memory.',
        rewritten ? 'Held back the first draft and showed the rewritten card.' : 'Checked the card and showed it.',
        `${to} chose "${picked}".`,
        dc.recall === 'remembered' ? 'Saved the decision to team memory and found it again.' : 'Saved the decision to team memory.',
        ...(dc.learned && dc.learned.before !== 'high' ? [`The search the agent ran before asking graded ${dc.learned.before}; ${dc.learned.by ? 'run again by Meko, it now' : 'it now'} grades ${dc.learned.after}${dc.learned.match === undefined ? '' : `, match ${dc.learned.match}`}.`] : []),
      ],
      metadata: { card_id: c.id, choice: o.outcome === 'decided' ? o.optionId : 'own_answer', recommended: c.recommendation.optionId, asked_by: c.askedBy, merged_from: dc.merged.map((m) => m.agentId), ...(dc.merged.length ? { merged: mergedWords(dc) } : {}), rules: dc.rulesFound.map((r) => r.id), rewritten, decision_memory_id: dc.decisionMemoryId, recall: dc.recall, ...(dc.learned ? { learned: dc.learned } : {}), asked_at: dc.askedAt, answered_at: dc.answeredAt, store: this.store.label,
        rules_read: dc.memory === 'read', rule_use: Object.fromEntries(dc.rulesFound.map((r) => [r.id, ruleUse(r, dc.attempts[0]!.problems)]).filter(([, use]) => use)),
        ...(dc.firstLook ? { first_match: dc.firstLook.best ?? null } : {}),
        ...(dc.foundDecision ? { earlier_decision: { memory_id: dc.foundDecision.memoryId, text: dc.foundDecision.text, ...(dc.foundDecision.newFact ? { new_fact: dc.foundDecision.newFact } : {}), ...(dc.foundDecision.why ? { why: dc.foundDecision.why } : {}) } } : {}) },
      ...tokensOf(dc),
    };
  }
  // The desk held back what an agent wrote: what it was, what the person saw instead, and why.
  private draftTrace(dc: DeskCard): DecisionTrace {
    const c = dc.card, to = nameOf(c.recipient), first = dc.attempts[0]!, by = and(first.card.askedBy.map(nameOf));
    return {
      kind: 'draft_rewritten', subject: c.id,
      input: this.cardInput(first.card, `${by} first wrote:`),
      output: this.cardInput(c, `${to} saw:`),
      reasoning: `It was held back for ${problemsText(first.problems, to)}.`,
      plan: [`Checked the draft against the card format and ${to}'s approved rules.`, `Held it back before ${to} saw it.`,
        dc.attempts.at(-1)!.by === 'desk' ? 'The agent had no other way to say it, so the desk said it again in plain words, and that draft passed the check.' : 'The agent rewrote it, and the new draft passed the check.'],
      metadata: { card_id: c.id, rules: dc.rulesFound.map((r) => r.id), problems: first.problems.map((p) => ({ code: p.code, ...(p.detail ? { detail: p.detail } : {}) })), drafts: dc.attempts.length, store: this.store.label },
      ...(dc.rewriteTokens ? { tokens: [dc.rewriteTokens] } : {}),
    };
  }
  private followedTrace(dc: DeskCard): DecisionTrace {
    const c = dc.card;
    const f = dc.followed!;
    const to = nameOf(c.recipient);
    const label = f.choice;
    const src = this.decisionFrom(f.memoryId);
    return {
      kind: 'followed', subject: c.id,
      input: `${and(c.askedBy.map(nameOf))} was about to ask ${to}: ${c.situation}`,
      output: `Went with "${label}" without asking ${to}, because the team had already decided it.`,
      reasoning: f.why || 'An approved team decision already answers this question.',
      plan: ['Searched team memory before asking.', src ? `Found what ${nameOf(src.card.recipient)} chose when ${and(src.card.askedBy.map(nameOf))} asked: "${this.picked(src)}".` : 'Found an approved team decision.', `Went with "${label}" without asking ${to}.`, ...(src?.promoted?.after === c.id ? ['Moved the decision into team knowledge, because a second agent used it.'] : [])],
      metadata: { card_id: c.id, ...(src ? { followed_card_id: src.card.id } : {}), followed_memory_id: f.memoryId, choice: f.choice, judge: f.judge, asked_at: dc.askedAt, store: this.store.label, decision_text: f.text, found_in: f.from ?? 'memory', ...(f.at ? { decided_at: f.at } : {}) },
      ...tokensOf(dc),
    };
  }
  private ruleTrace(r: RuleEntry): DecisionTrace {
    const f = this.failures.find((x) => x.id === r.fromFailureId);
    const src = f ? this.cards.find((x) => x.card.id === f.cardId) : undefined;
    const person = nameOf(r.person);
    const by = nameOf(r.approvedBy ?? '');
    return {
      kind: 'rule_approved', subject: r.id,
      input: src && f ? `${and(src.card.askedBy.map(nameOf))} asked ${person}: ${src.card.situation} ${person} answered: "${f.text ?? f.signal}"` : `A question to ${person} could not be answered.`,
      output: `${by} approved the question rule: "${r.text}"`,
      reasoning: `The answer showed that ${CAUSE_TEXT[r.cause]}. A rule is used only after a person approves it, and this one covers ${r.scope === 'personal' ? `questions to ${person} only` : 'questions to the whole team'}.`,
      plan: ['Logged the failed answer.', f?.causeBy === 'desk' ? 'Read the cause in the answer and drafted a rule.' : 'Drafted a rule from the cause the person named.', `${by} approved it.`, r.recall === 'remembered' ? `Saved it to ${person}'s memory and found it again.` : `Saved it to ${person}'s memory.`],
      metadata: { rule_id: r.id, failure_id: r.fromFailureId, cause: r.cause, scope: r.scope, person: r.person, memory_id: r.memoryId, recall: r.recall, approved_at: r.approvedAt, store: this.store.label },
      ...(f?.suggestTokens ? { tokens: [f.suggestTokens] } : {}),
    };
  }

  // FEED-02: the person names the cause; the desk drafts a one-line rule candidate (not used until approved).
  // by 'desk': a model read the cause in the answer. The person can still pick another one, which replaces the draft.
  chooseCause(failureId: string, cause: Cause, words: string[] = [], by?: 'desk'): RuleEntry {
    const f = this.failures.find((x) => x.id === failureId);
    if (!f) throw new DeskError('not_found', `no failure ${failureId}`);
    const drafted = f.causeBy === 'desk' && !by ? this.rules.find((r) => r.id === f.ruleId && r.status === 'candidate') : undefined;
    if (f.ruleId && !drafted) throw new DeskError('already_done', `failure ${failureId} already has rule ${f.ruleId}`);
    if (drafted) { drafted.status = 'superseded'; this.saveRule(drafted); }
    const dc = this.card(f.cardId);
    f.cause = cause;
    f.causeBy = by;
    f.repeat = classifyRepeat(dc.card, cause, dc.rulesFound);
    const rule = ruleCandidate({ id: this.ctx.id('rule'), person: dc.card.recipient, cause, failureId, words: words.map((w) => w.trim()).filter(Boolean) });
    f.ruleId = rule.id;
    this.rules.push(rule);
    this.saveFailure(f); this.saveRule(rule);
    this.ctx.log(by ? DESK : `person:${dc.card.recipient}`, by ? 'rule_drafted' : 'cause_chosen', f.id, { cause, repeat: f.repeat.kind, ruleId: rule.id, ...(drafted ? { insteadOf: drafted.id } : {}) });
    return rule;
  }

  // One tap instead of three: a model reads the answer, names the cause and drafts the rule. Only approving it is left to the person.
  async draftRule(failureId: string, llm: Llm | undefined): Promise<RuleEntry> {
    const f = this.failures.find((x) => x.id === failureId);
    if (f?.signal === 'again' && !f.text) throw new DeskError('not_open', 'nothing to read in the answer; pick the cause by hand');
    const s = await this.suggestCause(failureId, llm), { card } = this.card(f!.cardId);
    if (s.cause === 'too_many_options' && card.options.length <= 2) throw new DeskError('bad_input', 'the suggested cause does not fit the card; pick the cause by hand');
    const words = s.words.map((w) => asWritten(w, f!.text ?? '', cardText(card).split('\n')));
    const rule = this.chooseCause(failureId, s.cause, words, 'desk');
    if (s.cause === 'unfamiliar_words' && words.length) { rule.text = `Use plain words. I do not know ${or(words)}.`; this.saveRule(rule); }
    return rule;
  }

  // FEED-02 with a model: a suggestion for the chips. The person still picks; a failed call changes nothing.
  async suggestCause(failureId: string, llm: Llm | undefined) {
    const f = this.failures.find((x) => x.id === failureId);
    if (!f) throw new DeskError('not_found', `no failure ${failureId}`);
    if (!llm) throw new DeskError('not_open', 'no model is set up; pick the cause by hand');
    const dc = this.card(f.cardId);
    const reply = f.text ?? (f.signal === 'dont_know' ? "Don't know" : 'Ask again');
    try {
      const s = await suggestCause(llm, dc.card, reply);
      if (s.usage) { f.suggestTokens = { name: 'cause suggestion', model: s.model, input: s.usage.input, output: s.usage.output }; this.saveFailure(f); }
      this.ctx.log(DESK, 'cause_suggested', f.id, { cause: s.cause, words: s.words.length, model: s.model, tokens: s.usage });
      return s;
    } catch (e) {
      const code = e instanceof LlmError ? e.code : 'error';
      this.ctx.log(DESK, 'cause_suggestion_failed', f.id, { code });
      throw new DeskError(code === 'daily_limit' || code === 'rate_limited' ? 'not_open' : 'bad_input', `model suggestion failed (${code}); pick the cause by hand`);
    }
  }

  // FEED-03: only the person approves; then the rule is written to the person's own datapack and checked by a fresh search.
  async approve(ruleId: string, by: { id: string; kind: 'human' | 'agent' }, editedText?: string): Promise<RuleEntry> {
    const i = this.rules.findIndex((r) => r.id === ruleId);
    if (i < 0) throw new DeskError('not_found', `no rule ${ruleId}`);
    let approved: RuleEntry;
    try { approved = approveRule(this.rules[i]!, by, this.iso(), editedText); } catch (e) {
      this.ctx.log(`${by.kind}:${by.id}`, 'rule_approval_refused', ruleId, { why: (e as Error).message.split(':')[0] });
      throw new DeskError('forbidden', (e as Error).message);
    }
    const text = `${approved.findQuestion} Rule approved by ${nameOf(approved.approvedBy ?? '')}: ${approved.text}`;
    approved.memoryId = await this.store.add(personSpace(approved.person), DESK, text, { type: 'question_rule', person: approved.person, scope: approved.scope, status: 'approved', rule_id: approved.id, cause: approved.cause, approved_by: approved.approvedBy, approved_at: approved.approvedAt, rule: JSON.stringify(approved) });
    approved.recall = await this.store.verify(personSpace(approved.person), DESK, approved.memoryId, approved.findQuestion);
    this.rules[i] = approved;
    this.saveRule(approved);
    this.ctx.log(`person:${by.id}`, 'rule_approved', ruleId, { memoryId: approved.memoryId, recall: approved.recall, scope: approved.scope });
    // What one person could not follow stays with that person, next to the rule itself.
    const ref = await this.ctx.trace(DESK, this.ruleTrace(approved), approved.scope === 'personal' ? personSpace(approved.person) : 'team');
    if (ref) { approved.trace = kept(ref); this.saveRule(approved); }
    return approved;
  }

  // TRACE-02: five steps a stranger can read in two minutes. Once a card is decided they are made from its traces, read
  // back from memory; before that there is no trace yet, and they come from the desk's own record.
  async why(cardId: string): Promise<WhyPanel[]> { return (await this.walk(cardId)).steps; }

  // The same steps with what they were made from. The desk could answer from its own record alone; reading the traces back
  // and comparing the two is what makes the explanation the record's and not the desk's.
  private async walk(cardId: string, fresh = false) {
    const dc = this.card(cardId), to = nameOf(dc.card.recipient);
    if (dc.state !== 'decided' && dc.state !== 'followed') return { steps: this.openSteps(dc), from: 'record' as const, differs: [] as string[] };
    const own = this.ownTraces(dc), rules = own.rules.map((x) => x.trace);
    const back = async (ref: Kept | undefined, agentId: string) => this.backFromMemory(ref, agentId, fresh);
    const [card, draft, ...found] = await Promise.all([back(dc.trace, dc.card.askedBy[0] ?? DESK), back(dc.draftTrace, DESK), ...own.rules.map((x) => back(x.ref, DESK))]);
    const pairs = [[own.card, card], ...(own.draft ? [[own.draft, draft]] : []), ...rules.map((r, i) => [r, found[i]])] as Array<[TraceBody, TraceBody | undefined]>;
    const differs = [...new Set(pairs.flatMap(([a, b]) => (b ? differences(a, b) : [])))];
    // A trace an older version wrote has fewer details; those come from the desk's own record, and the panel says so.
    const lacks = card && Object.keys(own.card.metadata).some((k) => own.card.metadata[k] !== undefined && !(k in card.metadata));
    const from = !card ? 'record' as const : !lacks && pairs.every(([, b]) => b) ? 'trace' as const : 'partly' as const;
    const traces: Walk = { card: card ? { ...card, metadata: { ...own.card.metadata, ...card.metadata } } : own.card, rules: rules.map((r, i) => found[i] ?? r), ...(own.draft ? { draft: draft ?? own.draft } : {}) };
    const later = [
      ...(dc.promoted ? [`Another agent has used it since, so it is team knowledge from ${when(dc.promoted.at)}.`] : []),
      ...(dc.askNextTime ? [`${to} took it back on ${when(dc.askNextTime.at)}, so agents ask again.`] : []),
      this.readFrom(dc, from, differs),
    ];
    return { steps: dc.state === 'followed' ? followedSteps(traces, later) : decidedSteps(traces, to, later), from, differs, trace: card };
  }
  private readFrom(dc: DeskCard, from: 'trace' | 'partly' | 'record', differs: string[]) {
    const where = this.store.label;
    if (from === 'record') return dc.trace ? `${where} did not answer just now, so these steps come from the desk's own record.` : `The decision trace is not in ${where} yet, so these steps come from the desk's own record.`;
    if (differs.length) return `These steps were read back from the decision trace in ${where}. It is not the same as the desk's own record: ${differs.join(', ')}.`;
    return `These steps were read back from the decision trace in ${where}, and it matches the desk's own record${from === 'partly' ? ', which fills in what the trace leaves out' : ''}.`;
  }
  private ownTraces(dc: DeskCard) {
    const rules = dc.rulesFound.map((r) => this.rules.find((x) => x.id === r.id) ?? r).map((r: RuleEntry) => ({ trace: this.ruleTrace(r) as TraceBody, ref: r.trace }));
    return { card: (dc.state === 'followed' ? this.followedTrace(dc) : this.decidedTrace(dc)) as TraceBody, rules, ...(dc.attempts.length > 1 ? { draft: this.draftTrace(dc) as TraceBody } : {}) };
  }
  private async backFromMemory(ref: Kept | undefined, agentId: string, fresh: boolean): Promise<TraceBody | undefined> {
    if (!ref || !this.store.readTrace) return undefined;
    const known = fresh ? undefined : this.readBack.get(ref.messageId);
    if (known) return known;
    try {
      const t = await this.store.readTrace(ref, agentId);
      if (t) this.readBack.set(ref.messageId, t);
      return t;
    } catch { return undefined; }
  }

  // A card with no decision yet: what shaped it so far.
  private openSteps(dc: DeskCard): WhyPanel[] {
    const c = dc.card, to = nameOf(c.recipient), a = dc.answer?.outcome, first = dc.attempts[0]!;
    const rules = dc.memory === 'unknown' ? ['Memory did not answer, so the card was asked without rules.']
      : dc.rulesFound.length === 0 ? [`No approved question rule for ${to} yet.`]
      : dc.rulesFound.flatMap((r) => {
          const f = this.failures.find((x) => x.id === r.fromFailureId), src = f && this.cards.find((x) => x.card.id === f.cardId), use = ruleUse(r, first.problems);
          return [
            `"${r.text}"`,
            `Approved by ${nameOf(r.approvedBy ?? '')} on ${when(r.approvedAt)}, for ${r.scope === 'personal' ? `questions to ${nameOf(r.person)} only` : 'the whole team'}.`,
            src ? `Learned from ${and(src.card.askedBy.map(nameOf))}'s question, answered "${f.text ?? f.signal}".` : `Learned from failure ${r.fromFailureId}.`,
            ...(use ? [RULE_USE[use]] : []),
          ];
        });
    const built = first.problems.length === 0 ? ['The first draft passed the card check.'] : [
      `First draft held back: ${problemsText(first.problems, to)}.`,
      dc.state === 'held' ? 'The rewritten draft still broke the rules, so the card was held, not shown.'
        : dc.attempts.at(-1)!.by === 'desk' ? 'The agent had no other way to say it, so the desk said it again in plain words; that draft passed the check.'
        : 'The agent rewrote it; the second draft passed the check.',
    ];
    if (dc.merged.length > 0) built.unshift(mergedLine(dc.merged.map((m) => m.agentId), to), ...otherWords(mergedWords(dc), c.situation));
    if (dc.foundDecision) rules.push(`Related team decision shown on the card: "${dc.foundDecision.text}"`, ...(dc.foundDecision.newFact ? [`New since then: "${dc.foundDecision.newFact}"`] : dc.foundDecision.why ? [dc.foundDecision.why] : []));
    return [
      { step: 1, title: 'Question', lines: [`${and(c.askedBy.map(nameOf))} asked ${to}: ${c.situation}`] },
      { step: 2, title: 'Question rules found', lines: rules },
      { step: 3, title: 'How the card was built', lines: built },
      { step: 4, title: 'Answer', lines: a?.outcome === 'failed' ? [`${to} could not decide: ${a.signal}${a.text ? ` ("${a.text}")` : ''}.`] : ['Not answered yet.'] },
      { step: 5, title: 'Result', lines: [dc.state === 'failed' ? 'Saved as a question that did not work. It becomes a rule when you approve it.' : dc.state === 'held' ? `Held back from ${to} until the agent fixes the card.` : `Waiting for ${to}.`] },
    ];
  }

  // TRACE-03: the same steps, the trace they came from and the ledger rows, as one file. The traces are read from memory
  // again for it, and the file is saved there too and read back by its sha256. It goes to the team, or, when it quotes a
  // rule that is one person's own, to that person.
  async report(cardId: string) {
    const dc = this.card(cardId), to = nameOf(dc.card.recipient), where = this.store.label;
    if (dc.state === 'decided' || dc.state === 'followed') await this.keepTraces(dc);
    if (dc.state !== 'held' && dc.attempts.length > 1 && !dc.draftTrace) await this.traceDraft(dc);
    const w = await this.walk(cardId, true);
    const f = dc.failureId ? this.failures.find((x) => x.id === dc.failureId) : undefined;
    const subjects = [cardId, ...(f ? [f.id, f.ruleId ?? ''] : []), ...dc.rulesFound.flatMap((r) => [r.id, r.fromFailureId])].filter(Boolean);
    const rows = this.db.ledger({ subjects });
    const chain = this.db.verifyLedger();
    const at = this.iso(), space: Space = this.hasOwnRule(dc) || f ? personSpace(dc.card.recipient) : 'team';
    const lines = [`# Audit report: ${cardId}`, '', `Made ${utc(at)} UTC from ${w.from === 'record' ? "the desk's own record" : `the decision trace in ${where}, read back for this report`}. Run ${this.db.run}.`, ...(space === 'team' ? [] : [`It quotes what is ${to}'s own, so it is saved in ${to}'s memory and not in the team's.`]), ''];
    for (const p of w.steps) lines.push(`## ${p.step}. ${p.title}`, '', ...p.lines.map((l) => `- ${l}`), '');
    if (w.trace && dc.trace) {
      const quote = (s: string) => s.split('\n').map((l) => `> ${l}`).join('\n>\n');
      lines.push(`## The decision trace, as ${where} holds it`, '', '**Input**', '', quote(w.trace.input), '', '**Output**', '', quote(w.trace.output), '', '**Reasoning**', '', quote(w.trace.reasoning), '', '**Steps**', '', ...w.trace.plan.map((x, i) => `${i + 1}. ${x}`), '',
        `Turn \`${dc.trace.messageId}\` of conversation \`${dc.trace.conversationId}\`${w.trace.savedAt ? `, saved ${utc(w.trace.savedAt)} UTC` : ''}.`, '');
    }
    lines.push('## Ledger', '', '| # | Time (UTC) | Who | What |', '|---|---|---|---|');
    for (const r of rows) lines.push(`| ${r.seq} | ${utc(r.at)} | ${nameOf(r.actor)} | ${r.kind.replace(/_/g, ' ')} |`);
    lines.push('', chain.ok ? `Ledger chain intact: ${chain.rows} rows, each linked to the one before by sha256.` : `Ledger chain broken at row ${chain.seq}: ${chain.reason}.`);
    const text = lines.join('\n') + '\n';
    const rep = this.db.putReport(cardId, text, at);
    let file: { where: string; hash?: string; verified: boolean; error?: string } = { where: 'sqlite', verified: sha256(this.db.report(rep.sha256)?.text ?? '') === rep.sha256 };
    if (this.store.putArtifact && this.store.getArtifact) {
      try {
        const put = await this.store.putArtifact(space, DESK, `audit-${cardId}.md`, text);
        const back = await this.store.getArtifact(space, DESK, put.hash);
        file = { where: `${space === 'team' ? "the team's" : `${to}'s own`} memory in ${where}`, hash: put.hash, verified: sha256(back) === rep.sha256 };
      } catch (e) { file.error = (e as Error).message.slice(0, 120); }
    }
    this.ctx.log(DESK, 'audit_report', cardId, { sha256: rep.sha256, where: file.where, verified: file.verified, madeFrom: w.from, ...(w.differs.length ? { differs: w.differs } : {}) });
    return { sha256: rep.sha256, text, file };
  }

  // TRACE-04: run the recorded card through the checker again (agent rewrites are replayed from the record).
  replay(cardId: string) {
    const dc = this.card(cardId);
    if (dc.state === 'followed' && dc.followed) {
      const row = this.db.ledger({ subjects: [cardId] }).find((r) => r.kind === 'decision_followed');
      const replayed = (row?.body as { memoryId?: string } | null)?.memoryId ?? 'none';
      const checks = [{ what: 'team decision followed', recorded: dc.followed.memoryId, replayed, same: replayed === dc.followed.memoryId }];
      return { cardId, same: checks.every((c) => c.same), checks };
    }
    const constraints = constraintsFor(dc.rulesFound, dc.card.recipient);
    const checks = dc.attempts.map((a, i) => ({ what: `draft ${i + 1} card check`, recorded: codes(a.problems), replayed: codes(checkCard(a.card, constraints)) }));
    const lastOk = checkCard(dc.attempts[dc.attempts.length - 1]!.card, constraints).length === 0;
    checks.push({ what: 'shown or held', recorded: dc.state === 'held' ? 'held' : 'shown', replayed: lastOk ? 'shown' : 'held' });
    if (dc.answer) checks.push({ what: 'answer reading', recorded: JSON.stringify(dc.answer.outcome), replayed: JSON.stringify(classifyAnswer(dc.answer.raw, dc.card.options.map((o) => o.id))) });
    const out = checks.map((c) => ({ ...c, same: c.recorded === c.replayed }));
    return { cardId, same: out.every((c) => c.same), checks: out };
  }

  // MEAS-01 from what really happened on this desk (not the simulation).
  numbers() {
    const people = [...new Set(this.cards.map((c) => c.card.recipient))];
    return {
      people: people.map((p) => {
        const mine = this.cards.filter((c) => c.card.recipient === p);
        const decided = mine.filter((c) => c.state === 'decided');
        const answered = mine.filter((c) => c.state === 'decided' || c.state === 'failed');
        return {
          person: p, name: nameOf(p), asked: mine.filter((c) => c.state !== 'followed').length + mine.reduce((n, c) => n + c.merged.length, 0), cards: mine.length,
          followed: mine.filter((c) => c.state === 'followed').length,
          waiting: mine.filter((c) => c.state === 'shown').length, held: mine.filter((c) => c.state === 'held').length,
          answered: answered.length, decidedFirstTime: decided.length, reAsks: answered.length - decided.length,
          oneShotRate: answered.length ? decided.length / answered.length : null,
          rewrittenByRules: mine.filter((c) => c.attempts.length > 1 && c.rulesFound.length > 0 && c.state !== 'held').length,
          merged: mine.reduce((n, c) => n + c.merged.length, 0),
          medianOpenMs: median(mine.filter((c) => c.openedAt).map((c) => Date.parse(c.openedAt!) - Date.parse(c.askedAt))),
          medianChooseMs: median(decided.filter((c) => c.openedAt && c.answeredAt).map((c) => Date.parse(c.answeredAt!) - Date.parse(c.openedAt!))),
        };
      }),
      rulesApproved: this.rules.filter((r) => r.status === 'approved').length,
      // What answers taught the team's memory: searches that found nothing to go on before, and find the answer now.
      learning: {
        gaps: this.cards.filter((c) => c.learned?.before === 'low').length,
        closed: this.cards.filter((c) => c.learned?.before === 'low' && c.learned.after !== 'low').length,
        promoted: this.cards.filter((c) => c.promoted).length,
      },
      actions: Object.fromEntries(['waiting', 'blocked', 'approved', 'rejected', 'executed'].map((s) => [s, this.approvals.items.filter((a) => a.state === s).length])),
      gateRefusals: this.approvals.items.reduce((n, a) => n + a.refusals.length, 0),
      requests: Object.fromEntries(['new', 'accepted', 'done', 'declined'].map((s) => [s, this.requests.items.filter((r) => r.state === s).length])),
      takeovers: this.requests.items.reduce((n, r) => n + r.handovers.length, 0),
      ledger: this.db.verifyLedger(),
    };
  }

  view() {
    return {
      store: this.storeLabel, run: this.db.run, cards: this.cards, failures: this.failures, rules: this.rules,
      actions: this.approvals.items, approvals: this.approvals.records, requests: this.requests.items.map((r) => ({ ...r, stalled: this.requests.stalled(r) })),
      ledgerRows: this.db.count(),
    };
  }
}
