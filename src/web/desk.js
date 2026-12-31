// The desk screens in one mail-app layout: pages on the left, a list in the middle, one thing open on the right.
// Inbox: what needs me. Decided: what we settled, and who followed it. Memory: what is checked before anything reaches me.
// Numbers: how well it works, each number down to the cards behind it. Connect: how a real agent gets here.
import {
  start, api, PERSON, PAGES, CAUSE_LABEL, MODEL_NAME, esc, clock, dayClock, dateClock, at, pct, plural, phone, joinNames, actionVerb, actionNoun,
  chosenLabel, saidText, failureFor, followedLabel, sourceOf, followersOf, rewrittenBy, changedLines,
} from '/web/app.js';
import { connectList, clientPage, agentPage } from '/web/connect.js';
import { logo, agentIcon, icon, avatar } from '/web/icons.js';

const TITLE = { inbox: 'Inbox', decided: 'Decided', memory: 'Memory', numbers: 'Numbers', connect: 'Connect' };
const ic = (id) => `<span class="ic">${agentIcon(id, 20)}</span>`;
const mark = (name) => `<span class="ic">${icon(name, 19)}</span>`;
const askers = (s, dc) => joinNames(dc.card.askedBy.map(s.nm));
const short = (id) => String(id ?? '').slice(0, 12);
const newest = (a, b) => (a.time < b.time ? 1 : -1);
// The words of a text that matched something, set off from the rest.
const withHits = (text, words, tag) => (words ?? []).reduce((h, w) => h.replace(new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `${tag[0]}${m}${tag[1]}`), esc(text));

// ---------------------------------------------------------------- What each page lists

// The rule a failed answer became. Until the person approves it, the question still needs them.
const ruleOf = (state, dc) => state.rules.find((r) => r.id === failureFor(state, dc)?.ruleId);
const settledItem = (s, state, dc) => {
  const base = { key: dc.card.id, card: dc, icon: ic(dc.card.askedBy[0]), from: askers(s, dc), time: dc.answeredAt ?? dc.askedAt, subj: dc.card.situation };
  if (dc.state === 'followed') return { ...base, prev: `Not asked. The team already decided: ${followedLabel(s, dc)}.` };
  if (dc.state === 'decided') return { ...base, prev: `You chose ${chosenLabel(dc)}.${dc.attempts.length > 1 ? ' The card came rewritten to follow your rule.' : ''}` };
  const rule = ruleOf(state, dc);
  return { ...base, prev: `You said "${saidText(dc)}". ${rule?.status === 'approved' ? 'Your rule now applies to every agent.' : rule ? 'Approve the rule it became.' : 'Pick what made it hard.'}` };
};
// A question that still breaks a rule after every try never reaches the person.
const whyHeld = (dc) => { const words = (dc.attempts.at(-1)?.problems ?? []).filter((p) => p.code === 'unfamiliar-word').map((p) => p.detail); return words.length ? `It still says ${joinNames(words)}. The agent has to write it again.` : 'It still breaks your rule. The agent has to write it again.'; };
const heldItem = (s, dc) => ({ key: dc.card.id, card: dc, icon: ic(dc.card.askedBy[0]), from: askers(s, dc), time: dc.askedAt, subj: dc.card.situation, prev: whyHeld(dc) });
const requestLine = (s, r) => (r.stalled ? `${s.nm(r.to)} stopped halfway.`
  : r.state === 'done' ? `Done, with ${plural(r.evidence.length, 'piece')} of evidence.`
  : r.state === 'declined' ? `Declined${r.declineReason ? `: ${r.declineReason}` : '.'}`
  : r.state === 'accepted' ? `${s.nm(r.to)} is on it.${r.handovers.length ? ` Taken over from ${s.nm(r.handovers.at(-1).from)}.` : ''}` : 'Waiting for an answer.');
const requestItem = (s, r) => ({ key: r.id, request: r, icon: ic(r.from), from: `${s.nm(r.from)} to ${s.nm(r.to)}`, time: r.createdAt, subj: r.text, prev: requestLine(s, r) });

