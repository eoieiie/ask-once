// Ask Once web server: the pages, one JSON API, and the address real agents connect to. No dependencies.
// A team's desk:   MEKO_URL=http://127.0.0.1:7791/mcp MEKO_TOKEN_FILE=<data>/client.token node src/server.ts
//                  Its state is kept in ASK_ONCE_DB (default .ask-once/desk.sqlite), so a restart loses nothing.
// The public demo: the same with ASK_ONCE_DEMO=1. Every visitor gets a desk of their own that is deleted when they leave.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { Desk, DeskError } from './desk/desk.ts';
import { DeskDb } from './desk/db.ts';
import { MekoStore, MemoryStoreDouble, type MemoryStore } from './desk/store.ts';
import { PEOPLE } from './desk/agents.ts';
import { MekoClient } from './meko/client.ts';
import { MekoError } from './meko/parse.ts';
import { GeminiLlm } from './llm/gemini.ts';
import { FixedLlm } from './llm/recorded.ts';
import { SharedLlm } from './llm/shared.ts';
import { inTime, type Llm } from './llm/llm.ts';
import { deskApi, type ApiReply, type Body } from './api.ts';
import { handleMcp, MCP_VERSIONS } from './mcp.ts';
import { Room } from './room.ts';
import { REPLIES } from './demo/replies.ts';
import { newKey, Rooms, type Visit } from './demo/rooms.ts';
import { reportPage } from './lib/report_page.ts';

const WEB = new URL('./web/', import.meta.url);
// One page, five addresses: the inbox, what was decided, team memory, the numbers, and how to connect an agent.
const PAGES = new Set(['/', '/decided', '/memory', '/numbers', '/connect']);
const ASSETS: Record<string, string> = { 'app.js': 'text/javascript', 'connect.js': 'text/javascript', 'desk.js': 'text/javascript', 'desk.css': 'text/css', 'icons.js': 'text/javascript', 'tokens.css': 'text/css' };
const STATUS: Record<DeskError['code'], number> = { not_found: 404, not_open: 409, already_done: 409, forbidden: 403, bad_input: 400 };
// Everything comes from this server, and no other page may frame it. Bar lengths are set inline, so inline styles are allowed.
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
};

// ---- Set up from the environment

export function dbFromEnv(env = process.env): DeskDb {
  const file = env.ASK_ONCE_DB ?? '.ask-once/desk.sqlite';
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  return new DeskDb(file);
}

function mekoFromEnv(env: NodeJS.ProcessEnv): MekoClient {
  if (!env.MEKO_URL || !env.MEKO_TOKEN_FILE) throw new Error('set MEKO_URL and MEKO_TOKEN_FILE (or ASK_ONCE_STORE=double for a test double)');
  return new MekoClient({ url: env.MEKO_URL, token: readFileSync(env.MEKO_TOKEN_FILE, 'utf8').trim() });
}
export function storeFromEnv(env = process.env, db?: DeskDb): MemoryStore {
  if (env.ASK_ONCE_STORE === 'double') return new MemoryStoreDouble();
  const client = mekoFromEnv(env);
  return db
    ? new MekoStore(client, () => db.run, undefined, { get: (k) => db.getMeta(`pack:${k}`), set: (k, v) => db.setMeta(`pack:${k}`, v) })
    : new MekoStore(client, Date.now().toString(36));
}

// The model is optional: without one the person picks causes by hand.
export function llmFromEnv(env = process.env): Llm | undefined {
  if (env.LLM_FIXED_FILE) return new FixedLlm(JSON.parse(readFileSync(env.LLM_FIXED_FILE, 'utf8')));
  if (!env.GEMINI_KEY_FILE && !env.LLM_TAPE) return undefined;
  const live = env.GEMINI_KEY_FILE ? new GeminiLlm({ fetchImpl: inTime(), apiKey: readFileSync(env.GEMINI_KEY_FILE, 'utf8').trim(), model: env.GEMINI_MODEL, maxCallsPerDay: Number(env.GEMINI_MAX_CALLS ?? 200) }) : undefined;
  // LLM_TAPE: replies recorded earlier are used first, so the demo runs without a key and without spending the free limit.
  return new SharedLlm(live, { tape: env.LLM_TAPE, write: env.LLM_TAPE_WRITE === '1', perMinute: Number(env.GEMINI_PER_MINUTE ?? 14) });
}

