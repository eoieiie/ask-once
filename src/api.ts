// The desk's JSON API, without the web server around it: the HTTP server, the demo's story and the seed all call this.
// Reading needs nothing, except private notes: only their owner's page gets those. What only a person may do needs the
// signed-in person; agents are refused there.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { DeskError } from './desk/errors.ts';
import { sha256 } from './desk/db.ts';
import { AGENTS, PEOPLE, nameOf, priceAgent } from './desk/agents.ts';
import { ACTION_KINDS, type ActionKind } from './desk/outside.ts';
import { CAUSES, type Cause } from './lib/feedback.ts';
import type { RawAnswer } from './lib/answer.ts';
import { QUESTIONS } from './measure/scenario.ts';
import { scriptedAgent } from './measure/runner.ts';
import { demoAgent } from './demo/plain.ts';
import type { Room } from './room.ts';

const RUNS = new URL('../docs/runs/', import.meta.url);
export type Body = Record<string, unknown>;

function parseAnswer(b: Body): RawAnswer {
  switch (b.kind) {
    case 'option': if (typeof b.optionId === 'string') return { kind: 'option', optionId: b.optionId }; break;
    case 'dont_know': return { kind: 'dont_know' };
    case 'again': return { kind: 'again' };
    case 'text': if (typeof b.text === 'string') return { kind: 'text', text: b.text.slice(0, 500) }; break;
  }
  throw new DeskError('bad_input', 'answer needs kind option|dont_know|again|text');
}
const str = (b: Body, k: string, max = 2000): string => {
  const v = b[k];
  if (typeof v !== 'string' || v.trim() === '') throw new DeskError('bad_input', `${k} is required`);
  if (v.length > max) throw new DeskError('bad_input', `${k} is longer than ${max}`);
  return v;
};
const agentOf = (b: Body, k = 'agentId'): string => {
  const id = str(b, k, 100);
  if (!AGENTS[id]) throw new DeskError('bad_input', `unknown agent ${id}`);
  return id;
};
const strings = (v: unknown, max = 10): string[] => (Array.isArray(v) ? v.filter((w): w is string => typeof w === 'string').slice(0, max) : []);

// The latest record of one kind in docs/runs, named <kind>_<date>_<time>.json. Model tapes sit next to them and are not records.
function latestRecord(kind: string): { file: string; summary: Record<string, unknown>; setup: Record<string, unknown> } | null {
  if (!existsSync(RUNS)) return null;
  const last = readdirSync(RUNS).filter((f) => new RegExp(`^${kind}_\\d{8}_\\d{4}\\.json$`).test(f)).sort().at(-1);
  if (!last) return null;
  try { const j = JSON.parse(readFileSync(new URL(last, RUNS), 'utf8')); return { file: `docs/runs/${last}`, summary: j.summary, setup: j.setup }; } catch { return null; }
}
// The measurement and the two-minute test, shown on the numbers page.
function latestExplained() {
  const r = latestRecord('meas04');
  return r && { file: r.file, cases: r.summary.cases, explained: r.summary.explainedWithinTwoMinutes, maxReadSeconds: r.summary.maxReadSeconds, reader: 'Gemini' };
}

const MISSING = Symbol('no such address');
export type ApiReply = { status: number; data: unknown };

function read(room: Room, [what, id, verb]: string[], person: string | undefined): unknown {
  const { desk, db } = room;
  if (what === 'state' && !id) return {
    ...desk.view(),
    agents: [...Object.values(AGENTS).map((a) => ({ id: a.id, name: a.name, role: a.role })), ...room.outside.map((a) => ({ id: a.id, name: nameOf(a.id), role: 'Connected over MCP', since: a.at }))],
    people: Object.values(PEOPLE), causes: CAUSES, model: !!room.llm, notes: desk.approvals.notes.filter((n) => n.person === person),
  };
  // What the page asks every second: has anything been recorded since?
  if (what === 'version' && !id) return { run: db.run, rows: db.count() };
  if (what === 'numbers' && !id) return { live: desk.numbers(), measured: latestRecord('measure'), explained: latestExplained() };
  if (what === 'ledger' && !id) return { rows: db.ledger(), chain: db.verifyLedger() };
  if (what === 'cards' && id && verb === 'why') return desk.why(id);
  if (what === 'cards' && id && verb === 'replay') return desk.replay(id);
  if (what === 'reports' && id) {
    const r = db.report(id);
    if (!r) throw new DeskError('not_found', `no report ${id}`);
    return { ...r, intact: sha256(r.text) === r.sha256 };
  }
  if (what === 'requests' && id && !verb) return desk.requests.read(id);
  return MISSING;
}