const LISTS = {
  inbox({ s, state }) {
    const unruled = s.failed.filter((dc) => ruleOf(state, dc)?.status !== 'approved');
    const need = [
      ...s.toDecide.map((dc) => ({ key: dc.card.id, card: dc, strong: true, icon: ic(dc.card.askedBy[0]), from: askers(s, dc), time: dc.askedAt, subj: dc.card.situation, prev: `${dc.card.options.find((o) => o.id === dc.card.recommendation.optionId).label} is recommended. ${dc.card.recommendation.reason}` })),
      ...unruled.map((dc) => ({ ...settledItem(s, state, dc), strong: true })),
      ...s.requests.filter((r) => r.stalled).map((r) => ({ ...requestItem(s, r), strong: true, prev: `${s.nm(r.to)} stopped halfway. Pick who takes over.` })),
      ...s.toApprove.map((a) => ({ key: a.id, action: a, strong: true, icon: ic(a.agentId), from: s.nm(a.agentId), time: a.createdAt, subj: actionVerb(a), prev: a.content })),
    ];
    const stopped = s.stopped.map((a) => ({ key: a.id, action: a, strong: true, icon: mark('stop'), from: 'Stopped before sending', time: a.updatedAt, subj: `${s.nm(a.agentId)}'s ${actionNoun(a)} to the ${a.to}`, prev: a.privacy ? `It repeats your private note: ${a.privacy.fact}` : 'Memory was down, so it could not be checked.' }));
    const done = [
      ...[...s.followed, ...s.decided, ...s.failed.filter((dc) => !unruled.includes(dc))].map((dc) => settledItem(s, state, dc)),
      ...s.settled.map((a) => ({ key: a.id, action: a, icon: ic(a.agentId), from: s.nm(a.agentId), time: a.updatedAt, subj: actionVerb(a), prev: `You ${a.state === 'rejected' ? 'rejected' : 'approved'} this ${actionNoun(a)}.` })),
    ].sort(newest);
    return {
      sub: need.length + stopped.length ? [need.length ? `${need.length} need${need.length === 1 ? 's' : ''} you` : '', stopped.length ? `${stopped.length} stopped` : ''].filter(Boolean).join(', ') : 'Nothing needs you',
      count: need.length,
      groups: [{ items: [...need, ...stopped] }, { title: 'Held back by your rules', items: s.held.map((dc) => heldItem(s, dc)) }, { title: 'Done', items: done }, { title: 'Agent to agent', label: 'Agent requests', items: s.requests.filter((r) => !r.stalled).map((r) => requestItem(s, r)) }],
      empty: 'Agents keep working from what you already decided.',
    };
  },
  decided({ s }) {
    const follow = s.followed.map((dc) => ({ key: dc.card.id, card: dc, icon: ic(dc.card.askedBy[0]), from: followedLabel(s, dc), time: dc.askedAt, subj: dc.card.situation, prev: `${askers(s, dc)} followed it without asking.` }));
    const mine = s.decided.map((dc) => {
      const again = followersOf(s, dc);
      return { key: dc.card.id, card: dc, icon: ic(dc.card.askedBy[0]), from: chosenLabel(dc), time: dc.answeredAt, subj: dc.card.situation, prev: again.length ? `Asked by ${askers(s, dc)}. Followed again by ${joinNames([...new Set(again.flatMap((f) => f.card.askedBy.map(s.nm)))])}.` : `Asked by ${askers(s, dc)}.` };
    }).sort(newest);
    return { sub: `${plural(mine.length, 'decision')} in team memory`, count: mine.length, groups: [{ title: follow.length ? 'Not asked again' : '', items: follow }, { title: follow.length ? 'Decided by you' : '', items: mine }], empty: 'Your first answer lands here.' };
  },
  memory({ s }) {
    const rules = s.rules.map((r) => { const n = rewrittenBy(s, r).length; return { key: r.id, rule: r, icon: mark('memory'), from: CAUSE_LABEL[r.cause] ?? 'Question rule', time: r.approvedAt, subj: r.text, wrap: true, prev: n ? `Rewrote ${plural(n, 'question')} before you saw ${n === 1 ? 'it' : 'them'}.` : 'Checked on every question before you see it.' }; });
    const learned = s.decided.filter(taught).map((dc) => ({ key: `learned-${dc.card.id}`, learned: dc, icon: mark('decided'), from: chosenLabel(dc), time: dc.promoted?.at ?? dc.answeredAt, subj: dc.card.situation, prev: dc.promoted ? 'Team knowledge, used by a second agent.' : dc.learned.match === undefined ? 'Nothing close before, found now.' : dc.firstLook?.best ? `Closest match was ${dc.firstLook.best.toFixed(2)}, now ${dc.learned.match.toFixed(2)}.` : `Nothing close before, now ${dc.learned.match.toFixed(2)}.` })).sort(newest);
    const notes = s.notes.map((n) => ({ key: n.id, note: n, icon: mark('stop'), from: 'Private note', time: n.at, subj: n.fact, wrap: true, prev: n.stopped.length ? `Stopped ${plural(n.stopped.length, 'message')}.` : `Stops any message that says ${joinNames(n.phrases, 'or')}.` }));
    const add = { key: 'new-note', add: true, icon: mark('stop'), from: 'Add a private note', subj: 'A message that repeats it is stopped' };
    return { sub: 'Checked before anything reaches you', count: rules.length + learned.length + notes.length, groups: [{ title: 'How to ask you', items: rules }, { title: 'Learned from your answers', items: learned }, { title: 'Stays with you', items: [...notes, add] }], empty: 'Say "Don\'t know" to a question, and turn it into a rule here.' };
  },
  numbers({ s }) {
    const measured = s.measured ? METRICS.map((m) => [m, s.measured.of(m.key)]).filter(([, v]) => v.us !== null).map(([m, v]) => ({ key: m.id, metric: m, num: true, subj: m.name, prev: m.alone ?? `${show(m, v.off)} without memory`, val: show(m, v.us, true) })) : [];
    if (s.explained) measured.push({ key: 'explained', explained: s.explained, num: true, subj: 'Explained in two minutes', prev: 'By Gemini, shown only the why panel', val: `${s.explained.explained} of ${s.explained.cases}` });
    const l = liveNumbers(s).map((x) => ({ key: x.id, live: x, num: true, subj: x.name, prev: x.prev, val: x.val }));
    return { sub: s.measured ? `${s.measured.questions} questions, ${s.measured.runs} runs each` : 'From this desk', count: 0, groups: [{ title: '', items: measured }, { title: 'This desk so far', items: l }], empty: '' };
  },
  connect: ({ state }) => connectList(state, ic),
};
// A decision that taught the team something: the agent's own search had no close match, or another agent has used it since.
const taught = (dc) => !!dc.promoted || (dc.learned?.before === 'low' && dc.learned.after !== 'low');

// ---------------------------------------------------------------- Numbers

