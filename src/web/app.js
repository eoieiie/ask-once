// The desk's data layer: the HTTP API, the state grouped by what the person has to do, the numbers, and one click handler.
// desk.js draws what this file prepares.
export const PERSON = 'mina';
export const PAGES = { inbox: '/', decided: '/decided', memory: '/memory', numbers: '/numbers', connect: '/connect' };
export const pageOf = (path) => Object.keys(PAGES).find((k) => PAGES[k] === path) ?? 'inbox';
export const phone = () => matchMedia('(max-width: 900px)').matches;

export const CAUSE_LABEL = {
  missing_context: 'Did not say what is going on',
  consequences_hidden: 'Did not say what changes',
  unfamiliar_words: 'Words I did not know',
  too_many_options: 'Too many options',
  needs_other_window: 'Had to open something else',
  no_reason: 'No reason for the pick',
};
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function api(path, body) {
  let r;
  const me = { 'X-Ask-Once-Person': PERSON };
  try {
    r = await fetch(path, body === undefined ? { headers: me } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...me }, body: JSON.stringify(body) });
  } catch { throw Object.assign(new Error('The desk is not answering. Trying again.'), { offline: true }); }
  const j = await r.json();
  if (!r.ok) throw new Error(j.message || j.error);
  return j;
}

export function names(state) {
  const m = new Map();
  for (const a of state.agents) m.set(a.id, a.name);
  for (const p of state.people) m.set(p.id, p.name);
  return (id) => m.get(String(id).replace(/^(agent|person):/, '')) ?? id;
}

