// The guided demo: a visitor plays Mina for one morning. Agents speak one at a time, and the next one waits until the
// visitor has dealt with the last, so everybody sees the desk learn at their own pace.
// The agents' lines are written in advance. The rest is the real desk: every check, search, rule and decision happens.
import { hasWord } from '../lib/card.ts';
import { AGENTS, OUTSIDE, owedAgent, priceAgent, type SimulatedAgent } from '../desk/agents.ts';
import type { DeskCard } from '../desk/desk.ts';
import { and, or } from '../desk/words.ts';
import type { Room } from '../room.ts';
import { demoAgent } from './plain.ts';

export type Guide = {
  id: string;                                  // changes whenever there is something new to say
  n: number; of: number;                       // how far into the morning
  say: string;
  reply?: { cardId: string; text: string };    // an answer the visitor can send with one tap
  next?: true;                                 // nothing to do here but read
  over?: true;                                 // the morning is over
  week?: true;                                 // a whole week is already on the desk
  open?: { page: 'inbox' | 'decided'; id: string }; // what this is about
  then?: { page: 'inbox'; id: string; label: string }; // what to do about it, when that is somewhere else
};

type Stage = 'hard' | 'others' | 'known' | 'two' | 'private' | 'end';
const STAGES: Stage[] = ['hard', 'others', 'known', 'two', 'private', 'end'];
const N: Record<Stage, number> = { hard: 1, others: 4, known: 5, two: 6, private: 7, end: 7 };
const DONE: Record<Stage, number> = { ...N, hard: 3 }; // the first question takes three steps

// Said between two steps, while the next agent is still at work.
const COMING: Record<Stage, string> = {
  hard: 'Saved to team memory. The Store agent has a question next.',
  others: 'Saved. The Books agent is about to ask you something, too.',
  known: 'Next, two agents run into the same problem.',
  two: 'Settled for both agents. Next, two of them want to post something outside the team.',
  private: 'That was the last one.',
  end: '',
};

// Words Mina has never heard. The visitor may well know them, so the guide says that Mina does not.
const HARD: Record<string, string> = { canary: 'a canary', p95: 'p95', 'blast radius': 'a blast radius' };
const hardIn = (dc: DeskCard) => Object.keys(HARD).filter((w) => [dc.card.situation, dc.card.recommendation.reason, dc.card.blockedIfLate, ...dc.card.options.flatMap((o) => [o.label, o.consequence])].some((s) => hasWord(s, w)));

export class Story {
  private readonly room: Room;
  private readonly pauseMs: number;
  private readonly now: () => number;
  private readonly asked = new Map<string, SimulatedAgent>(); // which agent stands behind a card
  private stage: Stage = 'hard';
  private read = false;     // the visitor pressed Next
  private week = false;     // the desk came with a week already on it
  private running = false;
  private playing = false;  // the next agent is at work, nothing of it to show yet
  private rows = -1;
  private since = 0;
  constructor(room: Room, pauseMs = 1300, now: () => number = () => Date.now()) { this.room = room; this.pauseMs = pauseMs; this.now = now; }

  private async ask(agent: SimulatedAgent, followUpOf?: string) {
    const dc = await this.room.serial(() => this.room.desk.ask(demoAgent(followUpOf ? { ...agent, draft: (now) => ({ ...agent.draft(now), followUpOf }) } : agent)));
    this.asked.set(dc.card.id, agent);
    return dc;
  }
  private async play(stage: Stage) {
    const { room } = this, A = room.desk.approvals;
    if (stage === 'hard') await this.ask(AGENTS['agent-build']!);
    if (stage === 'others') await this.ask(AGENTS['agent-ops']!);
    if (stage === 'known') await this.ask(priceAgent);
    if (stage === 'two') { await this.ask(AGENTS['agent-support']!); await this.ask(owedAgent); }
    if (stage === 'private') await room.serial(async () => {
      await A.rememberPrivate('mina', 'Mina is out Friday afternoon for a dentist appointment.', ['dentist']);
      await A.propose('agent-build', 'publish', 'status page', 'The new checkout page starts rolling out tonight at 21:00.');
      await A.propose('agent-support', 'send', 'newsletter', 'The sale starts Friday. Replies may be slow because Mina is at the dentist on Friday afternoon.');
    });
  }

  // Cards of this story, without the ones a visitor's own agent asks in between.
  private get cards() { return this.room.desk.cards.filter((c) => !c.card.askedBy.some((a) => a.startsWith(OUTSIDE))); }
  private get open() { return this.cards.findLast((c) => c.state === 'shown'); }
  // A question that failed and has not come back yet.
  private get failed() { return this.cards.find((c) => c.state === 'failed' && !this.cards.some((x) => x.followUpOf === c.card.id)); }
  private ruleFrom(dc: DeskCard) { const f = this.room.desk.failures.find((x) => x.id === dc.failureId); return this.room.desk.rules.find((r) => r.id === f?.ruleId); }
  private get actions() { return this.room.desk.approvals.items.filter((a) => !a.agentId.startsWith(OUTSIDE)); }
  private get skipped() { return this.cards.findLast((c) => c.state === 'followed'); }

