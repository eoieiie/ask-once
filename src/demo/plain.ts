// How the demo's agents say their jargon plainly: whole sentences, because swapping single words reads badly.
// Only the demo uses this. The measured agents swap words (src/desk/agents.ts), so no measured number depends on it.
import { hasWord, type Card, type CardProblem } from '../lib/card.ts';
import { replaceWord, type SimulatedAgent } from '../desk/agents.ts';
import { revise } from '../measure/runner.ts';

export const PLAINLY: Record<string, string> = {
  // Release agent, tonight's checkout page
  'Canary at 5% for one hour': 'Try it on 5% of visitors for one hour',
  'Rollback is automatic if p95 rises.': 'If pages get slower, the old page comes back by itself.',
  'Done tonight, larger blast radius.': 'Done tonight. If something breaks, every customer sees it.',
  'Smaller blast radius if something breaks.': 'If something breaks, only a few customers see it.',
  // Store agent, saved search results
  'Prices update within an hour. Pages load 40 ms slower at p95.': 'Prices update within an hour. The slowest pages take 0.04 seconds longer.',
  // Gift card page
  'Canary at 10% for two hours': 'Try it on 10% of visitors for two hours',
  'Rollback is automatic if errors rise.': 'If errors rise, the old page comes back by itself.',
  // Product photos
  'Product photos are kept for 7 days (ttl), so new photos show up late. Shorten it?': 'Saved product photos are renewed every 7 days, so new photos show up late. Renew them more often?',
  'Keep the 7-day ttl': 'Keep every 7 days',
  // Search server
  'Search is slow at p95 every Monday morning. Move it to a bigger server?': 'On Monday mornings, 1 in 20 searches is very slow. Move search to a bigger server?',
  '$30 more a month; p95 drops from 2.4 s to 1.1 s.': '$30 more a month. Those slow searches take 1.1 seconds instead of 2.4.',
  'No cost; Monday p95 stays near 2.4 s and the blast radius of a crash stays the same.': 'No cost. The slow searches stay near 2.4 seconds.',
  // Cart update
  "Last night's update made the cart slower at p95. Go back to yesterday's version?": "Since last night's update, 1 in 20 carts opens slowly. Go back to yesterday's version?",
  'Rollback now': 'Go back now',
  // Holiday prices
  'Prices are kept for 24 hours (ttl), so the holiday sale can show late. Shorten it?': 'Saved prices are renewed every 24 hours, so the holiday sale can show late. Renew them more often?',
  'Keep the 24-hour ttl': 'Keep every 24 hours',
  // Discount code tool
  'Small blast radius; all codes move on Friday.': 'If it breaks, only one code stops working. All codes move on Friday.',
};

const unknown = (problems: CardProblem[]) => problems.filter((p) => p.code === 'unfamiliar-word' && p.detail).map((p) => p.detail!);

// Someone who does not know one of these words knows few of the others, so every line with a plain version is said again.
// A line without one gets the words the person named swapped.
export function sayPlainly(card: Card, words: string[]): Card {
  const fix = (s: string) => PLAINLY[s] ?? (words.some((w) => hasWord(s, w)) ? words.reduce(replaceWord, s) : s);
  return {
    ...card,
    situation: fix(card.situation),
    options: card.options.map((o) => ({ ...o, label: fix(o.label), consequence: fix(o.consequence) })),
    recommendation: { ...card.recommendation, reason: fix(card.recommendation.reason) },
    blockedIfLate: fix(card.blockedIfLate),
  };
}

// A demo agent fixes what it knows how to fix. A word it has no other way to say stays, and the desk takes it from there.
export function demoAgent(agent: SimulatedAgent): SimulatedAgent {
  return {
    ...agent,
    revise: (card, problems) => {
      const words = unknown(problems);
      const said = words.length ? sayPlainly(card, words) : card;
      return revise(said, problems.filter((p) => p.code !== 'unfamiliar-word'));
    },
  };
}

