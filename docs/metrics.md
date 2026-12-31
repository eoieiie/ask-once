# Token and relevance metrics

## Relevance: does an answer come back when an agent needs it?

Before an agent asks, the desk searches the team's memory and knowledge with `context_search`. That search is kept in Meko's log. Once the person has answered, the desk asks Meko to run the same search again with `selflearning_verify` and keeps both grades on the card. Meko grades a match High from 0.75 and Mid from 0.50.

The ten decisions of [the run on Meko Cloud](runs/seed_demo_20261228_2124.json), December 28, 2026. [Its ledger](runs/seed_demo_20261228_2124.ledger.json) holds every step, each row with the hash of the row before it.

| The agent's search | Match before the answer | After | Grade now |
|---|---|---|---|
| The holiday box design is three days late. Ship December orders in plain boxes? | 0.409 | 0.824 | High |
| A customer wants a new delivery address after the parcel left. Pay $8 to redirect it? | 0.288 | 0.813 | High |
| Last month's ads cost $640 and brought 41 orders. Keep the same budget? | 0.469 | 0.811 | High |
| Card fees rose 0.3% this month. Raise the free shipping minimum from $40 to $45? | 0.348 | 0.797 | High |
| Search results are saved for 24 hours, so sale prices can show a day late. Change it? | nothing found | 0.787 | High |
| The new discount code tool can start on one test code or on all codes. Which first? | 0.363 | 0.786 | High |
| Three customers asked for paper receipts in the box. Add them to every order? | 0.471 | 0.780 | High |
| The new checkout page is ready to ship tonight. Pick how to release it. | 0.259 | 0.753 | High |
| Coffee filters sell out in 4 days at the current rate. Reorder 200 now? | 0.311 | 0.748 | Mid |
| Search is slow at p95 every Monday morning. Move it to a bigger server? | 0.396 | 0.658 | Mid |
| **Average of the nine that found something the first time** | **0.37** | **0.77** | |

![The same runs in the Meko portal](shots/meko_run_history.jpg)

The match picks the candidates and Gemini decides whether one of them settles the question. In the measurement below, each of the ten runs had 3 questions the team had already decided. 29 of those 30 were followed, each with the right choice, and the other one went to the person once more. No look-alike question was followed.

## When a decided question comes back

An agent that does not know a decision asks again in its own words and with its own options, and often none of them is what the person chose. The desk has to see that the matter is settled, and still ask when something new could change the choice or when the question is about another thing.

Thirty-six questions like that were scored once, after the last change to the model's instructions, with `gemini-3.5-flash-lite`:

| The question that comes back | What should happen | Handled right |
|---|---|---|
| The same matter, and one of the new options is what was chosen | Follow the decision | 8 of 8 |
| The same matter, and none of the new options is what was chosen | Follow the decision | 8 of 8 |
| One case of a decision made for all of them | Follow the decision | 4 of 4 |
| Something new could change the choice | Ask the person | 8 of 8 |
| Built like a decided question, but about another thing | Ask the person | 8 of 8 |
| **Handled right** | | **36 of 36** |
| **Followed when it should have asked** | | **0** |

A small model that is asked for a verdict looks at the options and says it is another question. So it answers four smaller things: what does each question decide, is it about the same thing, what does the question say that is new, and could that change the choice. Record: [the 36 questions](runs/again_20261231_1703.json). Cases: `src/measure/again.ts`.

## When two agents ask the same thing at once

While a question is still waiting for an answer, another agent can bring the same one in its own words. Then both share a card, and one answer goes to both. A question that something new makes different gets a card of its own. Twenty-four such pairs, scored once:

| The second question | What should happen | Handled right |
|---|---|---|
| The same matter, with an option in common | Join the waiting card | 6 of 8 |
| The same matter, with options of its own | Join the waiting card | 8 of 8 |
| Something new could change the choice | A card of its own | 7 of 8 |

Record: [the 24 pairs](runs/waiting_20261231_1703.json).

## Other ways to count the same runs

The results table in the README counts all 30 questions. The same runs, counted only over the questions a person was asked:

| | Without memory | Ask Once with Meko |
|---|---|---|
| Decided in one answer, of the questions a person was asked | 53.3% | **74.5%** |
| Decided in one answer, of the questions no agent had asked before | 55.6% | **87.4%** |

## Tokens: what does it cost to ask less?

Thirty questions, ten runs, `gemini-3.5-flash-lite`: [record](runs/measure_20261231_1702.json).

| | Per question | Per week of the shop, 15 questions |
|---|---|---|
| Model calls | 1.1 | 17 |
| Tokens read | 621 | 9,310 |
| Tokens written | 234 | 3,520 |
| **Tokens in all** | **855** | **12,830** |

For those tokens, a person was asked again 8.1 times in two weeks, down from 14 without memory. The tokens behind each decision are kept in its trace and sent to Meko with `track_token_usage`.

## Speed

From the first question, through a failed answer and an approved rule, to the next question already following that rule: **60 ms**, the median of [five runs](runs/first_scene_20261229_1735.json) on local Meko.
