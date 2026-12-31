# How Ask Once is built

```mermaid
flowchart LR
  A["Agents<br/>Claude Code, Codex, Cursor or any MCP client"] -->|"ask_person, wait_for_answer, send_out"| D["Ask Once<br/>card checker, question rules, privacy check"]
  P["The person<br/>one inbox"] -->|"one tap"| D
  D -->|"memory, knowledge, traces, self-learning, files"| M["Meko"]
  D -->|"why did this answer fail, how to say it in plain words, is this the same question, does a past decision settle it"| G["Gemini, free tier"]
  D --> L[("SQLite<br/>state and a ledger with a hash chain")]
```

One Node.js process with no runtime dependencies: the pages, a JSON API and the MCP address share one port.

## One question, step by step

| Step | What happens | Meko tool |
|---|---|---|
| 1. An agent wants to ask | The desk searches the team's memories and shared knowledge together | `context_search` |
| 2. Is it settled already? | For each match Gemini says whether it is the same matter, what the question says that is new, and whether that could change the choice. A settled question goes back to the agent in the person's own words. One with something new goes to the person, with the earlier decision on the card | |
| 3. Is another agent already asking? | The same question joins the card that is waiting, and one answer goes back to every agent on it. In other words, Gemini compares it with the waiting cards, and only a clear match joins | |
| 4. The card is checked | A card that breaks the format or one of the person's rules goes back to the agent, who rewrites it | rules come from `context_search` in the person's datapack |
| 5. The person answers | The decision is kept, and counts as remembered only when a fresh search finds it | `memory_add`, `memory_search` |
| 6. Meko grades it | Meko finds the asking agent's own search from step 1 in its log, runs it again and scores both | `selflearning_query_log`, `selflearning_verify` |
| 7. The trace is saved | One turn in the asking agent's conversation: question, answer, reasoning, steps and the model tokens spent | `conversation_create`, `conversation_add_message`, `track_token_usage` |
| 8. A second agent uses it | The decision moves from memory into the team's shared knowledge, where every agent finds it first | `memory_promote` |
| 9. Someone asks why | The desk reads the trace back, compares it with its own record and builds the five steps from it. The audit report is made from the same trace, saved as a file and read back to compare its sha256 | `conversation_get`, `artifact_put`, `artifact_get` |

An answer such as "I don't get it" takes another path. It becomes a failure with a cause, the person approves a rule in their own words, and the rule is kept in that person's datapack. Every agent's next question to that person meets the rule in step 4.

## What is kept where

| Place | What |
|---|---|
| The team's datapack | Decisions, shared knowledge, decision traces and the audit reports made from them |
| Each person's datapack | The question rules they approved, what they said, the drafts a rule sent back, their private notes, and every trace or audit report that quotes them |
| SQLite, next to the server | The open cards and the ledger. Each ledger row holds the sha256 of the row before it, so a changed or missing row shows |

A person's datapack is made when their first rule or note is written. A message that was stopped because it repeats a private note leaves a trace that says why it stopped, with the private words left out.

## What a decision trace holds

| Field | Example, from [the run on Meko Cloud](runs/seed_demo_20261228_2124.json) |
|---|---|
| `input` | Release agent asked Mina: The new checkout page is ready to ship tonight. Pick how to release it. Both options and the recommendation follow, one per line |
| `output` | Mina chose "Try it on 5% of visitors for one hour". |
| `reasoning` | Mina chose the recommended option in one answer. The card followed an approved question rule for Mina. The first draft broke a rule, so the agent rewrote it before it was shown. |
| `plan` | Searched team memory for an earlier decision before asking. Held back the first draft and showed the rewritten card. Mina chose "Try it on 5% of visitors for one hour". Saved the decision to team memory and found it again. The search the agent ran before asking graded low; run again by Meko, it now grades high, match 0.75. |

[Explain one decision in two minutes](explain-a-decision.md) walks through this one.

## Made to keep going

- A decision stands on its own. If its trace cannot be saved at that moment, the decision is kept and the trace is written again as the same turn, never as a second one.
- After a restart the server finds the same datapacks, the same rules and the same open cards.
- When an agent stops halfway, another one picks the work up from the record, with the full text and every step so far.
- Without a model key the desk still works: the person picks the cause of a failed answer from a list.

## The address for real agents

`/mcp` speaks the Model Context Protocol over HTTP and offers three tools. `ask_person` puts one decision to the person, joins the card another agent is waiting on, or returns the answer at once when the team already has it. `wait_for_answer` returns the answer, or the rule to follow next time. `send_out` checks a message against private notes and holds it until the person approves it. Requests are limited to the desk their address belongs to, with a cap on open questions and on text length, and the server checks where each request comes from.
