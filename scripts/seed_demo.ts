// Drives a running Ask Once server to the demo state used for the screen captures, so every look shows the same data.
// Run: BASE=http://127.0.0.1:7811 node scripts/seed_demo.ts   (RECORD=1 also writes docs/runs/seed_demo_<time>.json and its ledger)
// ANSWER_AFTER_MS=15000 leaves each question open that long before Mina answers. Meko Cloud needs about ten seconds to log
// a search, and then it can run that same search again itself. With MEKO_URL and MEKO_TOKEN_FILE the record also keeps
// what Meko's own self-learning says about the team's memory.
import { seedDemo } from '../src/demo/seed.ts';
import { MekoClient } from '../src/meko/client.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const base = process.env.BASE ?? 'http://127.0.0.1:7811';
async function call(path: string, body?: unknown, person: string | null = 'mina'): Promise<any> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (person) headers['X-Ask-Once-Person'] = person;
  const r = await fetch(base + path, body === undefined ? {} : { method: 'POST', headers, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.message ?? j.error}`);
  return j;
}
for (let i = 0; ; i++) { try { await call('/api/state'); break; } catch (e) { if (i > 40) throw e; await new Promise((r) => setTimeout(r, 250)); } }
const after = Number(process.env.ANSWER_AFTER_MS ?? 0);
const s = await seedDemo(call, after ? () => new Promise((r) => setTimeout(r, after)) : undefined);
console.log(`seeded run ${s.run}: ${s.cards} cards (${s.decided} decided, ${s.followed} followed), ${s.rules} rules, ${s.actions} actions, ${s.requests} requests, ${s.traces} decision traces, store ${s.store}`);

// One ledger row a line, each with the hash of the row before it.
const ledgerFile = (run: string, l: { chain: unknown; rows: unknown[] }) => `{"run": ${JSON.stringify(run)}, "chain": ${JSON.stringify(l.chain)}, "rows": [\n${l.rows.map((r) => JSON.stringify(r)).join(',\n')}\n]}\n`;

// The record: every decision trace in the ledger, counted by kind, with the commit and the store it ran on.
if (process.env.RECORD) {
  const git = (cmd: string) => { try { return execSync(`git ${cmd}`, { encoding: 'utf8' }).trim(); } catch { return ''; } };
  const ledger = await call('/api/ledger');
  const state = await call('/api/state');
  const traces = ledger.rows.filter((r: { kind: string }) => r.kind === 'trace_saved');
  const byKind: Record<string, number> = {};
  for (const r of traces) { const k = (r.body as { kind?: string })?.kind ?? 'unknown'; byKind[k] = (byKind[k] ?? 0) + 1; }
  const learned = state.cards.filter((c: any) => c.learned).map((c: any) => ({ card: c.card.id, question: c.card.situation, ...c.learned, firstBest: c.firstLook?.best ?? null }));
  const out: Record<string, unknown> = {
    at: new Date().toISOString(), commit: git('rev-parse --short HEAD'), dirty: git('status --porcelain --untracked-files=no') !== '',
    store: s.store, model: !!state.model, run: s.run,
    traces: traces.length, byKind, ledgerChain: ledger.chain,
    learned, checkedByMeko: learned.filter((l: any) => l.by === 'meko').length, promoted: state.cards.filter((c: any) => c.promoted).length,
    cards: s.cards, decided: s.decided, followed: s.followed, rules: s.rules, actions: s.actions, requests: s.requests,
    traceRows: traces.map((r: { seq: number; at: string; subject: string; body: any }) => ({ seq: r.seq, at: r.at, subject: r.subject, kind: r.body?.kind, datapackId: r.body?.datapackId, conversationId: r.body?.conversationId, messageId: r.body?.messageId })),
  };
  if (process.env.MEKO_URL && process.env.MEKO_TOKEN_FILE) {
    const meko = new MekoClient({ url: process.env.MEKO_URL, token: readFileSync(process.env.MEKO_TOKEN_FILE, 'utf8').trim() });
    const datapack_id = traces.find((r: any) => r.body?.kind === 'decided')?.body.datapackId; // the team's, where decisions go
    if (datapack_id && await meko.hasTool('selflearning_status')) {
      const at = { datapack_id, last: '7d', conversation_id: await meko.conversationFor(datapack_id, 'ask-once-desk') };
      const st = (await meko.call('selflearning_status', at)) as any, gaps: any[] = [];
      for (let page = 1; ; page++) { const g = (await meko.call('selflearning_shortfalls', { ...at, todo_id: 'add_context', page })) as any; gaps.push(...(g.searches ?? [])); if (!g.has_more) break; }
      out.selfLearning = { datapackId: datapack_id, quality: st.quality, gaps: gaps.map((g) => ({ query: g.query, first: { band: g.band, best: g.best_score, reason: g.reason }, state: g.state, now: g.latest_run })) };
    }
  }
  const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-: ]/g, '').slice(0, 12);
  const file = fileURLToPath(new URL(`../docs/runs/seed_demo_${stamp.slice(0, 8)}_${stamp.slice(8)}.json`, import.meta.url));
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  writeFileSync(file.replace(/json$/, 'ledger.json'), ledgerFile(s.run, ledger));
  console.log('wrote', file.split('/').slice(-3).join('/'), JSON.stringify(byKind));
}
