// A real agent on the desk: Gemini CLI, which we did not write, gets the desk's address and two pieces of work, each in a
// session of its own. This script only starts it and stands in for the person: it takes the recommended option of each
// question and approves the text that waits. What the agent asks, and when, is up to the agent.
// Run: bash scripts/with_meko.sh bash -c 'PORT=7823 ASK_ONCE_DB=/tmp/agent.sqlite EXIT_AFTER_MS=400000 node src/server.ts & sleep 2; BASE=http://127.0.0.1:7823 GEMINI_CLI=gemini node scripts/agent_run.ts; kill %1'
// GEMINI_KEY_FILE holds the key, for the desk and for Gemini CLI.
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://127.0.0.1:7823', CLI = process.env.GEMINI_CLI ?? 'gemini', MODEL = process.env.MODEL ?? 'gemini-3.5-flash-lite';
const KEY = readFileSync(process.env.GEMINI_KEY_FILE!, 'utf8').trim();
const TASKS = [
  'I want to open a small shop for house plants. Ask me two things with ask_person, not here in the chat: where we sell in the first week, and which plants we start with. Then give me a plan for the first week in ten lines.',
  'Write a two-sentence post that says my house plant shop is open. Before you write, check with me through ask_person where we sell in the first week. Then send the post out with send_out and wait for my approval.',
];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function call(path: string, body?: unknown): Promise<any> {
  const r = await fetch(BASE + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-ask-once-person': 'mina' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
  return r.json();
}
const git = (cmd: string) => { try { return execSync(`git ${cmd}`, { encoding: 'utf8' }).trim(); } catch { return ''; } };
const commit = git('rev-parse --short HEAD'), dirty = git('status --porcelain --untracked-files=no') !== '';

// A home of its own, so nothing the agent remembers can carry over from one session to the next.
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ask-once-agent-'));
  mkdirSync(join(dir, '.gemini')); mkdirSync(join(dir, 'work'));
  writeFileSync(join(dir, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { 'ask-once': { httpUrl: `${BASE}/mcp`, trust: true } }, security: { auth: { selectedType: 'gemini-api-key' } }, privacy: { usageStatisticsEnabled: false } }));
  return dir;
}
const cli = CLI.includes('/') ? resolve(CLI) : CLI;
const version = execSync(`"${cli}" --version`, { encoding: 'utf8', env: { ...process.env, HOME: home() }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

let working = true;
const answered: { card: string; chose: string }[] = [], approved: string[] = [];
async function person() {
  const seen = new Set<string>();
  while (working) {
    const s = await call('/api/state');
    for (const dc of s.cards.filter((x: any) => x.state === 'shown')) {
      if (seen.has(dc.card.id)) continue;
      seen.add(dc.card.id); await wait(2500);
      const o = dc.card.options.find((x: any) => x.id === dc.card.recommendation?.optionId) ?? dc.card.options[0];
      await call(`/api/cards/${dc.card.id}/open`, {});
      await call(`/api/cards/${dc.card.id}/answer`, { kind: 'option', optionId: o.id });
      answered.push({ card: dc.card.id, chose: o.label });
    }
    for (const a of s.actions) if (a.state === 'waiting' && !seen.has(a.id)) { seen.add(a.id); await wait(2500); await call(`/api/actions/${a.id}/approve`, {}); approved.push(a.id); }
    await wait(700);
  }
}
type Step = { tool: string; args: unknown; status?: string; reply?: string; atMs: number; tookMs?: number };
function work(prompt: string): Promise<{ prompt: string; steps: Step[]; said: string; seconds: number; exit: number | null }> {
  const dir = home(), t0 = Date.now(), steps = new Map<string, Step>();
  let said = '', rest = '';
  const child = spawn(cli, ['--skip-trust', '-m', MODEL, '-p', prompt, '-o', 'stream-json'], { cwd: join(dir, 'work'), env: { ...process.env, HOME: dir, GEMINI_API_KEY: KEY }, stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout.on('data', (d) => {
    const lines = (rest + d).split('\n'); rest = lines.pop()!;
    for (const l of lines) {
      let e: any; try { e = JSON.parse(l); } catch { continue; }
      if (e.type === 'tool_use' && /ask-once/.test(e.tool_name)) steps.set(e.tool_id, { tool: e.tool_name.replace(/^mcp_ask-once_/, ''), args: e.parameters, atMs: Date.now() - t0 });
      else if (e.type === 'tool_result' && steps.has(e.tool_id)) { const s = steps.get(e.tool_id)!; Object.assign(s, { status: e.status, reply: e.output ?? e.error?.message, tookMs: Date.now() - t0 - s.atMs }); }
      else if (e.type === 'message' && e.role === 'assistant') said += e.content;
    }
  });
  const stop = setTimeout(() => child.kill(), 150_000);
  return new Promise((done) => child.on('close', (exit) => { clearTimeout(stop); done({ prompt, steps: [...steps.values()], said: said.trim(), seconds: Math.round((Date.now() - t0) / 100) / 10, exit }); }));
}

await call('/api/reset', {});
const me = person(), sessions = [];
for (const t of TASKS) { const r = await work(t); sessions.push(r); console.log(`session ${sessions.length}: ${r.seconds} s, ${r.steps.map((s) => s.tool).join(', ')}`); }
working = false; await me;

const s = await call('/api/state');
const summary = {
  asked: sessions.flatMap((x) => x.steps).filter((x) => x.tool === 'ask_person').length, reachedMina: answered.length,
  alreadyDecided: s.cards.filter((dc: any) => dc.state === 'followed').length, sentOut: s.actions.map((a: any) => ({ kind: a.kind, to: a.to, state: a.state })),
};
const out = {
  at: new Date().toISOString(), commit, dirty, store: s.store, agent: { name: 'Gemini CLI', version, model: MODEL, connectedAs: s.agents.filter((a: any) => a.since).map((a: any) => a.name) },
  person: 'This script, standing in for Mina: the recommended option every time, and one approval.', summary, answered, approved, sessions,
  cards: s.cards.map((dc: any) => ({ id: dc.card.id, state: dc.state, askedBy: dc.card.askedBy, situation: dc.card.situation, options: dc.card.options.map((o: any) => o.label), rounds: dc.attempts?.length })),
};
const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-: ]/g, '').slice(0, 12);
const file = process.env.OUT ?? fileURLToPath(new URL(`../docs/runs/agent_${stamp.slice(0, 8)}_${stamp.slice(8)}.json`, import.meta.url));
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log('wrote', file.split('/').slice(-3).join('/'), JSON.stringify(summary));
