# Audit report: card-5

Made 2026-12-28 17:31 UTC from the decision trace in Meko Cloud, read back for this report. Run run-245e2d93.
It quotes what is Mina's own, so it is saved in Mina's memory and not in the team's.

## 1. Question

- Release agent asked Mina: The new checkout page is ready to ship tonight. Pick how to release it.

## 2. Question rules found

- Mina approved the question rule: "Use plain words. I do not know canary, p95 or blast radius."
- On Dec 28 at 21:20 GMT+9, for questions to Mina only.
- Learned the first time this was asked. Mina answered: "I don't get it. What is a canary? What is p95?"
- It changed this card: the first draft broke it and was rewritten.

## 3. How the card was built

- Release agent first wrote: "Canary at 5% for one hour. Rollback is automatic if p95 rises."
- It was held back for words Mina does not know ("canary", "p95", "blast radius").
- The agent rewrote it, and the new draft passed the check.
- Mina saw: "Try it on 5% of visitors for one hour. If pages get slower, the old page comes back by itself."

## 4. Answer

- Mina chose "Try it on 5% of visitors for one hour".
- Same as the recommendation. The agent's reason for it: If something breaks, only a few customers see it.

## 5. Result

- Decision saved to team memory in Meko Cloud.
- Before the answer, the agent's search found only a weak match, 0.26 out of 1. Meko ran the same search again and found this decision, match 0.75.
- These steps were read back from the decision trace in Meko Cloud, and it matches the desk's own record, which adds what the trace leaves out.

## The decision trace, as Meko Cloud holds it

**Input**

> Release agent asked Mina: The new checkout page is ready to ship tonight. Pick how to release it.
>
> Option 1: Try it on 5% of visitors for one hour. If pages get slower, the old page comes back by itself.
>
> Option 2: Ship to everyone now. Done tonight. If something breaks, every customer sees it.
>
> Recommended: Try it on 5% of visitors for one hour. If something breaks, only a few customers see it.

**Output**

> Mina chose "Try it on 5% of visitors for one hour".

**Reasoning**

> Mina chose the recommended option in one answer. The card followed an approved question rule for Mina. The first draft broke a rule, so the agent rewrote it before it was shown.

**Steps**

1. Searched team memory for an earlier decision before asking.
2. Held back the first draft and showed the rewritten card.
3. Mina chose "Try it on 5% of visitors for one hour".
4. Saved the decision to team memory and found it again.
5. The search the agent ran before asking graded low; run again by Meko, it now grades high, match 0.75.

Turn `191d700240672da7dcac1ac034e9bf20` of conversation `a3152842efb0416bb8d532c459b78898`, saved 2026-12-28 12:21 UTC.

## Ledger

| # | Time (UTC) | Who | What |
|---|---|---|---|
| 4 | 2026-12-28 12:20 | Mina | cause chosen |
| 5 | 2026-12-28 12:21 | Mina | rule approved |
| 6 | 2026-12-28 12:21 | Ask Once | trace saved |
| 11 | 2026-12-28 12:21 | Ask Once | memory checked |
| 12 | 2026-12-28 12:21 | Release agent | card shown |
| 13 | 2026-12-28 12:21 | Mina | card opened |
| 14 | 2026-12-28 12:21 | Mina | decision saved |
| 15 | 2026-12-28 12:21 | Ask Once | trace saved |
| 75 | 2026-12-28 17:24 | Ask Once | trace saved |
| 76 | 2026-12-28 17:24 | Ask Once | audit report |

Ledger chain intact: 76 rows, each linked to the one before by sha256.