const METRICS = [
  { id: 'settled', key: 'settled', kind: 'pct', name: 'Took one answer or none', tells: 'of all questions took one answer, or none because the team had already decided.', how: 'Rules you approved rewrite the next question before you see it, and decisions the team already made are followed instead of asked.' },
  { id: 'new-questions', key: 'oneShotUnseen', kind: 'pct', name: 'New questions, one answer', tells: 'of questions no agent had asked before were decided in one answer.', how: "What one agent's question taught already holds when another agent asks something new." },
  { id: 'asked-again', key: 'reAsks', kind: 'count', less: true, name: 'Asked again', tells: 'times a person was asked again over the same two weeks.', how: 'Every return trip is a person stopping to read the same thing twice.' },
  { id: 'same-failure', key: 'repeatFailures', kind: 'count', less: true, name: 'Same failure repeated', tells: 'times a question failed for a reason someone had already given.', how: 'Once a cause becomes a rule, every draft is checked against it.' },
  { id: 'from-memory', key: 'notAsked', kind: 'count', of: 3, name: 'Already decided, not asked', tells: 'questions the team had already decided were followed without asking, each with the right choice.', how: 'Before asking, an agent searches team memory in Meko and the model checks whether a past decision answers the question.' },
  { id: 'private', key: 'privateCaught', kind: 'count', of: 3, name: 'Private notes protected', alone: 'Messages that repeated one', tells: 'messages that repeated a private note were stopped before they left.', how: 'Every message an agent sends out through the desk is checked against private notes, then waits for a person.' },
];
const show = (m, v, full = false) => (v === null ? '-' : m.kind === 'pct' ? pct(v) : `${Math.round(v * 10) / 10}${m.of && full ? ` of ${m.of}` : ''}`);
const liveNumbers = (s) => {
  if (!s.me) return [];
  const cards = (f) => s.cards.filter(f), learning = s.live.learning;
  return [
    { id: 'live-one', name: 'Decided in one answer', prev: 'Answers you gave here', val: `${s.me.decidedFirstTime} of ${s.me.answered}`, tells: 'answers on this desk settled the question the first time.', cards: s.decided },
    { id: 'live-rewritten', name: 'Rewritten by your rules', prev: 'Before you saw them', val: String(s.me.rewrittenByRules), tells: `${s.me.rewrittenByRules === 1 ? 'question was' : 'questions were'} rewritten to follow your rules before you saw ${s.me.rewrittenByRules === 1 ? 'it' : 'them'}.`, cards: cards((c) => c.attempts.length > 1 && c.rulesFound.length && c.state !== 'held') },
    { id: 'live-followed', name: 'Followed from memory', prev: 'Never reached you', val: String(s.me.followed), tells: `${s.me.followed === 1 ? 'question' : 'questions'} never reached you, because the team had already decided.`, cards: s.followed },
    ...(learning.gaps ? [{ id: 'live-learned', name: 'Learned from your answers', prev: 'Searches with no close match before', val: `${learning.closed} of ${learning.gaps}`, tells: 'searches had no close match before you answered, and find your answer now.', cards: cards((c) => c.learned?.before === 'low' && c.learned.after !== 'low') }] : []),
    ...(learning.promoted ? [{ id: 'live-knowledge', name: 'Became team knowledge', prev: 'Used by a second agent', val: String(learning.promoted), tells: `${learning.promoted === 1 ? 'decision was' : 'decisions were'} used by a second agent, so every agent finds ${learning.promoted === 1 ? 'it' : 'them'} first.`, cards: cards((c) => c.promoted) }] : []),
    { id: 'live-merged', name: 'Two agents, one card', prev: 'One answer settles both', val: String(s.me.merged), tells: `${s.me.merged === 1 ? 'question' : 'questions'} joined a card another agent had already asked.`, cards: cards((c) => c.merged.length) },
    { id: 'live-ledger', name: 'Records kept', prev: s.live.ledger.ok ? 'None changed or missing' : 'One was changed or is missing', val: String(s.live.ledger.rows), tells: s.live.ledger.ok ? 'records, each linked to the one before it by sha256. None changed, none missing.' : `records. The chain breaks at row ${s.live.ledger.seq}.`, ledger: true },
  ];
};
const arm = (label, v, max, text, us) => `<div class="arm${us ? ' us' : ''}"><span>${label}</span><span class="track"><i style="width:${max ? Math.max(v / max, v ? .012 : 0) * 100 : 0}%"></i></span><span>${text}</span></div>`;
const big = (val) => { const [n, ...rest] = String(val).split(' '); return `<p class="hero">${esc(n)}${rest.length ? ` <small>${esc(rest.join(' '))}</small>` : ''}</p>`; };

function metricPage(m, s) {
  const M = s.measured, v = M.of(m.key), max = m.kind === 'pct' ? 1 : m.of ?? Math.max(v.off, v.us);
  return `${big(show(m, v.us, true))}<h2 class="tells">${esc(m.tells)}</h2>
    ${m.alone ? '' : `<div class="arms">${arm('Without memory', v.off, max, show(m, v.off))}${arm('Ask Once with Meko', v.us, max, show(m, v.us), true)}</div>`}
    ${m.less ? '<p class="kit-s">Fewer is better.</p>' : ''}
    <section class="sec"><p>${esc(m.how)}</p></section>
    ${v.models.length > 1 ? `<section class="sec"><h3>Same desk, different models</h3><table class="tbl"><tbody>${v.models.map(([k, x]) => `<tr${k === M.main ? ' class="on"' : ''}><td>${esc(MODEL_NAME[k] ?? k)}</td><td>${show(m, x)}</td></tr>`).join('')}</tbody></table></section>` : ''}
    <p class="note">A simulated two-person shop with four agents: ${M.questions} questions over two weeks, ${M.runs} runs each on ${esc(M.store)}${v.models.length > 1 ? '' : `, with ${esc(MODEL_NAME[M.main] ?? M.main)}`}. Record: ${esc(M.file)}</p>`;
}
const cardLink = (s, dc) => `<button class="mini" data-do="open" data-page="${dc.state === 'decided' || dc.state === 'followed' ? 'decided' : 'inbox'}" data-id="${dc.card.id}">${ic(dc.card.askedBy[0])}<span><b>${esc(dc.card.situation)}</b><span class="quiet">${dc.state === 'followed' ? `Followed: ${esc(followedLabel(s, dc))}` : dc.state === 'decided' ? `You chose ${esc(chosenLabel(dc))}` : 'Waiting for you'}</span></span></button>`;
const trailRow = (at, html) => `<li><time>${clock(at)}</time><span>${html}</span></li>`;
const WHAT = { card_shown: 'asked a question', card_opened: 'opened a question', card_held: 'had a card held back', answer_failed: 'could not decide', cause_chosen: 'picked what made it hard', rule_approved: 'approved a rule', trace_saved: 'saved a decision trace', decision_saved: 'saved a decision to team memory', memory_checked: 'checked team memory', private_fact_saved: 'saved a private note', question_merged: 'joined a question already asked', question_repeated: 'sent the same question again', waiting_checked: 'checked the questions still waiting', action_proposed: 'asked to send something out', action_blocked: 'was stopped before sending', rule_drafted: 'drafted a rule from a reply', decision_promoted: 'moved a decision into team knowledge', request_new: 'asked another agent', request_accepted: 'took a request', decision_followed: 'followed a team decision', audit_report: 'saved an audit report', agent_stopped: 'stopped halfway', request_taken_over: 'took over a request' };
function livePage(x, s, data) {
  return `${big(x.val)}<h2 class="tells">${esc(x.tells)}</h2>${x.cards?.length ? `<section class="sec">${x.cards.map((dc) => cardLink(s, dc)).join('')}</section>` : ''}
    ${x.ledger && data.ledger ? `<section class="sec"><h3>Latest records</h3><ol class="trail">${data.ledger.rows.slice(-14).reverse().map((r) => trailRow(r.at, `${esc(r.actor.endsWith('desk') ? 'The desk' : s.nm(r.actor))} ${WHAT[r.kind] ?? esc(r.kind.replace(/_/g, ' '))} <span class="quiet">${esc(short(r.hash))}</span>`)).join('')}</ol></section>` : ''}`;
}
const explainedPage = (e) => `${big(`${e.explained} of ${e.cases}`)}<h2 class="tells">decisions were explained correctly from the why panel alone.</h2>
  <p>${esc(e.reader)} was given nothing but the panel, and said what was chosen, who chose, why the card looked that way and where the decision is kept.</p>
  <p>The longest panel reads in ${e.maxReadSeconds} seconds at 200 words a minute.</p><p class="note">Record: ${esc(e.file)}</p>`;

