// The Connect page: how a real agent reaches this desk. One address works for every client that speaks MCP.
import { esc } from '/web/app.js';

const url = (state) => location.origin + state.connect;
const CLIENTS = [
  { id: 'ext-claude-code', name: 'Claude Code', takes: 'One command', how: 'Run this in your terminal.', code: (u) => `claude mcp add --transport http ask-once ${u}` },
  { id: 'ext-gemini-cli', name: 'Gemini CLI', takes: 'One command', how: 'Run this in your project folder.', code: (u) => `gemini mcp add --transport http ask-once ${u}` },
  { id: 'ext-codex', name: 'Codex', takes: 'One command', how: 'Run this in your terminal.', code: (u) => `codex mcp add ask-once --url ${u}` },
  { id: 'ext-cursor', name: 'Cursor', takes: 'One link, or one line in a file', how: 'Add this to ~/.cursor/mcp.json, or let Cursor add it.', code: (u) => JSON.stringify({ mcpServers: { 'ask-once': { url: u } } }, null, 2), link: (u) => `cursor://anysphere.cursor-deeplink/mcp/install?name=ask-once&config=${encodeURIComponent(btoa(JSON.stringify({ url: u })))}` },
  { id: 'any', name: 'Any other agent', takes: 'One address, any MCP client', how: 'Give this address to any client that speaks MCP over HTTP.', code: (u) => u },
];
const TRY = (demo) => (demo ? 'I want to open a small online shop for house plants. Plan the first week with me.' : 'Plan my next week with me.') + ' When you need a decision from me, ask me with ask_person, not here in the chat.';

export const connectList = (state, mark) => {
  const here = state.agents.filter((a) => a.since);
  return {
    sub: here.length ? `${here.length === 1 ? 'One agent has' : `${here.length} agents have`} reached this desk` : 'Let your own agent ask here',
    groups: [
      { items: here.map((a) => ({ key: a.id, agent: a, icon: mark(a.id), from: a.name, time: a.since, subj: 'Connected', prev: 'It asks here instead of in its own window.' })) },
      { title: here.length ? 'Add another' : '', items: CLIENTS.filter((c) => !here.some((a) => a.id === c.id)).map((c) => ({ key: c.id, client: c, icon: mark(c.id), from: c.name, subj: c.takes })) },
    ],
    empty: '',
  };
};

const code = (id, text, copied) => `<div class="code"><pre>${esc(text)}</pre><button class="btn" data-do="copy" data-id="${id}" data-text="${esc(text)}">${copied === id ? 'Copied' : 'Copy'}</button></div>`;
export function clientPage(c, state, ui) {
  const u = url(state);
  return `<h2 class="q">Connect ${esc(c.id === 'any' ? 'any agent' : c.name)}</h2>
    <section class="sec"><h3>1. Add this desk</h3><p>${esc(c.how)}</p>${code('add', c.code(u), ui.copied)}${c.link ? `<div class="kit-row"><a class="kit-a" href="${esc(c.link(u))}">Add to Cursor</a></div>` : ''}</section>
    <section class="sec"><h3>2. Give it something to do</h3><p>Any task where it needs you to choose. For example:</p>${code('try', TRY(state.demo), ui.copied)}</section>
    <section class="sec"><h3>3. Answer in your inbox</h3><p>Its question lands there, checked against your rules. Answer once, and it goes on.</p></section>
    <p class="note">${state.demo ? 'This address belongs to your demo desk and goes away with it. ' : ''}An agent can ask here and send things for approval. It can never answer or approve.</p>`;
}
export const agentPage = (a, cards, links) => `<h2 class="q">${esc(a.name)}</h2><p class="ask">${cards.length ? 'What it has asked here so far.' : 'Connected. Its first question lands in your inbox.'}</p>${cards.map(links).join('')}`;
