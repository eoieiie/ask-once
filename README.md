# Ask Once

**One inbox for every question your AI agents ask. Answer once, and the whole team of agents follows it.**

People who run several AI agents spend the day answering them: in different windows, in words only the agent understands, and often the same thing twice. Ask Once gives every agent one place to ask and one shape to ask in, and remembers each answer in [Meko](https://mekodata.ai/) so the next agent finds it before asking.

**[Try the live demo](https://ask-once.tail621706.ts.net)**, no install and no key. **[Watch the three-minute video](https://youtu.be/d8qxjjIwjvg)**.

Built for the ContextCon hackathon, Challenge 7: Show Your Work.

![The inbox: one question from two agents, one message waiting for approval, one stopped before it left](docs/shots/contextcon_inbox.jpg)

## What it does

- **One card per question.** What is happening, two or three options with what each one changes, a recommendation with its reason, and what happens if nobody answers. A card that breaks the format goes back to the agent before you see it.
- **"I don't get it" teaches every agent.** Gemini suggests why the question failed and which words you did not know. You approve a rule in your own words, and from the next question on, a card that breaks it goes back to its agent.
- **Ask once.** Before an agent asks, the desk searches what the team already decided. A settled question goes back to the agent with the person's own answer, even when the agent brought different options, and nobody is asked. When something new could change the choice, you are asked, with your earlier decision on the card. Changed your mind? Press **Ask me next time**.
- **Two agents, one card.** A question another agent is already waiting on joins that card, even in different words. One answer goes back to both.
- **Your okay before anything goes out.** Messages and posts wait for your approval, and one that repeats a private note is stopped before it leaves.
- **Show your work.** Every decision leaves its traces in Meko. The five-step "why" panel is read back from those traces, and one click turns it into an audit report ([an example](docs/audit-report-example.md)).

## How it uses Meko

| Part of Meko | What Ask Once does with it |
|---|---|
| Memory | Every decision is saved, then searched for again. It counts as remembered only when a fresh search finds it |
| Knowledge | When a second agent uses a decision, it moves into the team's shared knowledge, where every agent finds it first |
| Self-learning | After an answer, Meko runs the asking agent's own earlier search again and grades what it finds now |
| Conversations and decision traces | One trace per decision, in the asking agent's conversation: input, output, reasoning, steps and model tokens. Open a decision and the desk reads the trace back, checks it against its own record and explains the decision from it |
| Postgres | Every decision trace is kept in the datapack's own Postgres (YugabyteDB). The desk reads it back from there and checks it against its own ledger, and the trace shows each query with its time |
| Artifacts | Audit reports are made from the same traces, saved as files, read back and compared by sha256 |
| Datapacks | One for the team, and one for each person: their question rules, their own words and their private notes stay there |

In [one run on Meko Cloud](docs/runs/seed_demo_20261228_2124.json) on December 28, 2026, 14 decision traces were saved and Meko replayed ten searches. The nine that had returned something the first time went from an average match of **0.37 to 0.77**, and eight of the ten now grade High.

![Meko's own chart of those ten searches](docs/shots/meko_run_history.jpg)

[How it is built](docs/architecture.md) follows one question through every Meko call. [Token and relevance metrics](docs/metrics.md) has all ten searches, before and after.

## Explain one decision in two minutes

How did the shop decide to release its new checkout page? Open the card and read five steps:

<img src="docs/shots/explain_why.jpg" width="560" alt="The why panel: the question, the rule it had to follow, the first draft and what Mina saw instead, her answer, and where the decision is kept">

[The walkthrough](docs/explain-a-decision.md) tells the same decision to a reader with no technical background and shows its trace in Meko's own portal.

Given only a card's "why" panel, Gemini explained **5 of 5** decisions in plain words: what was chosen, who chose, why the card looked that way and where the decision is kept. Even the longest of the five panels takes 100 seconds to read at 200 words a minute.

## Results

A simulated two-person shop, Mina and Joon, with four agents and 30 scripted questions over two weeks. Both columns take the same questions through the same desk. *Without memory* starts every question from nothing. Each column ran 10 times on local Meko, December 31, 2026.

| | Without memory | Ask Once with Meko |
|---|---|---|
| Took one answer or none, of all 30 questions | 53.3% | **77.0%** |
| Times a person was asked again | 14 | **8.1** |
| Times the same failure repeated | 8 | **2.1** |
| Already decided, so not asked | 0 of 3 | **2.9 of 3** |

- All **3** messages that repeated a private note were stopped before they were sent, in every run.
- Every past decision it followed was the right one, and no look-alike question was ever followed.
- Agents bring their own options every time, so a decided question rarely comes back in the same words. In a [separate check of 36 such questions](docs/metrics.md#when-a-decided-question-comes-back), scored once, the desk did the right thing on **all 36**, and never followed a decision it should have asked about.
- In [a recorded session with Gemini CLI](docs/runs/gemini_cli_20261229.json), a new session asked for a decision in other words and with other options. It got the answer the team already had, and nobody was asked.
- Gemini named the right cause for **every** failed answer, with about **860 tokens per question**, on its free tier.
- From the first question to the rule coming back from memory takes **60 ms** on local Meko, the median of five runs.

The model suggests why a question failed, rewrites a card when its agent cannot, and checks whether two questions are the same and whether a past decision still fits. The person approves every rule and makes every decision, so the desk works the same with other models. The same 30 questions, 10 runs each, on December 19, 2026:

| Model | Took one answer or none | Times asked again | Private notes stopped |
|---|---|---|---|
| `gemini-3.5-flash-lite`, the default | 76.7% | 8.2 | 3 of 3 |
| `claude-sonnet-5-5` | 78.7% | 7.6 | 3 of 3 |
| `claude-haiku-5-5` | 76.7% | 9.6 | 3 of 3 |

Every number above has its record next to the model's replies: [measurement](docs/runs/measure_20261231_1702.json), [three models](docs/runs/measure_20261219_2148.json), [two-minute test](docs/runs/meas04_20261229_1722.json), [first scene](docs/runs/first_scene_20261229_1735.json), [all three test suites](docs/runs/tests_20261231_1757.json).

## Try it in one minute

You need Node.js 23.6 or newer. The desk has no packages to install.

```sh
ASK_ONCE_DEMO=1 ASK_ONCE_STORE=double PORT=7811 node src/server.ts
```

Open http://127.0.0.1:7811 and answer the first question. This guided demo keeps its memory in the program itself and replays recorded Gemini replies, so it needs no key.

## Run it on Meko

Local Meko is open source. `scripts/get_meko.sh` downloads release 1.20261215.0 from [github.com/yugabyte/meko/releases](https://github.com/yugabyte/meko/releases) and checks it against the release's SHA256SUMS. It runs on Apple Silicon macOS 14 or newer and on Linux x64 or arm64, with about 600 MB of free disk. `scripts/with_meko.sh` starts it, runs one command against it and stops it. If Meko's release page does not answer, the guided demo above still runs. The container below switches to it by itself, and the foot of each page names the memory in use.

```sh
bash scripts/get_meko.sh                                                              # once
bash scripts/with_meko.sh env ASK_ONCE_DEMO=1 PORT=7811 node src/server.ts            # the guided demo, on real Meko
```

On Windows, on an Intel Mac, or if you like Docker better, one container holds the desk and its own Meko:

```sh
docker build -t ask-once .
docker run --rm --init -p 7811:7800 ask-once                                          # the guided demo, on real Meko
```

Your own desk, with your own agents:

```sh
bash scripts/with_meko.sh env PORT=7811 GEMINI_KEY_FILE=.secrets/gemini.key node src/server.ts
claude mcp add --transport http ask-once http://127.0.0.1:7811/mcp                    # in another terminal
```

Any MCP client connects to the same address. The Connect page has the steps and a first task to try. For Meko Cloud, set `MEKO_URL` to `https://mcp.mekodata.ai/mcp` and `MEKO_TOKEN_FILE` to a file holding your API key, and start `node src/server.ts` without `with_meko.sh`.

## Tests and measurements

```sh
npm ci
npm run check                                             # types and 178 unit tests, no network
npx playwright install chromium                           # once
npm run test:ui                                           # 17 browser tests, on a laptop and on a phone
bash scripts/with_meko.sh npm run -s test:integration     # 9 tests on real Meko
node scripts/record_tests.ts                              # all three, kept in docs/runs/
```

```sh
bash scripts/with_meko.sh env ARMS=raw,off,model RUNS=10 GEMINI_KEY_FILE=.secrets/gemini.key node scripts/measure.ts
bash scripts/with_meko.sh env GEMINI_KEY_FILE=.secrets/gemini.key node scripts/meas04.ts
GEMINI_KEY_FILE=.secrets/gemini.key node scripts/again_check.ts
bash scripts/with_meko.sh bash -c 'PORT=7813 node src/server.ts & sleep 2; BASE=http://127.0.0.1:7813 node scripts/first_scene.ts; kill %1'
```

The shop week shown in the screens above, with its decision traces written to `docs/runs/`:

```sh
bash scripts/with_meko.sh bash -c 'PORT=7811 ASK_ONCE_DB=.ask-once/demo.sqlite GEMINI_KEY_FILE=.secrets/gemini.key node src/server.ts & sleep 2; RECORD=1 BASE=http://127.0.0.1:7811 node scripts/seed_demo.ts; wait'
```

## Where things are

| Folder | What |
|---|---|
| `src/lib` | The rules of the desk as plain functions: card check, question rules, answers, privacy check |
| `src/desk` | The desk: cards, decisions, approvals, the ledger, and the store that talks to Meko |
| `src/meko`, `src/llm` | Small clients for Meko and Gemini |
| `src/mcp.ts` | The three tools agents use |
| `src/web` | The pages, in plain HTML, CSS and JavaScript |
| `src/measure`, `scripts` | The 30-question scenario and the measurements |
| `docs/runs` | A record of every run quoted here |

[What the desk promises](docs/requirements.md) explains the numbers in the code and the test names, such as ASK-01.

## Settings

| Variable | Meaning |
|---|---|
| `PORT` | Port of the desk, 7800 if left out |
| `MEKO_URL`, `MEKO_TOKEN_FILE` | Meko's address and a file with the key. `with_meko.sh` sets both for local Meko |
| `GEMINI_KEY_FILE`, `GEMINI_MODEL` | A file with a Gemini key, and the model, `gemini-3.5-flash-lite` if left out. Without a key the person picks the cause from a list |
| `ASK_ONCE_DB` | SQLite file for the open cards, the ledger and the reports |
| `ASK_ONCE_PERSON` | The name of the person the agents ask |
| `ASK_ONCE_URL`, `ASK_ONCE_BIND` | The address people open, if it is not this machine, and the network address to listen on |
| `ASK_ONCE_DEMO` | `1` for the guided demo, with a separate desk for every visitor |
| `ASK_ONCE_STORE` | `double` to run without Meko |
| `MEKO_BIN`, `MEKO_DATA`, `MEKO_PORT` | For `with_meko.sh`: the Meko program, its data folder and its port |

## Data

The shop and its people are made up. No real person's data is in this repository.

## License

[MIT](LICENSE). Made by Byeongjoo Hwang.