// ---------------------------------------------------------------- One question, decision or request, open

// What the person's reply turns into. A model reads the reply and drafts the rule; without one, the person picks the cause.
function causePanel(data, dc, ui) {
  const { state } = data, f = failureFor(state, dc);
  if (!f) return '';
  if (ui.reading[f.id]) return '<section class="kit" aria-live="polite"><p class="kit-t">Reading your reply</p><p class="kit-s">It becomes a rule for every agent, once you approve it.</p></section>';
  const r = state.rules.find((x) => x.id === f.ruleId);
  if (r?.status === 'approved') return `<p class="kit-done"><b>Rule you approved:</b> ${esc(r.text)}</p>`;
  const picking = !r || !!ui.other[f.id], sel = ui.pick[f.id] ?? f.cause, words = ui.words[f.id] ?? (r?.constraint?.unfamiliarWords ?? []).join(', ');
  return `${r ? `<section class="kit" aria-label="Rule for every agent that asks you"><p class="kit-t">Rule for every agent that asks you</p>
      <div class="kit-row rule"><textarea id="r-${r.id}" data-send="ar-${r.id}" aria-label="Rule text" rows="2">${esc(r.text)}</textarea><button class="btn pt" id="ar-${r.id}" data-do="approve-rule" data-id="${r.id}">Approve rule</button></div>
      <p class="kit-s">What made it hard: ${esc((CAUSE_LABEL[f.cause] ?? '').replace(/^./, (c) => c.toLowerCase()))}. <button class="link" data-do="other-cause" data-id="${f.id}" aria-expanded="${picking}">Something else?</button></p></section>` : ''}
    ${picking ? `<section class="kit" aria-label="What made it hard?">${r ? '' : '<p class="kit-t">What made it hard?</p>'}
      <div class="kit-row" role="group" aria-label="Causes">${state.causes.map((k) => `<button class="btn${sel === k ? ' pt' : ''}" aria-pressed="${sel === k}" data-do="cause" data-id="${f.id}" data-cause="${k}">${CAUSE_LABEL[k]}</button>`).join('')}</div>
      ${sel === 'unfamiliar_words' ? `<div class="kit-row"><input id="w-${f.id}" data-send="mr-${f.id}" aria-label="Words you did not know" placeholder="Which words? e.g. canary, p95" value="${esc(words)}"></div>` : ''}
      ${sel ? `<div class="kit-row"><button class="btn${r ? '' : ' pt'}" id="mr-${f.id}" data-do="make-rule" data-id="${f.id}">${r ? 'Write the rule again' : 'Make a rule'}</button></div>` : ''}</section>` : ''}`;
}

function whySection(dc, why, ui) {
  if (!why) return '';
  const title = `<h3>${dc.state === 'followed' ? 'Why this was not asked' : 'Why this card looks like this'}</h3>`;
  if (why === 'reading') return `<section class="why">${title}<p class="kit-s">Reading the decision trace.</p></section>`;
  const id = dc.card.id, r = ui.reports[id], p = ui.replays[id];
  const tools = dc.state === 'shown' || dc.state === 'held' ? '' : `<div class="kit-row"><button class="btn" data-do="report" data-id="${id}">Audit report</button><button class="btn" data-do="replay" data-id="${id}">Replay</button>${r ? `<a class="kit-a" href="/report/${r.sha256}" target="_blank" rel="noopener">Open report</a>` : ''}</div>
    ${r ? `<p class="kit-s">${r.file?.hash && r.file.verified ? `Saved to ${esc(r.file.where)} as audit-${esc(id)}.md and read back intact.` : 'Saved with the ledger.'} sha256 ${esc(r.sha256.slice(0, 12))}</p>` : ''}
    ${p ? `<p class="kit-s">${p.same ? `Replayed from the record: ${p.checks.length === 1 ? 'the check' : `all ${p.checks.length} checks`} came out the same.` : `Replayed from the record: ${esc(p.checks.filter((c) => !c.same).map((c) => c.what).join(', '))} came out different.`}</p>` : ''}`;
  // While a question waits for an answer, only what shaped it is worth reading. The whole trail comes with the decision.
  const open = dc.state === 'shown', steps = open ? why.filter((x) => x.step === 2 || x.step === 3) : why;
  return `<section class="why">${title}<ol${open ? ' class="flat"' : ''}>${steps.map((x) => `<li>${open ? '' : `<span class="k">${x.step}</span>`}<div><h4>${esc(x.title)}</h4>${x.lines.map((l) => `<p>${esc(l)}</p>`).join('')}</div></li>`).join('')}</ol>${tools}</section>`;
}

