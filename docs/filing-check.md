# The filing check

`router-eval` puts sample messages through the real AI and scores whether Magnus files them right.
**Every run costs money**, so it never runs by itself (Saksham, 30 Dec 2026: "Filing checks cannot be this costly").

**It is switched off for now** (Saksham, 30 Dec 2026: "do away with these checks for now"): the workflow is disabled in
GitHub Actions.

**Always ask Saksham before running it** (his rule, 30 Dec 2026: "If there is something that can affect filing and you
want to run the check, ask me"). Say what changed in filing and what the run can cost. Enable the workflow only after
his yes, for that one run, and disable it again afterwards.

When a run is worth asking for:

- **Once, just before merging** a change to filing itself: which model reads a message, or the words and tools
  that decide what a message becomes and which list it goes on. Not for every change under `server/src/ai` or in
  `captures.ts`, and not after each push. Use the free unit tests while working.
- After his yes, start it on the branch: Actions, router-eval, Run workflow; or
  `gh api -X POST repos/sakshamgoyal06/magnus-ai/actions/workflows/router-eval.yml/dispatches -f ref=<branch>`.
- The default is the **core** set: 25 samples covering every kind of filing. Add `-f 'inputs[set]=full'` for all of
  them, only when Saksham asks.

Hard limits, in the workflow file:

| Set | Runs a month | Most one run can cost |
|---|---|---|
| core | 8 | $0.30 |
| full | 1 | $0.60 |

So a month can't cost more than $3.00. A run over the limit stops before any AI call; a run that reaches its dollar
limit stops early and fails. Don't raise these without Saksham's yes. The run's summary shows what it cost.

When the cheap model's answer fails validation, the message is paid for twice (Haiku, then Sonnet). The log names the
tool field that failed, never the words.
