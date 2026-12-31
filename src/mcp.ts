// Real agents reach the desk over MCP (Streamable HTTP): one address, three tools.
//   ask_person       put a decision to the person. Team memory may answer it, or the draft comes back to be said again.
//   wait_for_answer  wait until the person has answered.
//   send_out         have a text checked and approved before it leaves the team.
// Every reply is plain JSON, so any MCP client can use it. The protocol part is handleMcp; the tools are below it.
import { DeskError } from './desk/errors.ts';
import { nameOf, outsideId, type Draft, type SimulatedAgent } from './desk/agents.ts';
import { problemText, type DeskCard } from './desk/desk.ts';
import { ACTION_KINDS, type ActionKind } from './desk/outside.ts';
import { MekoError } from './meko/parse.ts';
import type { Card, CardProblem } from './lib/card.ts';
import type { Room } from './room.ts';

export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const PERSON = 'mina';
export type McpReply = { status: number; body?: unknown; session?: string };
export type McpOptions = { waitMs?: number; pollMs?: number; signal?: AbortSignal }; // signal: the client hung up

// ---- Tools

const TOOLS = () => {
  const who = nameOf(PERSON);
  const text = (description: string) => ({ type: 'string', description });
  return [
    {
      name: 'ask_person', title: `Ask ${who}`,
      description: `Put one decision to ${who}, the person you work for. Use it instead of asking in chat whenever you need a choice only ${who} can make. If the team already decided it, you get the decision back at once and ${who} is not asked. If the draft breaks one of ${who}'s rules it comes back with the reason: say it again and call this tool with the question_id you were given. When the status is "waiting", call wait_for_answer.`,
      inputSchema: {
        type: 'object', required: ['situation', 'options', 'recommended', 'reason', 'if_no_answer'],
        properties: {
          situation: text('One line in plain words: what is going on and what has to be decided. 140 characters at most.'),
          options: { type: 'array', minItems: 2, maxItems: 6, description: 'Two or three choices.', items: { type: 'object', required: ['label', 'consequence'], properties: { label: text('The choice, in a few words.'), consequence: text(`What changes if ${who} picks it.`) } } },
          recommended: text('The label of the option you recommend.'),
          reason: text('Why you recommend it, in one sentence.'),
          if_no_answer: text('What happens if nobody answers in time.'),
          answer_within_hours: { type: 'number', minimum: 0.1, maximum: 336, description: 'How long the question can wait. 24 if left out.' },
          question_id: text('Only when a draft came back: the id you were given.'),
          follow_up_of: text(`Only when ${who} could not answer an earlier question of yours: that question's id.`),
        },
      },
    },
    {
      name: 'wait_for_answer', title: 'Wait for the answer',
      description: `Wait for ${who} to answer a question or approve a text. Returns as soon as there is an answer, or after about 50 seconds with the status "waiting"; then call it again, or go on with work that does not depend on it.`,
      inputSchema: { type: 'object', required: ['id'], properties: { id: text('The question_id or approval_id you were given.') } },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'send_out', title: 'Send something out',
      description: `Call this before anything leaves the team: a message, a post, a payment, a release or a shared link. The text is checked against what ${who} keeps private, then waits for approval. Do not send it yourself until wait_for_answer says "approved", and send exactly the approved text.`,
      inputSchema: {
        type: 'object', required: ['kind', 'to', 'content'],
        properties: { kind: { type: 'string', enum: [...ACTION_KINDS] }, to: text('Where it goes, for example "status page" or "newsletter".'), content: text('The exact text.') },
      },
    },
  ];
};

const INSTRUCTIONS = () => { const who = nameOf(PERSON); return `Ask Once is the desk where ${who} answers every agent's questions. When you need a decision from ${who}, call ask_person instead of asking in chat, then wait_for_answer. A decision the team already made comes back at once. Before anything leaves the team, call send_out and wait for approval.`; };

type Args = Record<string, unknown>;
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const need = (a: Args, k: string, max: number): string => {
  if (a[k] !== undefined && a[k] !== null && typeof a[k] !== 'string') throw new DeskError('bad_input', `${k} has to be text`);
  const v = clean((a[k] as string | null | undefined) ?? '');
  if (v === '') throw new DeskError('bad_input', `${k} is missing`);
  if (v.length > max) throw new DeskError('bad_input', `${k} is longer than ${max} characters`);
  return v;
};
const maybe = (a: Args, k: string): string | undefined => (typeof a[k] === 'string' && a[k] !== '' ? clean(a[k] as string).slice(0, 60) : undefined);