// ---- Whose desk a request is for

// One desk for one team, or one for every visitor. enter() finds the desk behind a page, agent() the one behind an agent's address.
type Site = {
  api(req: IncomingMessage, method: string, path: string[], body: Body, person?: string): Promise<ApiReply>;
  room(req: IncomingMessage): Promise<Room>;
  agent(key: string | undefined): Room | undefined;
  cookie?(req: IncomingMessage): string | undefined; // sent along with the page
};
const isState = (method: string, path: string[]) => method === 'GET' && path[0] === 'state' && !path[1];

const teamSite = (room: Room): Site => ({
  async api(_req, method, path, body, person) {
    const r = await deskApi(room, method, path, body, person);
    return isState(method, path) ? { ...r, data: { ...(r.data as object), connect: '/mcp' } } : r;
  },
  room: async () => room,
  agent: (key) => (key === undefined ? room : undefined),
});

const COOKIE = 'ask_once';
const keyOf = (req: IncomingMessage) => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{22})(?:;|$)`).exec(req.headers.cookie ?? '')?.[1];
const demoSite = (rooms: Rooms, secure: boolean): Site => {
  const enter = (req: IncomingMessage): Promise<Visit> => {
    const key = keyOf(req);
    if (!key) throw new DeskError('forbidden', 'Open the demo page first. It keeps your desk with a cookie.');
    return rooms.enter(key);
  };
  return {
    async api(req, method, path, body, person) {
      const v = await enter(req);
      const ok: ApiReply = { status: 200, data: { ok: true } };
      if (method === 'POST') {
        if (!rooms.allow(v)) return { status: 429, data: { error: 'slow_down', message: 'Too many changes in one minute. Wait a moment.' } };
        if (path[0] === 'reset') { await rooms.restart(v); return ok; }
        if (path[0] === 'demo' && path[1] === 'next') { v.story.next(); return ok; }
        if (path[0] === 'demo' && path[1] === 'week') { await rooms.week(v); return ok; }
      }
      const news = method === 'GET' && path[0] === 'version';
      if (news) v.story.tick();
      const r = await deskApi(v.room, method, path, body, person);
      if (news) return { ...r, data: { ...(r.data as object), guide: v.story.guide().id } };
      return isState(method, path) ? { ...r, data: { ...(r.data as object), connect: `/mcp/${v.agentKey}`, demo: true, guide: v.story.guide() } } : r;
    },
    room: async (req) => (await enter(req)).room,
    agent: (key) => (key === undefined ? undefined : rooms.agent(key)?.room),
    cookie: (req) => `${COOKIE}=${keyOf(req) ?? newKey()}; Path=/; Max-Age=7200; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`,
  };
};

// ---- HTTP

async function json(req: IncomingMessage): Promise<unknown> {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 20_000) throw new DeskError('bad_input', 'body too large'); }
  if (raw.trim() === '') return {};
  try { return JSON.parse(raw); } catch { throw new DeskError('bad_input', 'body is not JSON'); }
}
async function body(req: IncomingMessage): Promise<Body> {
  const v = await json(req);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new DeskError('bad_input', 'body is not a JSON object');
  return v as Body;
}
// Everything sent is text, so it goes out compressed when the browser takes that. A short answer is not worth it.
const takes = (req: IncomingMessage, how: string) => String(req.headers['accept-encoding'] ?? '').split(',').some((x) => {
  const [name, q = ''] = x.split(';').map((w) => w.trim());
  return name === how && !/^q=0(\.0*)?$/.test(q);
});
const write = (res: ServerResponse, status: number, type: string, data: Buffer, how: string | undefined, more: Record<string, string>) => {
  res.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8`, 'Content-Length': data.length, Vary: 'Accept-Encoding', ...(how ? { 'Content-Encoding': how } : {}), ...more });
  res.end(data);
};
const text = (res: ServerResponse, type: string, body: string, more: Record<string, string> = {}, status = 200) => {
  const zip = body.length > 1000 && takes(res.req, 'gzip');
  write(res, status, type, zip ? gzipSync(body) : Buffer.from(body), zip ? 'gzip' : undefined, more);
};
const send = (res: ServerResponse, status: number, data: unknown, more: Record<string, string> = {}) => text(res, 'application/json', JSON.stringify(data), more, status);

