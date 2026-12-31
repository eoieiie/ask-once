// Desk state that survives a server restart (SQLite, built into Node).
// entity: the latest copy of every card, failure, rule, outside action, approval and request, per run.
// ledger: append-only record of every decision (LEDG-01). Triggers refuse UPDATE and DELETE, and each row
// carries the sha256 of the row before it, so a changed or missing row is found by verifyLedger().
// report: audit reports by sha256 (TRACE-03).
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';

export type LedgerRow = { seq: number; run: string; at: string; actor: string; kind: string; subject: string; body: unknown; prev: string; hash: string };
export type StoredReport = { sha256: string; run: string; subject: string; at: string; text: string };

const GENESIS = '0'.repeat(64);
export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const rowHash = (prev: string, r: Pick<LedgerRow, 'run' | 'at' | 'actor' | 'kind' | 'subject'>, body: string) =>
  sha256(prev + '\n' + JSON.stringify([r.run, r.at, r.actor, r.kind, r.subject, body]));

export class DeskDb {
  readonly file: string;
  private readonly db: DatabaseSync;
  private runId: string;
  constructor(file = ':memory:') {
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS entity (run TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (run, kind, id));
      CREATE TABLE IF NOT EXISTS ledger (seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL,
        kind TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS report (sha256 TEXT PRIMARY KEY, run TEXT NOT NULL, subject TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
    `);
    this.runId = this.meta('run') ?? this.newRun();
  }

  get run() { return this.runId; }
  getMeta(key: string): string | undefined { return this.meta(key); }
  setMeta(key: string, value: string) { this.putMeta(key, value); }
  private meta(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value;
  }
  private putMeta(key: string, value: string) {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }
  // A reset starts a new run. Old runs stay in the ledger; the desk only loads the current run.
  newRun(): string {
    this.runId = 'run-' + randomUUID().slice(0, 8);
    this.putMeta('run', this.runId);
    return this.runId;
  }
  nextNumber(): number {
    const n = Number(this.meta(`n:${this.runId}`) ?? 0) + 1;
    this.putMeta(`n:${this.runId}`, String(n));
    return n;
  }

  put(kind: string, id: string, value: unknown) {
    this.db.prepare('INSERT INTO entity (run, kind, id, body) VALUES (?, ?, ?, ?) ON CONFLICT(run, kind, id) DO UPDATE SET body = excluded.body')
      .run(this.runId, kind, id, JSON.stringify(value));
  }
  list<T>(kind: string): T[] {
    const rows = this.db.prepare('SELECT body FROM entity WHERE run = ? AND kind = ? ORDER BY rowid').all(this.runId, kind) as Array<{ body: string }>;
    return rows.map((r) => JSON.parse(r.body) as T);
  }

  append(actor: string, kind: string, subject: string, body: unknown, at: string): LedgerRow {
    const last = this.db.prepare('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1').get() as { hash: string } | undefined;
    const prev = last?.hash ?? GENESIS;
    const text = JSON.stringify(body ?? null);
    const row = { run: this.runId, at, actor, kind, subject };
    const hash = rowHash(prev, row, text);
    const r = this.db.prepare('INSERT INTO ledger (run, at, actor, kind, subject, body, prev, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.run, at, actor, kind, subject, text, prev, hash);
    return { seq: Number(r.lastInsertRowid), ...row, body: body ?? null, prev, hash };
  }
  ledger(filter: { subjects?: string[]; allRuns?: boolean } = {}): LedgerRow[] {
    const rows = (filter.allRuns
      ? this.db.prepare('SELECT * FROM ledger ORDER BY seq').all()
      : this.db.prepare('SELECT * FROM ledger WHERE run = ? ORDER BY seq').all(this.runId)) as Array<Omit<LedgerRow, 'body'> & { body: string }>;
    const out = rows.map((r) => ({ ...r, seq: Number(r.seq), body: JSON.parse(r.body) as unknown }));
    return filter.subjects ? out.filter((r) => filter.subjects!.includes(r.subject)) : out;
  }
  // How many rows this run has, without reading them. The page asks every second.
  count(): number { return Number((this.db.prepare('SELECT COUNT(*) AS n FROM ledger WHERE run = ?').get(this.runId) as { n: number | bigint }).n); }
  // Walks the whole chain. Any edited, inserted or removed row breaks it.
  verifyLedger(): { ok: true; rows: number } | { ok: false; seq: number; reason: string } {
    const rows = this.db.prepare('SELECT * FROM ledger ORDER BY seq').all() as Array<Omit<LedgerRow, 'body'> & { body: string }>;
    let prev = GENESIS;
    for (const r of rows) {
      if (r.prev !== prev) return { ok: false, seq: Number(r.seq), reason: 'previous hash does not match' };
      if (rowHash(prev, r, r.body) !== r.hash) return { ok: false, seq: Number(r.seq), reason: 'row changed after it was written' };
      prev = r.hash;
    }
    return { ok: true, rows: rows.length };
  }

  putReport(subject: string, text: string, at: string): StoredReport {
    const rep = { sha256: sha256(text), run: this.runId, subject, at, text };
    this.db.prepare('INSERT OR IGNORE INTO report (sha256, run, subject, at, text) VALUES (?, ?, ?, ?, ?)').run(rep.sha256, rep.run, subject, at, text);
    return rep;
  }
  report(hash: string): StoredReport | undefined {
    return this.db.prepare('SELECT sha256, run, subject, at, text FROM report WHERE sha256 = ?').get(hash) as StoredReport | undefined;
  }

  // Test hook: lets a test drop the guard and edit a row to prove verifyLedger() notices.
  unsafeExec(sql: string) { this.db.exec(sql); }
  close() { this.db.close(); }
}
