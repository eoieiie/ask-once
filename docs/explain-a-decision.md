# Explain one decision in two minutes

A decision from the run on Meko Cloud on December 28, 2026. No technical background needed.

**How did the shop decide to release its new checkout page?**

![The five steps on the card](shots/explain_why.jpg)

1. **Question.** Release agent, which puts new pages on the shop's site, asked Mina, the owner. The new checkout page was ready that night. How should it go out?
2. **Question rules found.** Mina had answered this question once before with "I don't get it. What is a canary? What is p95?" and approved a rule: use plain words. The rule also covers "blast radius", the third hard term on that card.
3. **How the card was built.** The agent's first draft still said "Canary at 5% for one hour. Rollback is automatic if p95 rises." The desk held it back, and what Mina read was "Try it on 5% of visitors for one hour. If pages get slower, the old page comes back by itself."
4. **Answer.** Mina chose that in one answer. The agent had recommended it too: if something breaks, only a few customers see it.
5. **Result.** The decision is in the team's memory. Before Mina answered, the agent's search found only a weak match, 0.26 out of 1. Meko ran the same search again and found the decision, with a match of 0.75.

The next agent with this question gets the answer from memory, and Mina is not asked. If she changes her mind she presses **Ask me next time**, and agents ask again with her earlier choice on the card.

## The same decision in Meko

The five steps are made from decision traces. The desk writes each one as it happens, Meko keeps it in the datapack's own Postgres, and the desk reads it back when someone opens the panel. This is the trace of Mina's answer in Meko's own portal:

![The decision trace in the Meko portal](shots/explain_trace.jpg)

Mina's rule and the draft it changed are kept in her own memory.

## Try it on any card

1. Open **Decided** and pick a card. The five steps are on the right.
2. Press **Audit report** for the same steps as a file, with the traces they were made from, the ledger rows behind them and the sha256 of the text. The file is saved in Meko. [The report for the decision above](audit-report-example.md) is the file Meko Cloud keeps: `shasum -a 256` on it gives `962b79ba858c`..., the value the desk wrote in its ledger.
3. Press **Replay** to run the same checks again from the record and compare the results.

Given only this panel, and nothing else about Ask Once, Gemini explained **5 of 5** decisions in plain words: what was chosen, who chose, why the card looked that way and where the decision is kept. Even the longest of the five panels takes 100 seconds to read at 200 words a minute. Record: [`runs/meas04_20261229_1722.json`](runs/meas04_20261229_1722.json).