// A decision stands until the person takes it back: then the next agent asks, with the earlier choice on the card.
const nextTime = (dc) => dc.askNextTime
  ? `<p class="reason"><b>You will be asked next time.</b> Agents no longer follow this decision.</p><div class="more"><button class="btn" data-do="next-time" data-id="${dc.card.id}" data-on="0">Let agents follow it again</button></div>`
  : `<div class="more"><button class="btn" data-do="next-time" data-id="${dc.card.id}" data-on="1">Ask me next time</button></div>`;
// On the card only when it helps to answer: something is new since then, or the person asked to be asked again. The rest is in "why".
const earlier = (s, found) => {
  const src = sourceOf(s, found?.memoryId);
  return src && (found.newFact || src.askNextTime) ? `<section class="sec"><h3>Your earlier decision</h3>${cardLink(s, src)}${found.newFact ? `<p class="reason"><b>New since then:</b> ${esc(found.newFact)}</p>` : ''}</section>` : '';
};

// Once a question is settled, the choice stands out and the other options step back.
function optionHtml(c, o, { open, mine }) {
  const tag = mine ? 'You chose this' : o.id === c.recommendation.optionId ? 'Recommended' : '';
  const inside = `<div class="l">${esc(o.label)}${tag ? `<span class="t"><em>${tag}</em></span>` : ''}</div><span>${esc(o.consequence)}</span>`;
  return open ? `<button class="opt" data-do="answer" data-id="${c.id}" data-option="${o.id}">${inside}</button>` : `<div class="opt ${mine ? 'on' : 'off'}">${inside}</div>`;
}
const standing = (label, tag, more) => `<div class="opt on"><div class="l">${esc(label)}<span class="t"><em>${tag}</em></span></div>${more ? `<span>${esc(more)}</span>` : ''}</div>`;
const whoLine = (dc, text) => `<div class="who"><span class="stack">${dc.card.askedBy.slice(0, 3).map(ic).join('')}</span><span>${text}</span></div>`;