  // What happens next, or nothing while the visitor still has something to do.
  private coming(): (() => Promise<unknown>) | undefined {
    if (this.stage === 'end' || this.open) return undefined;
    const back = this.failed;
    if (back) return this.ruleFrom(back)?.status === 'approved' ? () => this.ask(this.asked.get(back.card.id) ?? AGENTS[back.card.askedBy[0]!]!, back.card.id) : undefined;
    if (this.stage === 'known' && this.skipped && !this.read) return undefined;
    if (this.stage === 'private' && this.actions.some((a) => a.state === 'waiting')) return undefined;
    const next = STAGES[STAGES.indexOf(this.stage) + 1]!;
    return async () => { this.stage = next; this.playing = true; try { await this.play(next); } finally { this.playing = false; } };
  }

  // The first question is there before the page opens.
  async begin() { this.running = true; try { await this.play('hard'); } finally { this.running = false; } }

  // The page asks for news every second; the story moves on then, a moment after the last thing that happened.
  tick() {
    const rows = this.room.db.count();
    if (rows !== this.rows) { this.rows = rows; this.since = this.now(); }
    if (this.running || this.now() - this.since < this.pauseMs) return;
    const play = this.coming();
    if (!play) return;
    this.running = true;
    play().catch(() => undefined).finally(() => { this.running = false; });
  }
  next() { this.read = true; this.since = 0; }
  finish() { this.stage = 'end'; this.week = true; }

  guide(): Guide {
    const at = (id: string, say: string, more: Partial<Guide> = {}): Guide => ({ id, n: N[this.stage], of: 7, say, ...more });
    const on = (dc: DeskCard): Partial<Guide> => ({ open: { page: 'inbox', id: dc.card.id } });
    const done = (stage: Stage) => at(`${stage}-done`, COMING[stage], { n: DONE[stage] });
    if (this.playing) return done(STAGES[STAGES.indexOf(this.stage) - 1]!);
    const back = this.failed, open = this.open;
    if (this.stage === 'end' && this.week) return at('week', 'A week of the shop\'s questions, run through this desk just now. Open any of them to see why it looked the way it did.', { over: true, week: true });
    if (this.stage === 'end') return at('end', 'Answer once, and every agent knows. See what Meko learned from your answers, then connect your own agent or look at a full week.', { over: true });
    if (back) {
      const r = this.ruleFrom(back), n = this.stage === 'hard' ? 2 : N[this.stage];
      if (r?.status === 'approved') return at(`back-${back.card.id}`, 'Approved. The agent is writing the question again.', { n });
      return r ? at(`rule-${back.card.id}`, 'Your reply became a rule for every agent. Approve it, or change the words first.', { n, ...on(back) })
        : at(`cause-${back.card.id}`, 'Pick what made it hard. Your pick becomes a rule for every agent.', { n, ...on(back) });
    }
    if (open?.followUpOf) return at(`again-${open.card.id}`, 'The same question, now in words Mina knows. Pick one.', { n: this.stage === 'hard' ? 3 : N[this.stage], ...on(open) });
    const words = open ? hardIn(open) : [];
    const reply = open && words.length ? { reply: { cardId: open.card.id, text: words.map((w) => `What is ${HARD[w]}?`).join(' ') } } : {};
    if (this.stage === 'hard') return open ? at('hard', `Ask Once is one inbox for every question your AI agents ask. Here you are Mina, who owns a small online shop. You have never heard of ${or(Object.values(HARD))}, so tell them.`, { ...reply, ...on(open) }) : done('hard');
    if (this.stage === 'others' && open) {
      if (words.length) return at('others-hard', `The Store agent writes ${and(words)} too, and Mina does not know it. Tell the agent, and see what comes back.`, { ...reply, ...on(open) });
      const word = open.attempts.length > 1 ? open.attempts[0]!.problems.find((p) => p.code === 'unfamiliar-word')?.detail : undefined;
      return at('others', word ? `The Store agent never asked you anything before, but your rule reached it too. Its first draft said "${word}", so Ask Once sent it back to be rewritten. Pick one.` : 'The Store agent asks about search. Pick one.', on(open));
    }
    if (this.stage === 'known') {
      if (open) return at('known-open', 'The Books agent asks about prices in search. Pick one.', on(open));
      if (this.skipped && !this.read) return at('known', 'The Books agent was about to ask how late new prices can show in search. Meko found that you had decided it a minute ago, so the agent went ahead without asking you.', { next: true, open: { page: 'inbox', id: this.skipped.card.id } });
    }
    if (this.stage === 'two' && open) return at('two', open.merged.length ? 'Two agents need the same answer and asked for it in different words. You see one question, and your answer goes to both.' : 'The Support agent asks about refunds. Pick one.', on(open));
    if (this.stage === 'private' && this.actions.some((a) => a.state === 'waiting')) {
      const stopped = this.actions.find((a) => a.state === 'blocked'), post = this.actions.find((a) => a.state === 'waiting')!;
      return at('private', 'Messages and posts wait for your OK. The newsletter was about to tell customers about a private note of Mina\'s, a dentist visit on Friday, so it was stopped. The status page post is waiting for you.', { ...(stopped ? { open: { page: 'inbox', id: stopped.id } } : {}), then: { page: 'inbox', id: post.id, label: 'Open the post' } });
    }
    return done(this.stage);
  }
}