const hm = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric' });
// A time alone is enough today; another day needs its date. A weekday is enough for the days just ahead.
export const clock = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? hm(iso) : `${day(iso)}, ${hm(iso)}`);
export const dayClock = (iso) => (Date.parse(iso) - Date.now() > 6 * 86_400_000 ? `${day(iso)}, ${hm(iso)}` : new Date(iso).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }));
export const dateClock = (iso) => `${day(iso)} at ${hm(iso)}`;
export const at = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? `at ${hm(iso)}` : `on ${dateClock(iso)}`);
export const pct = (x) => (x === null || x === undefined ? '-' : `${Math.round(x * 1000) / 10}%`);
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const actionVerb = (a) => ({ send: 'Send to the', publish: 'Publish to the', submit: 'Submit to', deploy: 'Deploy to', pay: 'Pay', share_link: 'Share a link with' }[a.kind] ?? a.kind) + ' ' + a.to;
export const actionNoun = (a) => ({ send: 'message', publish: 'post', submit: 'submission', deploy: 'deploy', pay: 'payment', share_link: 'shared link' }[a.kind] ?? a.kind);
export const joinNames = (xs, and = 'and') => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${and} ${xs[xs.length - 1]}`);

// ---- Measured numbers: two arms, the same two weeks without memory and with Meko memory and a real model. The other arms
// (every word sent straight on, and the scripted best case) stay in the record and off the screen.
export const MODEL_NAME = { 'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite', 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-haiku-5-5': 'Claude Haiku 5.5' };
export function measuredOf(numbers) {
  const sum = numbers.measured?.summary, setup = numbers.measured?.setup;
  const models = Object.keys(sum ?? {}).filter((k) => k.startsWith('model:')).map((k) => k.slice(6));
  if (!sum?.off || !models.length) return null;
  const main = models.find((m) => m.startsWith('gemini')) ?? models[0];
  // Questions the team had already decided, minus the ones that were asked anyway. Every one is asked when nothing remembers.
  const known = sum.off.alreadyDecidedAsked?.mean;
  const total = setup?.scenario?.questions, at = (arm, key) => sum[arm]?.[key]?.mean ?? null;
  // A record made before Dec 29 does not hold "settled": the questions decided in one answer and the ones rightly not asked, of them all.
  const settled = (arm) => at(arm, 'settled') ?? (at(arm, 'oneShot') * at(arm, 'asked') + at(arm, 'notAsked') * (at(arm, 'followedRight') ?? 0)) / total;
  const mean = (arm, key) => (key === 'notAsked' ? known - (at(arm, 'alreadyDecidedAsked') ?? known) : key === 'settled' ? settled(arm) : at(arm, key));
  return {
    file: numbers.measured.file, runs: setup?.runsPerArm, questions: setup?.scenario?.questions, store: setup?.store, main, models,
    of: (key) => ({ off: mean('off', key), us: mean(`model:${main}`, key), models: models.map((m) => [m, mean(`model:${m}`, key)]) }),
  };
}

// ---- A person's private notes, newest first, each with the messages it stopped.
function notesOf(state, stopped) {
  const notes = new Map((state.notes ?? []).map((n) => [n.id, { ...n, stopped: [] }]));
  for (const a of stopped.filter((x) => x.privacy)) {
    const p = a.privacy;
    if (!notes.has(p.memoryId)) notes.set(p.memoryId, { id: p.memoryId, fact: p.fact, phrases: p.matched, at: a.createdAt, stopped: [] });
    notes.get(p.memoryId).stopped.push(a);
  }
  return [...notes.values()].reverse();
}

// ---- Everything the pages need, already grouped.
export function shape(state, numbers) {
  const cards = [...state.cards].reverse();
  const actions = [...state.actions].reverse();
  const by = (st) => cards.filter((c) => c.state === st);
  const stopped = actions.filter((a) => a.state === 'blocked');
  return {
    nm: names(state), cards, toDecide: by('shown'), decided: by('decided'), failed: by('failed'), held: by('held'), followed: by('followed'),
    toApprove: actions.filter((a) => a.state === 'waiting'), stopped, notes: notesOf(state, stopped), settled: actions.filter((a) => ['approved', 'rejected', 'executed'].includes(a.state)),
    rules: state.rules.filter((r) => r.status === 'approved'), requests: [...state.requests].reverse(),
    measured: measuredOf(numbers), explained: numbers.explained ?? null, live: numbers.live, me: numbers.live.people.find((p) => p.person === PERSON), store: state.store, model: !!state.model,
  };
}
export const failureFor = (state, dc) => state.failures.find((f) => f.id === dc.failureId);
export function chosenLabel(dc) {
  const o = dc.card.options.find((x) => x.id === dc.answer?.outcome?.optionId);
  return o ? o.label : dc.answer?.outcome?.text ?? '';
}
export function saidText(dc) {
  const o = dc.answer?.outcome;
  if (!o) return '';
  return o.text || (o.signal === 'dont_know' ? "Don't know" : o.signal === 'again' ? 'Ask again' : '');
}
// ASK-01: the team decision a card followed instead of asking.
// It goes by the words the person chose then; the draft behind it was never shown to anyone.
export const sourceOf = (s, memoryId) => s.decided.find((c) => c.decisionMemoryId && c.decisionMemoryId === memoryId);
export function followedLabel(s, dc) {
  const src = sourceOf(s, dc.followed?.memoryId);
  return src ? chosenLabel(src) : dc.followed?.choice ?? '';
}
export const followersOf = (s, dc) => s.followed.filter((f) => f.followed?.memoryId && f.followed.memoryId === dc.decisionMemoryId);
// FEED: the questions one rule rewrote, with each changed line as [first draft, what the person saw].
export const rewrittenBy = (s, rule) => s.cards.filter((c) => c.attempts.length > 1 && c.state !== 'held' && c.rulesFound.some((r) => r.id === rule.id));
export function changedLines(dc) {
  const a = dc.attempts[0].card, b = dc.card, out = [];
  const add = (x, y) => { if (x !== y && y !== undefined) out.push([x, y]); };
  add(a.situation, b.situation);
  a.options.forEach((o, i) => { add(o.label, b.options[i]?.label); add(o.consequence, b.options[i]?.consequence); });
  add(a.recommendation.reason, b.recommendation.reason);
  add(a.blockedIfLate, b.blockedIfLate);
  return out;
}

// ---- One click handler. ui holds what only the screen knows: the page, what is open on each page, picks and results.
export function start({ openCard, draw }) {
  const fresh = () => ({ open: {}, pick: {}, words: {}, other: {}, reading: {}, reports: {}, replays: {}, copied: '', doing: '' });
  const ui = { page: 'inbox', pane: 'list', error: '', offline: '', ...fresh() };
  const fromUrl = () => {
    ui.page = pageOf(location.pathname);
    const key = decodeURIComponent(location.hash.slice(1));
    if (key) ui.open[ui.page] = key;
    ui.pane = key ? 'read' : 'list';
  };
  fromUrl();
  const root = document.getElementById('app');
  let data = null, seen = '', told = '', busy = false;

  let drawn = 0;
  const redraw = async () => {
    const id = await openCard(data, ui), shown = data, turn = ++drawn;
    // The steps of "why" are read back from memory, which can take a second or two. The card does not wait for them.
    const why = id ? api(`/api/cards/${id}/why`).catch(() => null) : null;
    shown.why = why && await Promise.race([why, new Promise((done) => setTimeout(done, 200, 'reading'))]);
    draw(shown, ui);
    if (shown.why === 'reading') why.then((w) => { shown.why = w; if (turn === drawn && data === shown) draw(shown, ui); });
    // Opening a question is part of the record (how long it waited), once it is really on the screen.
    const dc = id && (ui.pane === 'read' || !phone()) ? data.state.cards.find((c) => c.card.id === id) : null;
    if (dc?.state === 'shown' && !dc.openedAt) { dc.openedAt = 'sent'; api(`/api/cards/${id}/open`, {}).catch(() => {}); }
  };
  const load = async () => {
    const [state, numbers] = await Promise.all([api('/api/state'), api('/api/numbers')]);
    seen = `${state.run}:${state.ledgerRows}:${state.guide?.id ?? ''}`;
    ui.offline = '';
    data = { state, numbers, s: shape(state, numbers), why: null };
    follow(state.guide);
    await redraw();
  };
  // The demo's guide has something new to show: open it, unless the visitor is looking around or in the middle of a sentence.
  const follow = (g) => {
    if (!g || g.id === told) return;
    const writing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '') && document.activeElement.value !== document.activeElement.defaultValue;
    if (g.open && ui.page === g.open.page && !writing && !(told === '' && location.hash)) ui.open[ui.page] = g.open.id;
    told = g.id;
  };
  // An answer that settled nothing: the model reads it and drafts the rule while the person watches.
  const answer = async (id, body) => {
    const dc = await api(`/api/cards/${id}/answer`, body);
    if (dc.state !== 'failed' || !data.state.model || body.kind === 'again') return;
    ui.reading[dc.failureId] = true;
    await load();
    await api(`/api/failures/${dc.failureId}/draft`, {}).catch(() => {}); // no draft: the causes are there to pick by hand
    delete ui.reading[dc.failureId];
  };
  const startOver = async (path, doing) => {
    ui.doing = doing; draw(data, ui);
    try { await api(path, {}); Object.assign(ui, fresh(), { page: 'inbox', pane: 'list' }); told = ''; history.replaceState(null, '', PAGES.inbox); } finally { ui.doing = ''; }
  };
  const act = async (fn) => {
    busy = true; root.dataset.busy = ''; ui.error = '';
    try { await fn(); } catch (e) { ui.error = e.message; }
    try { await load(); } catch (e) { ui.offline = e.message; draw(data, ui); }
    busy = false; delete root.dataset.busy;
  };
  const go = (page, key, push) => {
    ui.page = page; ui.error = ''; ui.pane = key ? 'read' : 'list';
    if (key) ui.open[page] = key; else ui.came = true;
    history[push ? 'pushState' : 'replaceState'](null, '', PAGES[page] + (key ? `#${encodeURIComponent(key)}` : ''));
    return redraw();
  };
  const val = (id) => document.getElementById(id)?.value ?? '';

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-do]');
    if (!b || b.disabled || !data) return;
    const d = b.dataset;
    if (d.do === 'page') { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); return go(d.page, null, true); }
    if (d.do === 'open') return go(d.page ?? ui.page, d.id, phone() || !!d.page);
    if (d.do === 'back') return go(ui.page, null, true);
    if (d.do === 'cause') { ui.pick[d.id] = d.cause; return draw(data, ui); }
    if (d.do === 'other-cause') { ui.other[d.id] = !ui.other[d.id]; return draw(data, ui); }
    if (d.do === 'copy') return navigator.clipboard?.writeText(d.text).then(() => { ui.copied = d.id; draw(data, ui); setTimeout(() => { ui.copied = ''; draw(data, ui); }, 1600); }, () => {});
    if (busy) return; // a second tap while the first one is being saved
    switch (d.do) {
      case 'answer': return act(() => answer(d.id, { kind: 'option', optionId: d.option }));
      case 'dont-know': return act(() => answer(d.id, { kind: 'dont_know' }));
      case 'again': return act(() => answer(d.id, { kind: 'again' }));
      case 'reply': go('inbox', d.id, phone()); return act(() => answer(d.id, { kind: 'text', text: d.text }));
      case 'write': { const t = val(`t-${d.id}`); return t.trim() ? act(() => answer(d.id, { kind: 'text', text: t })) : document.getElementById(`t-${d.id}`)?.focus(); }
      case 'make-rule': { const words = val(`w-${d.id}`).split(','); return act(async () => { await api(`/api/failures/${d.id}/cause`, { cause: ui.pick[d.id], words }); delete ui.other[d.id]; }); }
      case 'approve-rule': return act(() => api(`/api/rules/${d.id}/approve`, { text: val(`r-${d.id}`) }));
      case 'save-note': {
        const fact = val('note-text'), phrases = val('note-words').split(',').map((w) => w.trim()).filter(Boolean), empty = !fact.trim() ? 'note-text' : phrases.length ? '' : 'note-words';
        if (empty) return document.getElementById(empty)?.focus();
        return act(async () => { const { memoryId } = await api('/api/private', { fact, phrases }); ui.open.memory = memoryId; history.replaceState(null, '', `${PAGES.memory}#${encodeURIComponent(memoryId)}`); });
      }
      case 'approve': return act(() => api(`/api/actions/${d.id}/approve`, {}));
      case 'reject': return act(() => api(`/api/actions/${d.id}/reject`, {}));
      case 'takeover': return act(() => api(`/api/requests/${d.id}/takeover`, { by: d.by }));
      case 'next-time': return act(() => api(`/api/cards/${d.id}/next-time`, { on: d.on === '1' }));
      case 'report': return act(async () => { ui.reports[d.id] = await api(`/api/cards/${d.id}/report`, {}); });
      case 'replay': return act(async () => { ui.replays[d.id] = await api(`/api/cards/${d.id}/replay`); });
      case 'next': return act(() => api('/api/demo/next', {}));
      case 'restart': return act(() => startOver('/api/reset', 'Starting over'));
      case 'week': return act(() => startOver('/api/demo/week', 'Filling in a week of questions'));
    }
  });
  document.addEventListener('keydown', (e) => {
    const send = e.key === 'Enter' && !e.isComposing && e.target.dataset?.send;
    if (send) { e.preventDefault(); document.getElementById(send)?.click(); }
  });
  addEventListener('popstate', () => { fromUrl(); if (data) redraw(); });
  document.addEventListener('visibilitychange', () => { ui.came ||= !document.hidden; });
  matchMedia('(max-width: 900px)').addEventListener('change', () => { if (data) redraw(); });

  // Agents ask while the page is open: look for new records and draw only when there are some.
  const poll = async () => {
    if (!busy && document.visibilityState === 'visible') {
      try {
        const v = await api('/api/version');
        if (!busy && (`${v.run}:${v.rows}:${v.guide ?? ''}` !== seen || ui.offline)) await load();
      } catch (e) { if (data && ui.offline !== e.message) { ui.offline = e.message; draw(data, ui); } }
    }
    setTimeout(poll, 1200);
  };
  load().catch((e) => { document.getElementById('read').innerHTML = `<div class="page"><p class="err" role="alert">${esc(e.message)}</p></div>`; }).finally(poll);
}
