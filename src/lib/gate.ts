// GATE-01, APPR-01, APPR-02: outside actions run only with a matching human approval.

export type Actor = { id: string; kind: 'human' | 'agent' };
export type Approval = { subjectId: string; subjectHash: string; approver: Actor; decision: 'approve' | 'reject'; at: string };
export type OutsideAction = { id: string; kind: 'send' | 'submit' | 'publish' | 'pay' | 'deploy' | 'share_link'; hash: string };

export function recordApproval(subjectId: string, subjectHash: string, approver: Actor, decision: 'approve' | 'reject', at: string): Approval {
  if (approver.kind !== 'human') throw new Error('APPR-01: an agent cannot create an approval');
  return { subjectId, subjectHash, approver, decision, at };
}

export type GateResult = { ok: true; approval: Approval } | { ok: false; reason: 'no_approval' | 'rejected' | 'stale' | 'not_human' };

export function canExecute(action: OutsideAction, approvals: Approval[]): GateResult {
  const mine = approvals.filter((a) => a.subjectId === action.id).sort((a, b) => b.at.localeCompare(a.at));
  const latest = mine[0];
  if (!latest) return { ok: false, reason: 'no_approval' };
  if (latest.approver.kind !== 'human') return { ok: false, reason: 'not_human' };
  if (latest.decision === 'reject') return { ok: false, reason: 'rejected' };
  if (latest.subjectHash !== action.hash) return { ok: false, reason: 'stale' };
  return { ok: true, approval: latest };
}
