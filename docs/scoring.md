# How scoring works

This page explains every number in a Fledge report, using the values in the code today (scoring
version `0.3.0`). The formulas live in
[`packages/core/src/analysis/`](../packages/core/src/analysis): `analyzeEvents.ts` measures,
`scoreSession.ts` scores and `calibration.ts` holds every tunable number. If this page and the code
disagree, the code is right and this page has a bug.

## Read this first

- **The numbers are a starting guess.** No weight or threshold here has been calibrated against
  real hiring decisions or human reviews. They were chosen to be reasonable and easy to explain.
  When they change, the scoring version changes.
- **Scores guide a conversation; they do not decide.** A score summarises a few observable habits.
  It cannot see why someone did something, and it misses whole areas of skill (see
  [What is not measured](#what-is-not-measured)).
- **The score is computed from the log alone.** Anyone with the log gets the same numbers. An
  interviewer who opens an exported report recomputes it with their own copy of Fledge.
- **The scoring version names the scoring code, not the recorder.** It changes when a formula,
  weight or threshold changes, so that the same log can give different numbers. A change to what
  Fledge records (such as noticing hand edits as they happen, instead of at the end of a turn)
  changes the log a piece of work produces, not what a given log scores; such a change is noted
  here instead. Where it matters, the change says which measurements it can move.

## Words used on this page

- **Prompt**: a message you sent to Claude Code. Slash commands count as prompts.
- **Turn**: everything from one prompt up to the next prompt. Anything before the first prompt
  belongs to no turn.
- **Agent edit**: a file change made by an agent: Claude Code's Edit, MultiEdit, Write and
  NotebookEdit tools, plus files its shell commands changed. **Hand edit**: any other change to a
  workspace file, from the built-in editor or from outside Fledge. A hand edit is recorded when
  Fledge notices it: right after the shell tab command that made it, or within a few seconds of
  a save elsewhere. Its time is that moment, not the file's modification time (see
  [privacy.md](privacy.md)). Sessions recorded before this was added noticed hand edits made
  outside the built-in editor only at the end of an agent turn or of the session, so in those logs
  such edits carry late times, and a commit made outside a recognised `git commit` line carries the
  time of that later check.
- **Test run**: a test command the agent ran or you typed in a Fledge shell tab (Fledge
  recognises node, vitest, jest, pytest, go, cargo, dotnet, bun and npm, pnpm and yarn test
  scripts), or a press of the app's Run tests button. All of these count the same: a test you run
  by hand after an agent change checks that change.
- **Change set**: the agent edits made since the last change set closed. A change set closes in
  one of two ways:
  - **checked**: a test run happens (whether it passes or fails), or you take more than
    3 seconds to answer a permission prompt (a "considered approval");
  - **blind accept**: the next prompt, a commit or the end of the session arrives first.
- **Editing turn**: a turn with at least one agent edit. It is **tested** when a test run
  follows an agent edit in the same turn.
- **Failure**: a failed command (non-zero exit), whether the agent ran it or you typed it in a
  shell tab, or a failed test run, after the
  first agent edit. It is **caught** when a later test run passes. Only one failure is tracked at
  a time.

## The minimum evidence rule

A session gets no overall score and no band when any of these is true:

- fewer than **2 prompts**;
- under **5 minutes** between the first and the last recorded activity (session start and end
  markers do not count as activity);
- **no file edits** at all, by an agent or by hand.

The report lists each rule the session missed, in plain words. Skill scores, metrics and key
moments are still shown, because they can still be useful to talk about.

## The six skills

Each skill is a number from 0 to 100, or empty ("not measured") when the session gave nothing to
judge it by. Each is rounded to a whole number.

| Skill | Weight |
| --- | --- |
| Verification | 25 |
| Problem solving | 20 |
| AI steering | 20 |
| Code quality | 15 |
| Debugging and recovery | 10 |
| Outcome | 10 |

### Verification

Did you check the agent's work before moving on?

```
verification = 100 x (0.5 x tested editing turns / editing turns
                    + 0.5 x checked change sets / (checked + blind-accepted change sets))
```

Not measured when there were no agent edits. A change set still open while the session is
recording is not counted yet.

### Problem solving

Did you think before letting the agent change code, and did you avoid going round in circles?

```
planning = 100                                   if a plan tool was used at any point
         = 50                                    if no prompt came before the first agent edit
         = 40 + 60 x min(1, planning seconds / 120)   otherwise
problem solving = planning - 15 x rework loops   (kept between 0 and 100)
```

- **Plan tools** are Claude Code's TodoWrite, TaskCreate, TaskUpdate, EnterPlanMode and
  ExitPlanMode.
- **Planning seconds** run from the first prompt to the first agent edit. Two minutes or more
  earns full planning credit; going straight to edits earns 40.
- A **rework loop** is one file edited by the agent in 3 or more consecutive turns. Each such run
  costs 15 points.

Not measured when there were no agent edits.

### AI steering

Did you give the agent clear instructions, and did you read what it asked to do?

```
specificity = 30 + 70 x clamp((average prompt length - 30) / 170, 0, 1)
```

An average prompt of 30 characters or fewer scores 30; 200 characters or more scores 100. When
the session had permission prompts (approvals), they take 30% of the score:

```
AI steering = 0.7 x specificity + 0.3 x 100 x considered approvals / approvals
```

A **considered approval** took more than 3 seconds from the prompt appearing to your answer.
Denials are not timed. Not measured when there were no prompts.

Prompt length is a rough proxy for specificity. A long vague prompt scores better than a short
precise one. This is a known weakness.

### Code quality

**Not measured.** It needs a code review rubric graded by a model, which Fledge does not run yet.
Its weight is left out of the overall score.

### Debugging and recovery

When something broke after an agent change, did you get it working again?

```
debugging and recovery = 100 x caught / (caught + unresolved)
```

Unresolved is 1 if a failure was still open at the end, otherwise 0. Not measured when nothing
failed after an agent edit, which is common in a smooth session.

### Outcome

Where did the work end up?

| Last test run with a result | Points |
| --- | --- |
| passed | 70 |
| failed | 15 |
| no test run | 35 |

Plus **30** if anything was committed during the session (capped at 100). Commits are seen when
the agent or you run `git commit` in a Fledge terminal (however git is invoked), and whenever
Fledge notices HEAD moved: after every command in a shell tab or by the agent, within a few seconds
of a commit made outside Fledge, after an agent turn and at the end.
Not measured when there was neither a test run nor a commit.

## The overall score and band

The overall score is the weighted average of the skills that were measured, using their
(rounded) scores. Weights of unmeasured skills are left out, so the average is over the measured
weights only. It is empty when fewer than 2 skills were measured or the minimum evidence rule
was not met.

| Band | Overall score |
| --- | --- |
| Strong | 85 to 100 |
| Good | 70 to 84 |
| Borderline | 55 to 69 |
| Weak | below 55 |

## A worked example

Three prompts averaging 120 characters, no permission prompts. The agent edits in turns 1 and 2.
You run the tests after the edits in turn 2 only, and they pass. Sixty seconds passed between your
first prompt and the first agent edit, with no plan tool. You commit at the end. The session
lasted 25 minutes.

- Verification: turn 1's change set closed by the next prompt (blind), turn 2's by a test
  (checked). 100 x (0.5 x 1/2 + 0.5 x 1/2) = **50**.
- Problem solving: 40 + 60 x 60/120 = **70**, no rework loops.
- AI steering: 30 + 70 x 90/170 = 67.06, so **67**.
- Debugging and recovery: nothing failed, so not measured.
- Outcome: 70 + 30 = **100**.
- Code quality: not measured.

Overall: (50 x 25 + 70 x 20 + 67 x 20 + 100 x 10) / (25 + 20 + 20 + 10) = 4990 / 75 = 66.5, so
**67, borderline**. Running the tests in turn 1 too would have made verification 100 and the
overall score 83 (6240 / 75), good.

## Other parts of the report

- **Metrics**: duration (first activity to the end), prompts, agent edits, hand edits, commands
  and how many failed, test runs and how many passed, the share of editing turns tested, blind
  accepts, errors caught, planning time, rework loops, last test result and whether you committed.
  Metrics are counts and are not scored on their own.
- **Key moments**: up to 8 points in the timeline worth talking about: blind accepts, caught
  errors, unresolved failures and rework loops (up to 3 of each), the first plan, the first
  passing test and the last commit. Short sessions are padded to at least 3 with the first prompt,
  the first agent edit and the end.
- **Tool use**: the share of agent edits, hand edits, commands, tests, searches and prompts among
  all of them. Searches are counted here but not scored.
- **Room events** (`room.*`, recorded only in a live interview room; see
  [room-protocol.md](room-protocol.md)) such as an interviewer's question or a pause are part of
  the log but ignored by scoring: they are not activity, do not close a change set and are
  not key moments.
- **Log check**: whether every event's hash still matches. When it fails, the report page shows
  no score, band, finding or skills table, and marks the timeline as unverified from the turn
  that holds the altered event. The scores are absent from the data too: the report, an exported
  file, a file opened for checking and the MCP tools all carry no score for an altered log. See
  [privacy](privacy.md#how-the-log-is-protected) for what that does and does not prove.

## What is not measured

- The quality, readability or design of the code (code quality is empty).
- Whether your hand edits were good. They count toward evidence and tool use only.
- Your reasoning, unless you wrote it in a prompt or a note.
- What Codex CLI or Gemini CLI did, beyond file changes and commits.
- Commands and tests in a shell tab Fledge could not hook (the tab says so), or in any terminal
  outside Fledge. Shell tabs are recorded in PowerShell, bash and zsh.
- Whether the task's checklist was met, except through the tests.
- Anything outside Fledge: documentation you read, other tools, conversation with an
  interviewer.

## Recording changes that move measurements

**Hand edits and commits recorded as they happen** (scoring version unchanged, `0.3.0`). Before,
a hand edit made outside the built-in editor (from a shell tab, your own editor or a script) was
noticed only at the end of an agent turn or of the session, and so was a commit git's output did
not show (for example `git -c user.name=... commit`). Both now enter the log within seconds, in the
order they happened. The formulas are the same; for the same work the log is different, and these
can move:

- **Activity, duration and the 5-minute rule.** A hand edit noticed at the end used to count as
  the last activity, stretching the active time to the end of the session. Now it counts when it
  happened, so active time can be shorter, and a short session can now fall under the minimum
  evidence rule.
- **Change sets.** A commit closes an open change set as a blind accept when it comes before any
  test. A commit that used to be recorded at the end, after the last test, now sits where it was
  made, so a change set it closed before a test is now a blind accept rather than checked. That is
  what happened.
- **Key moments** and the timeline show hand edits and commits at their real place.

Counts do not change: the same hand edits and commits are recorded, once each.

## Changing the numbers

Proposals to change a weight, threshold or formula are welcome. Bring sessions that show the
problem, change `calibration.ts` (or the formula with its test), bump the scoring version and
update this page in the same change.
