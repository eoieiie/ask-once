// What every part of the desk shares: the SQLite record, the memory, the clock and the ledger.
import type { DeskDb, LedgerRow } from './db.ts';
import type { DecisionTrace, MemoryStore, Space, TraceRef } from './store.ts';

export const DESK = 'ask-once-desk';
export const personSpace = (p: string): Space => `person:${p}`;

export type DeskCtx = {
  db: DeskDb;
  store: MemoryStore;
  iso(): string;
  id(prefix: string): string;
  log(actor: string, kind: string, subject: string, body?: unknown): LedgerRow;
  // TRACE-01: writes the decision trace to memory and logs where it went. A failed write is logged, never thrown:
  // the decision itself is already saved. It goes to the team's memory unless it is about one person only.
  trace(agentId: string, t: DecisionTrace, space?: Space): Promise<TraceRef | undefined>;
};