function draftOf(a: Args, agentId: string, now: Date): Draft {
  if (!Array.isArray(a.options) || a.options.length < 2 || a.options.length > 6) throw new DeskError('bad_input', 'options needs two to six choices');
  const options = a.options.map((o, i) => { const x = (o && typeof o === 'object' ? o : {}) as Args; return { id: `option-${i + 1}`, label: need(x, 'label', 160), consequence: need(x, 'consequence', 400) }; });
  const want = need(a, 'recommended', 160).toLowerCase();
  const rec = options.find((o) => o.label.toLowerCase() === want) ?? options.find((o) => o.id === want || o.label.toLowerCase().startsWith(want) || want.startsWith(o.label.toLowerCase()));
  if (!rec) throw new DeskError('bad_input', 'recommended has to be the label of one of the options');
  const hours = typeof a.answer_within_hours === 'number' && a.answer_within_hours > 0 ? Math.min(a.answer_within_hours, 336) : 24;
  return {
    recipient: PERSON, askedBy: [agentId], situation: need(a, 'situation', 600), options,
    recommendation: { optionId: rec.id, reason: need(a, 'reason', 400) },
    deadline: new Date(now.getTime() + hours * 3600_000).toISOString(), blockedIfLate: need(a, 'if_no_answer', 400),
  };
}

// The desk checks a draft and asks the agent to fix it. A scripted agent does that on the spot; this one has to be called
// back, so its first draft is kept until the second one arrives.
class SentBack extends Error {
  readonly cardId: string; readonly problems: CardProblem[]; readonly ruleIds: string[];
  constructor(card: Card, problems: CardProblem[]) { super('the draft goes back to its agent'); this.cardId = card.id; this.problems = problems; this.ruleIds = card.appliedRuleIds ?? []; }
}
const returned = new WeakMap<Room, Map<string, { agentId: string; draft: Draft }>>();
const returnedIn = (room: Room) => returned.get(room) ?? returned.set(room, new Map()).get(room)!;

type ToolResult = { text: string; data: Record<string, unknown> };
const labelOf = (dc: DeskCard, id: string | undefined) => dc.card.options.find((o) => o.id === id);

async function askPerson(room: Room, agentId: string, a: Args): Promise<ToolResult> {
  const who = nameOf(PERSON), desk = room.desk, waiting = returnedIn(room);
  room.room('cards');
  const draft = draftOf(a, agentId, new Date());
  const id = maybe(a, 'question_id'), follow = maybe(a, 'follow_up_of');
  const first = id ? waiting.get(id) : undefined;
  if (id && first?.agentId !== agentId) throw new DeskError('not_found', `no draft of yours is waiting under ${id}`);
  if (follow && !desk.cards.some((c) => c.card.id === follow && c.state === 'failed' && c.card.askedBy.includes(agentId))) throw new DeskError('not_found', `${follow} is not a question of yours that ${who} could not answer`);
  const agent: SimulatedAgent = {
    id: agentId, name: nameOf(agentId), role: 'Connected over MCP',
    draft: () => ({ ...(first?.draft ?? draft), ...(first ? { cardId: id } : {}), ...(follow ? { followUpOf: follow } : {}) }),
    revise: (card, problems) => {
      if (!first) throw new SentBack(card, problems);
      const { decisionKey: _k, followUpOf: _f, cardId: _c, ...second } = draft;
      return { ...card, ...second };
    },
  };
  let dc: DeskCard;
  try { dc = await room.serial(() => desk.ask(agent)); } catch (e) {
    if (!(e instanceof SentBack)) throw e;
    waiting.set(e.cardId, { agentId, draft: { ...draft, ...(follow ? { followUpOf: follow } : {}) } });
    if (waiting.size > 200) waiting.delete(waiting.keys().next().value!);
    const rules = desk.rules.filter((r) => e.ruleIds.includes(r.id)).map((r) => r.text);
    const problems = e.problems.map((p) => problemText(p, who));
    return {
      text: [`${who} did not see this draft yet. It has ${problems.join('; ')}.`, ...(rules.length ? [`${who}'s rules: ${rules.join(' ')}`] : []), `Say it again in plain words and call ask_person with question_id "${e.cardId}".`].join('\n'),
      data: { status: 'say_it_again', question_id: e.cardId, problems, rules },
    };
  }
  if (id) waiting.delete(id);
  if (dc.state === 'followed') {
    return decidedBefore(dc, who);
  }
  if (dc.state === 'held') {
    const problems = dc.attempts.at(-1)!.problems.map((p) => problemText(p, who));
    return { text: `${who} did not see this question: it still has ${problems.join('; ')}. Write a new draft without that and call ask_person again.`, data: { status: 'held_back', question_id: dc.card.id, problems } };
  }
  if (joined(dc, agentId)) return {
    text: `Another agent already asked ${who} this, so one answer goes to both of you. ${who} sees: "${dc.card.situation}" Call wait_for_answer with id "${dc.card.id}".`,
    data: { status: 'waiting', question_id: dc.card.id, joined: true, shown_to_person: { situation: dc.card.situation, options: dc.card.options.map((x) => x.label) } },
  };
  return { text: `${who} has the question. Call wait_for_answer with id "${dc.card.id}".`, data: { status: 'waiting', question_id: dc.card.id, shown_to_person: { situation: dc.card.situation, options: dc.card.options.map((x) => x.label) } } };
}

