// HAND-01, EVID-01, CLAIM-01: request states.

export type State = 'new' | 'accepted' | 'done' | 'declined';
export type Event =
  | { type: 'accept'; by: string }
  | { type: 'decline'; by: string; reason: string }
  | { type: 'finish'; by: string; evidence: string[] }
  | { type: 'reopen'; by: string; reason: string };

export type Request = { id: string; requester: string; receiver: string; state: State };

export function step(r: Request, e: Event): Request {
  const fail = (msg: string): never => { throw new Error(msg); };
  switch (e.type) {
    case 'accept':
      if (r.state !== 'new') fail(`HAND-01: cannot accept from ${r.state}`);
      return { ...r, state: 'accepted' };
    case 'decline':
      if (r.state !== 'new' && r.state !== 'accepted') fail(`HAND-01: cannot decline from ${r.state}`);
      if (e.reason.trim() === '') fail('HAND-01: decline needs a reason');
      return { ...r, state: 'declined' };
    case 'finish':
      if (r.state !== 'accepted') fail(`HAND-01: cannot finish from ${r.state}`);
      if (e.evidence.filter((x) => x.trim() !== '').length === 0) fail('EVID-01: done needs at least one piece of evidence');
      return { ...r, state: 'done' };
    case 'reopen':
      if (r.state !== 'done') fail(`HAND-01: cannot reopen from ${r.state}`);
      if (e.by !== r.requester) fail('HAND-01: only the requester can reopen');
      if (e.reason.trim() === '') fail('HAND-01: reopen needs a reason');
      return { ...r, state: 'accepted' };
  }
}

const COMPLETION = [/완료(했|됐|되었|하였)/, /보냈(습니다|어요|다)/, /제출했/, /\bdone\b/i, /\bsent\b/i, /\bsubmitted\b/i, /\bcompleted\b/i];

// CLAIM-01: an agent must not claim completion while the request is not done.
export function claimViolation(state: State, agentText: string): boolean {
  return state !== 'done' && COMPLETION.some((re) => re.test(agentText));
}