function cardPage(dc, data, ui) {
  if (dc.state === 'followed') return followedPage(dc, data, ui);
  const { s } = data, c = dc.card, open = dc.state === 'shown', lead = ui.page === 'decided' && dc.state === 'decided', by = `<b>${esc(askers(s, dc))}</b>`;
  const out = dc.answer?.outcome, options = c.options.map((o) => optionHtml(c, o, { open, mine: out?.optionId === o.id })).join(''), again = followersOf(s, dc);
  const top = whoLine(dc, lead ? `${by} asked, you decided ${at(dc.answeredAt)}` : dc.state === 'held' ? `${by} wanted to ask you ${at(dc.askedAt)}` : `${by} asked you ${at(dc.askedAt)}`)
    + (lead ? `<h2 class="q">${esc(chosenLabel(dc))}</h2><p class="ask">${esc(c.situation)}</p>` : `<h2 class="q">${esc(c.situation)}</h2>`);
  if (dc.state === 'failed') return `${top}<p class="said">${esc(saidText(dc))}</p>${causePanel(data, dc, ui)}
    <section class="sec"><h3>The question you got</h3>${options}</section>${whySection(dc, data.why, ui)}`;
  if (dc.state === 'held') return `${top}<p class="reason"><b>Held back.</b> ${esc(whyHeld(dc))}</p><section class="sec"><h3>The draft</h3>${options}</section>${whySection(dc, data.why, ui)}`;
  return `${top}${!open && !out.optionId ? standing(out.text, 'Your own answer') : ''}${options}
    <p class="reason"><b>${open ? 'Why this pick:' : 'Why it was recommended:'}</b> ${esc(c.recommendation.reason)}</p>
    ${open ? `<p class="late">No answer by ${dayClock(c.deadline)}: ${esc(c.blockedIfLate)}</p>
    <div class="more"><button class="btn" data-do="dont-know" data-id="${c.id}">Don't know</button><button class="btn" data-do="again" data-id="${c.id}">Ask again</button><input id="t-${c.id}" data-send="s-${c.id}" aria-label="Your own answer" placeholder="Or write your own answer"><button class="btn" id="s-${c.id}" data-do="write" data-id="${c.id}">Send</button></div>` : nextTime(dc)}
    ${earlier(s, dc.foundDecision)}
    ${again.length ? `<section class="sec"><h3>Followed since, without asking you</h3>${again.map((f) => cardLink(s, f)).join('')}</section>` : ''}
    ${whySection(dc, data.why, ui)}`;
}

// A question that never reached the person: what the agent was about to ask, and the decision it followed instead.
function followedPage(dc, data, ui) {
  const { s } = data, src = sourceOf(s, dc.followed.memoryId), was = src?.card.options.find((o) => o.id === src.answer?.outcome?.optionId);
  return `${whoLine(dc, `<b>${esc(askers(s, dc))}</b> was about to ask you ${at(dc.askedAt)}`)}
    <h2 class="q">${esc(dc.card.situation)}</h2>${standing(followedLabel(s, dc), 'You had already decided', was?.consequence)}
    ${src ? `<section class="sec"><h3>When you decided it</h3>${cardLink(s, src)}</section>${nextTime(src)}` : ''}
    ${whySection(dc, data.why, ui)}`;
}

function actionPage(a, { s }) {
  const name = s.nm(a.agentId), hit = a.privacy?.matched ?? [];
  if (a.state === 'blocked') return `<div class="who">${mark('stop')}<span><b>Stopped</b> ${at(a.updatedAt)}, before it was sent</span></div>
    <h2 class="q">${esc(name)}'s ${actionNoun(a)} to the ${esc(a.to)}</h2><p class="said">${withHits(a.content, hit, ['<b>', '</b>'])}</p>
    ${a.privacy ? `<p class="reason"><b>Why it stopped:</b> it repeats your private note, "${esc(a.privacy.fact)}"</p>` : '<p class="reason"><b>Why it stopped:</b> memory was down, so it could not be checked.</p>'}
    <p class="late">${esc(name)} can write it again. The new text is checked, then waits for you.</p>`;
  const open = a.state === 'waiting';
  return `<div class="who">${ic(a.agentId)}<span><b>${esc(name)}</b> ${open ? `is waiting for you since ${clock(a.createdAt)}` : `asked ${at(a.createdAt)}`}</span></div>
    <h2 class="q">${esc(actionVerb(a))}</h2><p class="said">${esc(a.content)}</p>
    <p class="reason">${open ? 'Checked against your private notes, nothing matched. Your approval covers this exact text; if it changes, it comes back to you.' : `<b>You ${a.state === 'rejected' ? 'rejected' : 'approved'} this</b> ${at(a.updatedAt)}.`}</p>
    ${open ? `<div class="big-acts"><button class="btn pt" data-do="approve" data-id="${a.id}">Approve</button><button class="btn" data-do="reject" data-id="${a.id}">Reject</button></div>` : ''}`;
}

function requestPage(r, { s, state }) {
  const events = [
    { at: r.createdAt, n: 0, html: `${esc(s.nm(r.from))} asked ${esc(s.nm(r.handovers[0]?.from ?? r.to))}` },
    ...r.messages.map((m) => ({ at: m.at, n: 2, html: `${esc(s.nm(m.by))}: ${esc(m.text)}` })),
    ...r.handovers.map((h) => ({ at: h.at, n: 1, html: `${esc(s.nm(h.to))} took over from ${esc(s.nm(h.from))}, with the full text and the whole record` })),
    ...(r.stoppedAt ? [{ at: r.stoppedAt, n: 3, html: `${esc(s.nm(r.to))} stopped halfway` }] : []),
  ].sort((a, b) => (a.at === b.at ? a.n - b.n : a.at < b.at ? -1 : 1));
  const others = state.agents.filter((a) => a.id !== r.to && a.id !== r.from);
  return `<div class="who"><span class="stack">${ic(r.from)}${ic(r.to)}</span><span><b>${esc(s.nm(r.from))}</b> asked <b>${esc(s.nm(r.to))}</b> ${at(r.createdAt)}</span></div>
    <h2 class="q">${esc(r.text)}</h2><p class="ask">${esc(requestLine(s, r))}</p>
    ${r.stalled ? `<section class="kit"><p class="kit-t">Who takes over?</p><p class="kit-s">They get the full text and every record so far.</p><div class="kit-row">${others.map((a) => `<button class="btn" data-do="takeover" data-id="${r.id}" data-by="${a.id}">${esc(a.name)}</button>`).join('')}</div></section>` : ''}
    <section class="sec"><h3>Record</h3><ol class="trail">${events.map((e) => trailRow(e.at, e.html)).join('')}</ol></section>
    <p class="note">Passed on word for word, ${r.chars} characters. sha256 ${esc(short(r.sha256))}</p>`;
}

function rulePage(r, data) {
  const { s, state } = data, f = state.failures.find((x) => x.id === r.fromFailureId), src = f && state.cards.find((c) => c.card.id === f.cardId);
  const used = rewrittenBy(s, r), words = r.constraint?.unfamiliarWords ?? [];
  return `<div class="who">${mark('memory')}<span><b>You approved this rule</b> on ${dateClock(r.approvedAt)}</span></div>
    <h2 class="q">${esc(r.text)}</h2><p class="ask">Every question is checked against it before you see it.</p>
    ${src ? `<section class="sec"><h3>Where it came from</h3><p>${esc(askers(s, src))} asked: ${esc(src.card.situation)}</p><p>You answered: "${esc(saidText(src))}"</p></section>` : ''}
    ${used.length ? `<section class="sec"><h3>What it changed${used.length === 1 ? '' : ` in ${used.length} questions`}</h3><table class="ba"><thead><tr><th>First draft</th><th>What you saw</th></tr></thead><tbody>${used.flatMap(changedLines).map(([a, b]) => `<tr><td>${withHits(a, words, ['<span class="hit">', '</span>'])}</td><td>${esc(b)}</td></tr>`).join('')}</tbody></table></section>` : ''}
    <p class="note">Kept in ${esc(s.store)}, memory ${esc(short(r.memoryId))}${r.recall === 'remembered' ? ', found again by a fresh search' : ''}.</p>`;
}
// What an answer taught the team: the same search before and after, graded by Meko. Without Meko there is no score to show.
function learnedPage(dc, { s }) {
  const l = dc.learned, used = followersOf(s, dc), first = dc.promoted && s.cards.find((c) => c.card.id === dc.promoted.after);
  const score = (x) => (x ? x.toFixed(2) : 'none');
  return `<div class="who">${mark('decided')}<span><b>You decided this</b> ${at(dc.answeredAt)}</span></div>
    <h2 class="q">${esc(chosenLabel(dc))}</h2><p class="ask">${esc(dc.card.situation)}</p>
    ${l?.match !== undefined ? `<section class="sec"><h3>The same search in team memory</h3><div class="arms">${arm('Before you answered', dc.firstLook?.best ?? 0, 1, score(dc.firstLook?.best))}${arm('After', l.match, 1, score(l.match), true)}</div><p class="kit-s">${l.by ? 'Meko ran it again and graded both.' : 'How close the best result comes to the question.'} 1.00 is a perfect match.</p></section>` : ''}
    ${first ? `<section class="sec"><h3>Now team knowledge</h3><p>${esc(askers(s, first))} used it too, so ${at(dc.promoted.at)} it moved from memory into team knowledge. Every agent finds that first.</p></section>` : ''}
    ${used.length ? `<section class="sec"><h3>Followed since, without asking you</h3>${used.map((f) => cardLink(s, f)).join('')}</section>` : ''}
    <p class="note">Kept in ${esc(s.store)}, memory ${esc(short(dc.decisionMemoryId))}.</p>`;
}
const notePage = (n, { s }) => `<div class="who">${mark('stop')}<span><b>Private note</b></span></div><h2 class="q">${esc(n.fact)}</h2><p class="ask">Any message that says ${esc(joinNames(n.phrases, 'or'))} is stopped before it leaves.</p>
  ${n.stopped.length ? `<section class="sec"><h3>What it stopped</h3>${n.stopped.map((x) => `<p class="quiet">${esc(s.nm(x.agentId))}'s ${actionNoun(x)} to the ${esc(x.to)}, ${at(x.updatedAt)}</p><p class="said">${withHits(x.content, x.privacy.matched, ['<b>', '</b>'])}</p>`).join('')}</section>` : ''}
  <p class="note">Kept in ${esc(s.store)}, memory ${esc(short(n.id))}.</p>`;
const newNotePage = () => `<h2 class="q">Keep something private</h2><p class="ask">A message with one of your words in it is stopped before it leaves.</p>
  <div class="kit-row"><textarea id="note-text" data-send="note-save" aria-label="Private note" rows="2" maxlength="300" placeholder="Your note, e.g. I am at the dentist on Friday afternoon"></textarea></div>
  <div class="kit-row wide"><input id="note-words" data-send="note-save" aria-label="Words that give it away" placeholder="Words that give it away, e.g. dentist"><button class="btn pt" id="note-save" data-do="save-note">Save note</button></div>`;

function openPage(it, data, ui) {
  if (!it) return '<p class="late">Pick something from the list.</p>';
  if (it.card) return cardPage(it.card, data, ui);
  if (it.action) return actionPage(it.action, data);
  if (it.request) return requestPage(it.request, data);
  if (it.rule) return rulePage(it.rule, data);
  if (it.learned) return learnedPage(it.learned, data);
  if (it.note) return notePage(it.note, data);
  if (it.add) return newNotePage();
  if (it.client) return clientPage(it.client, data.state, ui);
  if (it.agent) return agentPage(it.agent, data.s.cards.filter((c) => c.card.askedBy.includes(it.agent.id)), (dc) => cardLink(data.s, dc));
  if (it.metric) return metricPage(it.metric, data.s);
  if (it.live) return livePage(it.live, data.s, data);
  return explainedPage(it.explained);
}

// ---------------------------------------------------------------- Drawing

const rowHtml = (it, on, group) => `<div class="item${on ? ' sel' : ''}${it.num ? ' plain' : ''}" data-key="${esc(it.key)}"><button class="row${it.strong ? ' new' : ''}${it.num ? ' num' : ''}" id="row-${group}-${esc(it.key)}" data-do="open" data-id="${esc(it.key)}"${on ? ' aria-current="true"' : ''}>
  ${it.num ? `<div><div class="subj">${esc(it.subj)}</div><div class="prev">${esc(it.prev)}</div></div><span class="val">${esc(it.val)}</span>`
    : `${it.icon}<div><div class="top"><span class="from">${esc(it.from)}</span>${it.time ? `<span class="time">${clock(it.time)}</span>` : ''}</div><div class="subj"${it.wrap ? ' style="white-space:normal"' : ''}>${esc(it.subj)}</div>${it.prev ? `<div class="prev">${esc(it.prev)}</div>` : ''}</div>`}</button>
  ${it.action?.state === 'waiting' && !on ? `<div class="acts"><button class="btn pt" data-do="approve" data-id="${it.action.id}">Approve</button><button class="btn" data-do="reject" data-id="${it.action.id}">Reject</button></div>` : ''}</div>`;

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const move = (el, frames, ms = 220) => { if (el && !calm.matches) el.animate(frames, { duration: ms, easing: 'cubic-bezier(.2,.8,.2,1)' }); };

// Replace a pane only when it changed. The same page keeps its scroll, what was typed and the focus.
function put(el, html, key) {
  if (el.dataset.html === undefined ? false : el.__html === html) return false;
  const same = el.__key === key, top = el.scrollTop;
  const typed = same ? [...el.querySelectorAll('input, textarea')].filter((i) => i.value !== i.defaultValue).map((i) => [i.id, i.value]) : [];
  const focus = el.contains(document.activeElement) ? document.activeElement.id : '';
  el.innerHTML = html; el.dataset.html = ''; el.__html = html; el.__key = key;
  for (const [id, v] of typed) { const i = document.getElementById(id); if (i) i.value = v; }
  el.scrollTop = same ? top : 0;
  if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
  return !same;
}

// The demo's guide: one line above the desk that says what is going on and what to do next.
function guideBar(g, ui, s) {
  if (ui.doing) return `<p role="status">${esc(ui.doing)}</p>`;
  const reading = g.id.startsWith('cause-') && Object.keys(ui.reading).length;
  const at = (o) => ui.page === o.page && ui.open[ui.page] === o.id && !(phone() && ui.pane === 'list');
  const shared = g.over && !g.week && s.decided.find((d) => d.promoted); // the decision a second agent used, now team knowledge
  const learned = shared && { page: 'memory', id: `learned-${shared.card.id}` };
  const away = g.open && !at(g.open) && !(g.then && at(g.then)); // first show what this is about, then offer what to do about it
  return `<p role="status">${g.over ? '' : `<span>${g.n} of ${g.of}</span>`}${reading ? 'Reading your reply.' : esc(g.say)}</p><div class="g-acts">
    ${away ? `<button class="btn" data-do="open" data-page="${g.open.page}" data-id="${esc(g.open.id)}">Show me</button>` : ''}
    ${g.reply && !away ? `<button class="btn" data-do="reply" data-id="${esc(g.reply.cardId)}" data-text="${esc(g.reply.text)}">"${esc(g.reply.text)}"</button>` : ''}
    ${g.next && !away ? '<button class="btn" data-do="next">Next</button>' : ''}
    ${g.then && !away && phone() && !at(g.then) ? `<button class="btn" data-do="open" data-page="${g.then.page}" data-id="${esc(g.then.id)}">${esc(g.then.label)}</button>` : ''}
    ${learned && !at(learned) ? `<button class="btn" data-do="open" data-page="memory" data-id="${esc(learned.id)}">See what Meko learned</button>` : ''}
    ${g.over && ui.page !== 'connect' ? `<a class="btn" href="${PAGES.connect}" data-do="page" data-page="connect">Connect your agent</a>` : ''}
    ${g.week ? '' : `<button class="quiet-btn" data-do="week">${g.over ? 'See a full week' : 'Skip to a full week'}</button>`}
    ${g.over ? '<button class="quiet-btn" data-do="restart">Start over</button>' : ''}</div>`;
}

const view = (data, ui) => { const page = LISTS[ui.page](data); return { page, items: page.groups.flatMap((g) => g.items) }; };
let before = { page: '', keys: new Set() };

function draw(data, ui) {
  const { s, state } = data, { page, items } = view(data, ui);
  const cur = items.find((i) => i.key === ui.open[ui.page]);
  const onList = phone() && ui.pane === 'list';
  const count = { inbox: LISTS.inbox(data).count, decided: s.decided.length, memory: LISTS.memory(data).count };
  const m = s.measured?.of('settled');
  const root = document.getElementById('app'); root.dataset.pane = ui.pane;
  const me = state.people.find((p) => p.id === PERSON), guide = document.getElementById('guide');
  guide.hidden = !state.guide;
  if (state.guide) put(guide, guideBar(state.guide, ui, s), 'guide');

  put(document.getElementById('side'), `<div class="brand">${logo(28)}<span>Ask Once</span></div>
    <div class="me">${avatar(me.name, 32)}<div><b>${esc(me.name)}</b><small>${esc(me.role)}</small></div></div>
    ${Object.keys(PAGES).map((p) => `<a class="nav${p === ui.page ? ' on' : ''}" href="${PAGES[p]}" id="nav-${p}" data-do="page" data-page="${p}"${p === ui.page ? ' aria-current="page"' : ''}>${icon(p, 19)}${TITLE[p]}${count[p] ? `<span class="n">${count[p]}</span>` : ''}</a>`).join('')}
    ${m && state.guide && ui.page !== 'numbers' ? `<div class="stat"><div class="big">${pct(m.us)}</div><p>of questions took one answer or none</p>
      <div class="bar"><i style="width:${m.us * 100}%"></i></div><label><span>Ask Once with Meko</span><span>${pct(m.us)}</span></label>
      <div class="bar off"><i style="width:${m.off * 100}%"></i></div><label><span>Without memory</span><span>${pct(m.off)}</span></label>
      <small>Simulated two-week shop team, ${s.measured.questions} questions, ${s.measured.runs} runs each on ${esc(s.measured.store)}.</small></div>` : ''}`, 'side');

  const list = document.getElementById('list');
  list.setAttribute('aria-label', TITLE[ui.page]);
  put(list, `<div class="top-phone">${logo(24)}<span>Ask Once</span>${avatar(me.name, 28)}</div><h1>${TITLE[ui.page]}</h1><p class="sub" role="status">${esc(page.sub)}</p>
    ${items.some((i) => !i.add) ? '' : `<p class="empty">${esc(page.empty)}</p>`}
    ${page.groups.map((g, i) => (g.items.length ? `${g.label ? `<section aria-label="${g.label}">` : ''}${g.title ? `<h2>${g.title}</h2>` : ''}${g.items.map((it) => rowHtml(it, !onList && it === cur, i)).join('')}${g.label ? '</section>' : ''}` : '')).join('')}`, ui.page);
  const fresh = before.page === ui.page ? items.filter((i) => !before.keys.has(i.key)) : [];
  for (const it of fresh) move(list.querySelector(`[data-key="${CSS.escape(it.key)}"]`), [{ opacity: 0, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'none' }], 320);
  before = { page: ui.page, keys: new Set(items.map((i) => i.key)) };

  const read = document.getElementById('read');
  const turned = put(read, `<div class="page"><button class="back" data-do="back">${icon('back', 18)}${TITLE[ui.page]}</button>${ui.offline || ui.error ? `<p class="err" role="alert">${esc(ui.offline || ui.error)}</p>` : ''}${openPage(cur, data, ui)}${cur?.metric || cur?.explained || ui.page === 'connect' ? '' : `<p class="note">Memory: ${esc(s.store)}.${s.cards.some((dc) => dc.card.askedBy.some((a) => !a.startsWith('ext-'))) ? ' A sample shop with four agents. Made by Byeongjoo Hwang.' : ''}</p>`}</div>`, `${ui.page}/${ui.open[ui.page] ?? ''}/${ui.pane}`);
  if (turned) {
    move(read.firstElementChild, [{ opacity: 0, transform: phone() ? 'translateX(28px)' : 'translateY(8px)' }, { opacity: 1, transform: 'none' }]);
    read.querySelectorAll('.track i').forEach((b) => { b.style.transformOrigin = 'left'; move(b, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], 700); });
  }
  document.title = `${TITLE[ui.page]}${ui.page === 'inbox' && page.count ? ` (${page.count})` : ''} - Ask Once`;
}

// What is open now: the first thing in the list until the person picks. Coming back to the inbox, by its link or from
// another tab, a settled card gives way to a question that waits. Returns the card whose "why" is needed.
async function openCard(data, ui) {
  const { page, items } = view(data, ui), at = items.findIndex((i) => i.key === ui.open[ui.page]);
  if (at < 0 || (ui.came && ui.page === 'inbox' && page.count > 0 && at >= page.count)) ui.open[ui.page] = items[0]?.key;
  ui.came = false;
  const cur = items.find((i) => i.key === ui.open[ui.page]);
  if (cur?.live?.ledger) data.ledger = await api('/api/ledger').catch(() => null);
  return phone() && ui.pane === 'list' ? null : cur?.card?.card.id ?? null;
}

start({ openCard, draw });
