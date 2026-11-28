# Writing tasks

A Fledge task is a folder (a git repository when a session runs in it) with a `fledge.task.json`
at its root. Fledge reads that file when a session starts and keeps a copy, so editing it later
does not change a running or finished session. Any folder with a valid task file under
`examples/tasks` also appears in the app's list of practice tasks.

## What makes a good task

- **It looks like real work.** A small codebase with a README, some history in its style, and a
  problem someone would actually file: a bug report, a feature request, a review, a broken build.
  No puzzles and no trick questions.
- **It is small.** 6 to 15 files, finishable in 20 to 45 minutes with an agent. Interview time is
  short and agent time costs the candidate money.
- **It needs no installs.** Prefer the language's standard library and its built-in test runner
  (for Node, ES modules and `node --test`). Every dependency is a chance for the session to stall
  on a network or version problem.
- **Tests fail at the start for the right reason**, and pass with a correct solution. Solve the
  task yourself in a copy before you publish it, then make sure the committed version is the
  unsolved one.
- **Tests cannot hang.** Code that waits on a promise or a socket must fail fast when the solution
  is missing. With `node --test`, pass `--test-timeout` in the test script.
- **There is room for judgement.** The interesting tasks have something the tests do not say: a
  workaround elsewhere that the fix breaks, a convention to follow, a test that checks nothing.
  This is where how someone steers an agent shows.
- **The instructions say what, not how.** Describe the problem and the constraints the way a
  colleague would. Do not leave solutions or hints in comments, file names or commit messages.
- **The README reads as the codebase's own README**, not as a description of the exercise.

The four task kinds:

| Kind | Shape |
| --- | --- |
| `feature` | Add behaviour to working code, following its conventions. Tests describe the new behaviour. |
| `bugfix` | A reported symptom with a cause somewhere less obvious, ideally with code that works around it. |
| `review` | A change someone (often an agent) already made, with planted flaws. Fix it and explain what was wrong. |
| `debug` | The code is right; the setup, configuration or tests are not. |

## `fledge.task.json` reference

```json
{
  "id": "stock-report-paging",
  "title": "Fix the stock movement report paging",
  "summary": "The warehouse report skips the oldest stock movements and miscounts its pages.",
  "instructions": "Warehouse staff report that ...",
  "checklist": ["Page 1 of the report starts at the oldest movement", "All tests pass"],
  "testCommand": "npm test",
  "timeLimitMinutes": 30,
  "kind": "bugfix",
  "difficulty": "medium",
  "stack": "Node.js, no dependencies"
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | A stable identifier, unique among your tasks. Use lowercase words and dashes; it names practice folders. |
| `title` | yes | A short title in sentence case. |
| `instructions` | yes | What to do, in plain words. Shown in the app's task panel. Use `\n\n` between paragraphs and `- ` for list items. |
| `summary` | no | One line for task lists. |
| `checklist` | no | Short statements of done, shown as a checklist the candidate can tick. Ticks stay in their browser and are not recorded. The last item is usually "All tests pass". |
| `testCommand` | no | The command the Run tests button runs in the workspace through the system shell, with a 5 minute limit. Without it the button is unavailable. |
| `timeLimitMinutes` | no | The suggested time, shown with the task and beside the session clock. Fledge does not stop the session when it runs out. |
| `kind` | no | `feature`, `bugfix`, `review` or `debug`. |
| `difficulty` | no | `easy`, `medium` or `hard`. |
| `stack` | no | Free text, such as `"Node.js, no dependencies"`. A list of strings is accepted and joined with commas. |

Unknown fields are ignored. A file that is not valid JSON, or that breaks these rules, stops a
session from starting (with the reason shown) and leaves the task out of the practice list.

## Test output

Fledge counts passed and failed tests from the output of node, vitest, jest, pytest, go, cargo,
dotnet and bun, including when they run through `npm test`, `pnpm test` or `yarn test`. Another
runner still works: the run passes or fails by its exit code, without counts.

## Checking a task before you publish it

1. Run the test command in the task folder. The tests should fail, each for the reason you
   intended.
2. Copy the folder somewhere outside the repository and solve the task, ideally once by hand and
   once with an agent. All tests should pass.
3. Confirm the version you commit is the unsolved one, with no solution files left behind.
4. Run through it in Fledge once and read the report. If the report has little to say, the task
   may be too small or too guided.

## Contributing a task

Add a folder under `examples/tasks/<id>` with the task file, a README and the code, and say in
the pull request how long it took you and what a strong session looks like. Keep the folder name
the same as the `id`.