// The page's own files, compressed once and tagged by what is in them. A browser asks each time and is told when its copy
// is still the right one (304), so a new version is on the screen at the next look.
type Packed = { tag: string; plain: Buffer; br: Buffer; gzip: Buffer };
const packed = new Map<string, Packed>();
function pack(name: string): Packed {
  const plain = readFileSync(new URL(name, WEB)), tag = `"${createHash('sha256').update(plain).digest('base64url').slice(0, 20)}"`;
  let f = packed.get(name);
  if (f?.tag !== tag) packed.set(name, f = { tag, plain, br: brotliCompressSync(plain), gzip: gzipSync(plain, { level: 9 }) });
  return f;
}
const file = (res: ServerResponse, name: string, type: string, more: Record<string, string>) => {
  const f = pack(name), how = (['br', 'gzip'] as const).find((h) => takes(res.req, h));
  write(res, 200, type, how ? f[how] : f.plain, how, more);
};
const asset = (res: ServerResponse, name: string) => {
  const { tag } = pack(name), keep = { 'Cache-Control': 'no-cache', ETag: `W/${tag}` };
  if (!(res.req.headers['if-none-match'] ?? '').includes(tag)) return file(res, name, ASSETS[name]!, keep);
  res.writeHead(304, { ...HEADERS, Vary: 'Accept-Encoding', ...keep });
  res.end();
};

// A page on another site can make a browser call this server. The names it answers to are fixed, so a foreign name pointed
// at this machine is refused, and so is every call that comes from another site's page.
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
const hostName = (h: string | undefined) => (h ?? '').toLowerCase().replace(/:\d+$/, '');
const foreign = (req: IncomingMessage) => {
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  try { return new URL(origin).host !== (req.headers.host ?? '').toLowerCase(); } catch { return true; }
};

function serve(site: Site, publicUrl?: string): Server {
  const hosts = new Set([...LOCAL, ...(publicUrl ? [new URL(publicUrl).hostname] : [])]);
  return createServer(async (req, res) => {
    const method = req.method ?? 'GET', path = new URL(req.url ?? '/', 'http://local').pathname, [top, ...rest] = path.split('/').filter(Boolean);
    try {
      if (!hosts.has(hostName(req.headers.host))) return send(res, 421, { error: 'wrong_host', message: 'This desk does not answer to that name.' });
      if (top !== 'api' && top !== 'mcp') {
        if (method !== 'GET') return send(res, 405, { error: 'not_allowed' }, { Allow: 'GET' });
        if (PAGES.has(path)) { const cookie = site.cookie?.(req); return file(res, 'index.html', 'text/html', cookie ? { 'Set-Cookie': cookie } : {}); }
        if (top === 'web' && rest.length === 1 && Object.hasOwn(ASSETS, rest[0]!)) return asset(res, rest[0]!);
        // An audit report: the saved file itself, or the same file set in type when a browser opens it.
        const r = top === 'report' && /^[0-9a-f]{64}$/.test(rest[0] ?? '') && rest.length === 1 ? (await site.room(req)).db.report(rest[0]!) : undefined;
        if (!r) return send(res, 404, { error: 'not_found' });
        return (req.headers.accept ?? '').includes('text/html') && !(req.url ?? '').endsWith('?raw') ? text(res, 'text/html', reportPage(r.text, rest[0]!)) : text(res, 'text/markdown', r.text);
      }
      if (foreign(req)) return send(res, 403, { error: 'forbidden', message: 'Calls from another site are refused.' });
      if (top === 'mcp') {
        const room = rest.length <= 1 ? site.agent(rest[0]) : undefined;
        if (!room) return send(res, 404, { error: 'not_found', message: 'This address is not connected to a desk. Copy it again from the Connect page.' });
        if (method !== 'POST') return send(res, 405, { error: 'not_allowed' }, { Allow: 'POST' }); // no stream to listen to, no session to end
        const version = req.headers['mcp-protocol-version'];
        if (typeof version === 'string' && !MCP_VERSIONS.includes(version)) return send(res, 400, { error: 'bad_input', message: `protocol versions: ${MCP_VERSIONS.join(', ')}` });
        const gone = new AbortController();
        res.on('close', () => gone.abort());
        const session = req.headers['mcp-session-id'];
        const r = await handleMcp(room, await json(req), typeof session === 'string' ? session : undefined, { signal: gone.signal });
        if (r.body === undefined) { res.writeHead(r.status, HEADERS); return res.end(); }
        return send(res, r.status, r.body, r.session ? { 'Mcp-Session-Id': r.session } : {});
      }
      const who = req.headers['x-ask-once-person'];
      const r = await site.api(req, method, rest, method === 'POST' ? await body(req) : {}, typeof who === 'string' ? who : undefined);
      return send(res, r.status, r.data);
    } catch (e) {
      if (e instanceof DeskError) return send(res, STATUS[e.code], { error: e.code, message: e.message });
      if (e instanceof MekoError) return send(res, 502, { error: 'memory_unavailable', message: `Memory call failed (${e.code}). Nothing was saved.` });
      console.error(e);
      return send(res, 500, { error: 'internal', message: 'Something went wrong on the desk. Try again.' });
    }
  });
}

