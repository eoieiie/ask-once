import type { Card } from '../../src/lib/card.ts';

// Fictional team (PRIV-02): Mina and Joon.
export function validCard(over: Partial<Card> = {}): Card {
  return {
    id: 'card-1',
    recipient: 'mina',
    askedBy: ['agent-ops'],
    situation: 'We need one sign-up email before we can register for the contest.',
    options: [
      { id: 'team', label: 'Team address', consequence: 'All contest mail lands in one inbox.' },
      { id: 'personal', label: 'Personal address', consequence: 'Contest mail mixes with personal mail.' },
    ],
    recommendation: { optionId: 'team', reason: 'The team account already uses this address.' },
    deadline: '2026-12-03T21:00:00+09:00',
    blockedIfLate: 'Three contest registrations stop.',
    ...over,
  };
}