// The agent's question went onto a card another agent had asked, so the options on it are not its own.
const joined = (dc: DeskCard, agentId: string) => dc.merged.some((m) => m.agentId === agentId);

// A decision the team already made, in the person's own words. The agent reads it against its options itself, so no choice
// is ever put in the person's mouth; and it learns how to ask after all.
function decidedBefore(dc: DeskCard, who: string): ToolResult {
  const f = dc.followed!, on = f.at ? ` on ${new Date(f.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : '';
  return {
    text: `Already decided${on}, so ${who} was not asked again. ${who} chose: ${f.choice.replace(/\.?$/, '.')}${f.means ? ` ${f.means}` : ''}\nGo with that, even when it is not one of your options. If something has changed since then, ask again and say what changed.`,
    data: { status: 'already_decided', question_id: dc.card.id, choice: f.choice, ...(f.means ? { means: f.means } : {}), decision: f.text },
  };
}

// The answer as the agent needs it, or undefined while there is none.
function answerTo(room: Room, agentId: string, id: string): ToolResult | undefined {
  const who = nameOf(PERSON);
  const dc = room.desk.cards.find((c) => c.card.id === id && c.card.askedBy.includes(agentId));
  if (dc) {
    if (dc.state === 'shown') return undefined;
    if (dc.state === 'held') return { text: `${who} never saw this question. Write a new draft.`, data: { status: 'held_back', question_id: id } };
    if (dc.state === 'followed') return decidedBefore(dc, who);
    const out = dc.answer!.outcome;
    if (out.outcome === 'decided') { const pick = labelOf(dc, out.optionId); return { text: `${who} chose: ${pick?.label}. ${pick?.consequence}${joined(dc, agentId) ? '\nGo with that, even when it is not one of your options.' : ''}`, data: { status: 'answered', question_id: id, choice: pick?.label } }; }
    if (out.outcome === 'own_answer') return { text: `${who} answered in their own words: ${out.text}`, data: { status: 'answered', question_id: id, answer: out.text } };
    const said = out.text ?? (out.signal === 'dont_know' ? "Don't know" : 'Ask again');
    return { text: `${who} could not decide from this question, and said: ${said}\nWrite it again so that this is clear, and call ask_person with follow_up_of "${id}".`, data: { status: 'not_clear', question_id: id, said } };
  }
  let a;
  try { a = room.desk.approvals.get(id); } catch { throw new DeskError('not_found', `nothing of yours is waiting under ${id}`); }
  if (a.agentId !== agentId) throw new DeskError('not_found', `nothing of yours is waiting under ${id}`);
  if (a.state === 'waiting') return undefined;
  if (a.state === 'approved' || a.state === 'executed') return { text: `${who} approved this exact text, for one send. Send it yourself, with your own tools. This desk does not send anything.`, data: { status: 'approved', approval_id: id, sha256: a.hash } };
  if (a.state === 'rejected') return { text: `${who} said no. Do not send it.`, data: { status: 'rejected', approval_id: id } };
  return stopped(a.id, a.blockedReason);
}
// The agent learns that a text repeats something private, never what it was.
const stopped = (id: string, why?: string): ToolResult => ({
  text: why === 'private_fact' ? `Stopped. The text repeats something ${nameOf(PERSON)} keeps private. Take personal details out and call send_out again.` : 'Stopped. Team memory could not be read, so the text could not be checked. Try again in a moment.',
  data: { status: 'stopped', approval_id: id, reason: why === 'private_fact' ? 'private' : 'memory_down' },
});

async function waitFor(room: Room, agentId: string, a: Args, o: McpOptions): Promise<ToolResult> {
  const id = need(a, 'id', 60), end = Date.now() + (o.waitMs ?? 50_000);
  for (;;) {
    if (room.closed) return { text: 'The desk was started over, so this question is gone. Ask again if you still need an answer.', data: { status: 'gone', id } };
    const r = answerTo(room, agentId, id);
    if (r) return r;
    if (Date.now() >= end || o.signal?.aborted) return { text: `No answer yet. Call wait_for_answer with id "${id}" again, or go on with work that does not depend on it.`, data: { status: 'waiting', id } };
    await new Promise((s) => setTimeout(s, o.pollMs ?? 300));
  }
}

const AGAIN_MS = 10 * 60_000;
const stillWaiting = (id: string): ToolResult => ({ text: `Checked, and waiting for ${nameOf(PERSON)}. Call wait_for_answer with id "${id}" before you send it.`, data: { status: 'waiting', approval_id: id } });

async function sendOut(room: Room, agentId: string, a: Args): Promise<ToolResult> {
  const kind = need(a, 'kind', 20) as ActionKind, to = need(a, 'to', 200), content = need(a, 'content', 2000);
  if (!ACTION_KINDS.includes(kind)) throw new DeskError('bad_input', `kind is one of ${ACTION_KINDS.join(', ')}`);
  // The same agent with the same text again: it is still waiting, or it was answered a moment ago. Nobody is asked twice.
  const known = room.desk.approvals.recent(agentId, kind, to, content, Date.now() - AGAIN_MS);
  if (known?.state === 'approved') return { text: `${nameOf(PERSON)} already approved this exact text, for one send. Send it yourself, with your own tools. If you have sent it, you are done.`, data: { status: 'approved', approval_id: known.id, sha256: known.hash } };
  if (known?.state === 'rejected') return { text: `${nameOf(PERSON)} already said no to this exact text. Do not send it.`, data: { status: 'rejected', approval_id: known.id } };
  if (known?.state === 'waiting') return stillWaiting(known.id);
  room.room('actions');
  const x = await room.serial(() => room.desk.approvals.propose(agentId, kind, to, content));
  if (x.state === 'blocked') return stopped(x.id, x.blockedReason);
  return stillWaiting(x.id);
}

async function callTool(room: Room, agentId: string, name: string, args: Args, o: McpOptions) {
  const run = { ask_person: askPerson, wait_for_answer: waitFor, send_out: sendOut }[name];
  if (!run) return undefined;
  try {
    const r = await run(room, agentId, args, o);
    return { content: [{ type: 'text', text: r.text }], structuredContent: r.data };
  } catch (e) {
    if (!(e instanceof DeskError) && !(e instanceof MekoError)) throw e;
    return { content: [{ type: 'text', text: e instanceof MekoError ? 'Team memory is not answering, so nothing was saved. Try again in a moment.' : e.message }], isError: true };
  }
}

// ---- Protocol: JSON-RPC over one POST. The session id carries only the client's name, so the desk can say who asks.

const fail = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
export async function handleMcp(room: Room, message: unknown, session: string | undefined, o: McpOptions = {}): Promise<McpReply> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return { status: 400, body: fail(null, -32600, 'send one JSON-RPC message per request') };
  const { jsonrpc, id, method, params } = message as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Args };
  if (jsonrpc !== '2.0') return { status: 400, body: fail(id, -32600, 'not a JSON-RPC 2.0 message') };
  if (id === undefined || typeof method !== 'string') return { status: 202 }; // a notification, or a reply we did not ask for
  const ok = (result: unknown, more: Partial<McpReply> = {}): McpReply => ({ status: 200, body: { jsonrpc: '2.0', id, result }, ...more });
  if (method === 'initialize') {
    const p = params ?? {}, info = (p.clientInfo ?? {}) as { name?: unknown };
    const agentId = outsideId(typeof info.name === 'string' ? info.name : 'agent');
    room.connect(agentId);
    return ok({
      protocolVersion: MCP_VERSIONS.includes(String(p.protocolVersion)) ? p.protocolVersion : MCP_VERSIONS[1],
      capabilities: { tools: {} }, serverInfo: { name: 'ask-once', title: 'Ask Once', version: '1.0.0' }, instructions: INSTRUCTIONS(),
    }, { session: `${agentId}.${crypto.randomUUID()}` });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS() });
  if (method === 'tools/call') {
    const agentId = outsideId(/^ext-([a-z0-9-]{1,24})\./.exec(session ?? '')?.[1] ?? 'agent');
    room.connect(agentId);
    const args = params?.arguments;
    const r = await callTool(room, agentId, String(params?.name), (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Args, o);
    return r ? ok(r) : { status: 200, body: fail(id, -32602, `unknown tool ${String(params?.name).slice(0, 60)}`) };
  }
  return { status: 200, body: fail(id, -32601, `unknown method ${method.slice(0, 60)}`) };
}