export function makeServer(store: MemoryStore, db: DeskDb = new DeskDb(), llm?: Llm, publicUrl?: string): { server: Server; desk(): Desk; reset(): void; room: Room } {
  const room = new Room(store, db, llm);
  return { server: serve(teamSite(room), publicUrl), desk: () => room.desk, reset: () => room.reset(), room };
}
export const makeDemo = (rooms: Rooms, publicUrl?: string): Server => serve(demoSite(rooms, !!publicUrl?.startsWith('https:')), publicUrl);

if (import.meta.main) {
  const env = process.env, port = Number(env.PORT ?? 7800), url = env.ASK_ONCE_URL; // ASK_ONCE_URL: the address people open, if it is not this machine
  let server: Server, end: () => Promise<void>, what: string;
  if (env.ASK_ONCE_DEMO === '1') {
    const client = env.ASK_ONCE_STORE === 'double' ? undefined : mekoFromEnv(env);
    const rooms = new Rooms(() => ({ store: client ? new MekoStore(client, randomBytes(6).toString('hex')) : new MemoryStoreDouble(), db: new DeskDb() }), llmFromEnv({ LLM_TAPE: REPLIES, ...env }));
    setInterval(() => rooms.sweep(), 60_000).unref();
    server = makeDemo(rooms, url); end = () => rooms.close(); what = 'demo: one desk for every visitor';
  } else {
    if (env.ASK_ONCE_PERSON?.trim()) Object.assign(PEOPLE.mina!, { name: env.ASK_ONCE_PERSON.trim().slice(0, 40), role: 'Answers every agent' });
    const db = dbFromEnv();
    ({ server } = makeServer(storeFromEnv(env, db), db, llmFromEnv(), url));
    end = async () => db.close(); what = `state: ${db.file}`;
  }
  for (const name of ['index.html', ...Object.keys(ASSETS)]) pack(name); // so the first visitor does not wait for it
  server.listen(port, env.ASK_ONCE_BIND ?? '127.0.0.1', () => console.log(`Ask Once on ${url ?? `http://127.0.0.1:${port}`} (${what})`));
  const stop = () => { server.close(); server.closeAllConnections(); void end().finally(() => process.exit(0)); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  const exitAfter = Number(env.EXIT_AFTER_MS ?? 0);
  if (exitAfter > 0) setTimeout(stop, exitAfter).unref();
}