// person: who is signed in, if anyone. The inputs are checked before the change is queued.
function change(room: Room, [what, id, verb]: string[], b: Body, person: string | undefined): unknown {
  const { desk, llm } = room;
  const me = () => { if (!person || !PEOPLE[person]) throw new DeskError('forbidden', 'only a signed-in person can do this'); return person; };
  if (what === 'reset') return room.serial(() => { room.reset(); return { ok: true, run: room.db.run }; });
  if (what === 'ask') {
    // A scripted agent asks its own question, or one by id: a scenario question, or the one about prices (the demo uses all three).
    const q = typeof b.questionId === 'string' ? QUESTIONS.find((x) => x.id === b.questionId) : undefined;
    const byId = q ? scriptedAgent(q) : b.questionId === 'prices' ? priceAgent : undefined;
    if (typeof b.questionId === 'string' && !byId) throw new DeskError('bad_input', 'unknown questionId');
    const agent = byId ?? (typeof b.agentId === 'string' ? AGENTS[b.agentId] : undefined);
    if (!agent) throw new DeskError('bad_input', 'unknown agentId');
    room.room('cards');
    return room.serial(() => desk.ask(demoAgent(agent)));
  }
  if (what === 'cards' && id) {
    if (verb === 'open') { const p = me(); return room.serial(() => desk.open(id, p)); }
    if (verb === 'answer') { const p = me(), a = parseAnswer(b); return room.serial(() => desk.answer(id, a, p)); }
    if (verb === 'next-time') { const p = me(), on = b.on !== false; return room.serial(() => desk.askNextTime(id, on, p)); }
    if (verb === 'report') return room.serial(() => desk.report(id));
  }
  if (what === 'failures' && id) {
    if (verb === 'suggest') return room.serial(() => desk.suggestCause(id, llm));
    if (verb === 'draft') return room.serial(() => desk.draftRule(id, llm));
    if (verb === 'cause') {
      const cause = b.cause as Cause, words = strings(b.words);
      if (!CAUSES.includes(cause)) throw new DeskError('bad_input', 'unknown cause');
      return room.serial(() => desk.chooseCause(id, cause, words));
    }
  }
  if (what === 'rules' && id && verb === 'approve') {
    const by = me(), edited = typeof b.text === 'string' ? b.text.slice(0, 300) : undefined;
    return room.serial(() => desk.approve(id, { id: by, kind: 'human' }, edited));
  }
  if (what === 'private' && !id) {
    const by = me();
    if (b.person !== undefined && b.person !== by) throw new DeskError('forbidden', 'a person saves only their own private facts');
    const fact = str(b, 'fact', 300), phrases = strings(b.phrases);
    return room.serial(async () => ({ memoryId: await desk.approvals.rememberPrivate(by, fact, phrases) }));
  }
  if (what === 'actions') {
    const A = desk.approvals;
    if (!id) {
      const kind = str(b, 'kind', 20) as ActionKind;
      if (!ACTION_KINDS.includes(kind)) throw new DeskError('bad_input', 'unknown kind');
      const agentId = agentOf(b), to = str(b, 'to', 200), content = str(b, 'content');
      room.room('actions');
      return room.serial(() => A.propose(agentId, kind, to, content));
    }
    if (verb === 'edit') { const agentId = agentOf(b), content = str(b, 'content'); return room.serial(() => A.edit(id, agentId, content)); }
    if (verb === 'approve' || verb === 'reject') {
      // An agent calling without a signed-in person is recorded as an agent and refused (APPR-01).
      const actor = person && PEOPLE[person] ? { id: person, kind: 'human' as const } : { id: typeof b.agentId === 'string' ? b.agentId : 'unknown', kind: 'agent' as const };
      return room.serial(() => A.decide(id, actor, verb));
    }
    if (verb === 'note') {
      const by = person && PEOPLE[person] ? `person:${person}` : `agent:${agentOf(b)}`, text = str(b, 'text', 500);
      return room.serial(() => A.note(id, by, text));
    }
    if (verb === 'execute') { const agentId = agentOf(b); return room.serial(() => A.execute(id, agentId)); }
  }
  if (what === 'requests') {
    const R = desk.requests;
    if (!id) { const from = agentOf(b, 'from'), to = agentOf(b, 'to'), text = str(b, 'text', 4000); room.room('requests'); return room.serial(() => R.create(from, to, text)); }
    const by = agentOf(b, 'by');
    if (verb === 'accept') return room.serial(() => R.accept(id, by));
    if (verb === 'say') { const text = str(b, 'text'); return room.serial(() => R.say(id, by, text)); }
    if (verb === 'finish') { const ev = strings(b.evidence); return room.serial(() => R.finish(id, by, ev)); }
    if (verb === 'decline') { const reason = typeof b.reason === 'string' ? b.reason : ''; return room.serial(() => R.decline(id, by, reason)); }
    if (verb === 'stop') return room.serial(() => R.stop(id, by));
    if (verb === 'takeover') return room.serial(() => R.takeover(id, by));
  }
  return MISSING;
}

// path: what comes after /api/. Errors are thrown; the caller turns them into a reply.
export async function deskApi(room: Room, method: string, path: string[], b: Body = {}, person?: string): Promise<ApiReply> {
  const data = method === 'GET' ? await read(room, path, person) : method === 'POST' ? await change(room, path, b, person) : MISSING;
  return data === MISSING ? { status: 404, data: { error: 'not_found' } } : { status: 200, data };
}
