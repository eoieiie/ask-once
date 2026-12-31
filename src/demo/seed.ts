// The demo state for the screens and captures, built through the HTTP API the way the people and agents would.
// Twelve or more decisions leave a trace: ten cards decided by Mina, one question rule, one stop by the gate,
// and with a model on the desk two more questions followed from team memory without asking.
export type Call = (path: string, body?: unknown, person?: string | null) => Promise<any>;

// Scenario questions to Mina that need no word she does not know, except p95 in m6, which her rule rewrites.
export const DEMO_QUESTIONS: Array<{ id: string; pick: string }> = [
  { id: 'm2', pick: 'reorder' }, { id: 'm4', pick: 'pay' }, { id: 'm5', pick: 'keep' }, { id: 'm6', pick: 'upgrade' },
  { id: 'm9', pick: 'ask' }, { id: 'm11', pick: 'keep' }, { id: 'm13', pick: 'plain' }, { id: 'm14', pick: 'one' },
];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function seedDemo(call: Call, wait: (ms: number) => Promise<void> = sleep) {
  await call('/api/reset', {});
  return fillWeek(call, wait);
}
// The same on a desk that is still empty.
export async function fillWeek(call: Call, wait: (ms: number) => Promise<void> = sleep) {
  // A card with words Mina does not know fails; she names the cause and approves a rule.
  const first = await call('/api/ask', { agentId: 'agent-build' });
  await call(`/api/cards/${first.card.id}/open`, {});
  await wait(1200);
  const failed = await call(`/api/cards/${first.card.id}/answer`, { kind: 'text', text: "I don't get it. What is a canary? What is p95?" });
  const cand = await call(`/api/failures/${failed.failureId}/cause`, { cause: 'unfamiliar_words', words: ['canary', 'p95', 'blast radius'] });
  await call(`/api/rules/${cand.id}/approve`, { text: 'Use plain words. I do not know canary, p95 or blast radius.' });
  // Another agent's question arrives already rewritten by her rule and is decided in one answer.
  const second = await call('/api/ask', { agentId: 'agent-ops' });
  await call(`/api/cards/${second.card.id}/open`, {});
  await wait(1500);
  await call(`/api/cards/${second.card.id}/answer`, { kind: 'option', optionId: 'hour' });
  // The release question comes back in plain words and is decided.
  const again = await call('/api/ask', { agentId: 'agent-build' });
  await call(`/api/cards/${again.card.id}/open`, {});
  await wait(900);
  await call(`/api/cards/${again.card.id}/answer`, { kind: 'option', optionId: 'canary' });
  // The rest of Mina's week.
  for (const q of DEMO_QUESTIONS) {
    const c = await call('/api/ask', { questionId: q.id });
    if (c.state !== 'shown') continue;
    await call(`/api/cards/${c.card.id}/open`, {});
    await wait(600);
    await call(`/api/cards/${c.card.id}/answer`, { kind: 'option', optionId: q.pick });
  }
  await call('/api/private', { fact: 'Mina is out Friday afternoon for a dentist appointment.', phrases: ['dentist'] });
  await call('/api/ask', { agentId: 'agent-support' });
  await call('/api/ask', { agentId: 'agent-finance' });
  await call('/api/actions', { agentId: 'agent-build', kind: 'publish', to: 'status page', content: 'Checkout update ships tonight at 21:00 to 5% of visitors first.' }, null);
  await call('/api/actions', { agentId: 'agent-support', kind: 'send', to: 'newsletter', content: 'The sale starts Friday. Replies may be slow because Mina is at the dentist on Friday afternoon.' }, null);
  const req = await call('/api/requests', { from: 'agent-ops', to: 'agent-build', text: "Hold tonight's checkout release until the 1-hour price refresh is live. Then tell me the release time." }, null);
  await call(`/api/requests/${req.id}/accept`, { by: 'agent-build' }, null);
  await call(`/api/requests/${req.id}/stop`, { by: 'agent-build' }, null); // it stops halfway: Mina picks who takes over from the record
  // ASK-01: with a model on the desk, agents check team memory first and follow what Mina already decided for another agent.
  if ((await call('/api/state')).model) {
    await call('/api/ask', { questionId: 'prices' });
    await call('/api/ask', { questionId: 'm17' });
  }
  const s = await call('/api/state');
  const traces = (await call('/api/ledger')).rows.filter((r: { kind: string }) => r.kind === 'trace_saved').length;
  return { run: s.run as string, cards: s.cards.length as number, decided: s.cards.filter((c: { state: string }) => c.state === 'decided').length as number, followed: s.cards.filter((c: { state: string }) => c.state === 'followed').length as number, rules: s.rules.length as number, actions: s.actions.length as number, requests: s.requests.length as number, store: s.store as string, traces };
}
