# Running an interview with Fledge

This guide is for running a coding interview with the free version of Fledge, without a live room:
the candidate runs Fledge on their own machine and shares it in an ordinary video call, and
afterwards sends you a report file that you open in your own copy of Fledge.

## Before

**Pick or write the task.** Use one of the practice tasks in `examples/tasks`, or write your own
(see [tasks.md](tasks.md)). A good interview task is small, real and has tests that fail at the
start. Try it yourself, with an agent, inside the time limit you plan to give.

**Send it ahead.** The candidate needs Fledge installed, Git, and an agent CLI they are signed in
to under their own account. Send the task as a git repository, or tell them which practice task
to open. Ask them to do a short practice session first so tool problems do not eat the interview.

**Agree the rules in writing.** Tell the candidate:

- which agents and tools they may use (we suggest: anything they would use at work);
- the time limit, and whether running over is fine;
- whether they may search the web or read documentation (they will be doing so at work);
- what Fledge records and what it does not (link [privacy.md](privacy.md)), and that they will
  see and keep their own report;
- how the report is used: as the basis for a conversation, alongside the rest of the interview,
  and never as the only input to a decision.

Agent tool costs fall on the candidate in the free version. Say up front whether you will cover
them, and keep tasks short enough that cost is not a barrier.

## During

The candidate starts the session in Fledge and shares the Fledge window (or the browser tab, if
they run it in a browser) in the video call. You see what they see: the task, the file tree with
agent and human changes marked, the editor, the agent and shell terminals and the session feed.
Tests and commits the candidate runs by hand in a Fledge shell tab are recorded like the agent's.

You cannot type into their session, and nothing in Fledge tells them you are watching beyond the
call itself. Ask them to talk through what they are doing, the way a colleague pairing would.

**Follow-up questions.** If you want to change or extend the task mid-session, say it out loud
and keep it the same for every candidate: write your planned follow-ups down before the first
interview and use them in the same order, at the same point. A follow-up the candidate pastes
into the agent becomes a prompt in the log like any other; one they act on by hand shows up as
edits. Note the time you asked, so the report is read fairly.

**When things go wrong.** If the agent's service is down or slow, or Fledge has a problem, pause
and agree what to do. Note it, and allow for it when you read the report.

At the end the candidate ends the session in Fledge.

## After

**The candidate exports the report.** From the report page they choose Export, which saves one
file holding the session, every event, the report and their notes. Before sending it they can
add notes to explain a decision or flag something the score missed. Ask them to send the file
directly to you.

**You open it in your own Fledge.** Fledge re-checks the file without storing it:

- it recomputes every event's hash and checks the chain is unbroken;
- it recomputes the report from the events with your copy's scoring code and tells you whether
  it matches the report in the file. A mismatch usually means a different scoring version; the
  file says which version produced it.

**What a passing log check proves, and what it does not.** It proves the log was not edited after
it was written. It does not prove the work happened as shown: the log was recorded on the
candidate's own machine, and someone who controls a machine can produce a convincing log of work
they did not do. That is why the report says self-recorded (a report from a live room says what
witnessed it, and that witnessing does not prove this either). Watching the session live and talking
through it afterwards is what gives you confidence.

**When the check fails.** The report names the first event that does not match ("log broken at
event N") and shows no score, band, finding or skills table. The timeline is still shown, with
every turn from the altered event on marked unverified, and the measurements are labelled as
counted from an altered log. A broken file can come from a damaged download as well as from
editing, so ask the candidate to export and send it again before drawing conclusions.

The candidate may also send a printed copy or PDF of the report (printing leaves out the app's
top bar and editing controls). A printout cannot be re-checked; ask for the exported file.

**Talk through the key moments together.** The report lists up to eight moments worth discussing,
such as changes accepted without a test, an agent error caught, or a file reworked many times.
Open each with the candidate and ask why. There is often a good reason the score cannot see: a
change too small to test, a deliberate experiment. Read the candidate's notes first.

**Treat missing numbers as missing.** A session below the minimum evidence (fewer than 2 prompts,
under 5 minutes of activity, or no file edits) has no overall score, and some skills are often
not measured. That is information about the session, not a zero. Code quality is never scored
yet; judge it yourself from the diffs.

## Fairness

- **Same task, same time, same rules for everyone** in a hiring round, including the same
  follow-ups at the same point.
- **A person decides.** Fledge's scores are an uncalibrated starting guess
  ([scoring.md](scoring.md)). Use them to find things to ask about, not to rank or filter
  candidates automatically. Do not set a score cut-off.
- **Tell candidates what is recorded**, before they agree to the interview, and that they keep
  their own report.
- **Do not penalise tool choice.** A candidate who uses Codex or Gemini will have a thinner log,
  because Fledge only records Claude Code's actions today. The same goes for a candidate whose
  shell tab says its commands are not recorded (shell recording is tested only with Windows
  PowerShell), or who runs tests in a terminal outside Fledge. Account for that, or agree the
  setup with everyone in advance.
- **Account for the environment.** Slow machines, unfamiliar keyboards, agent outages and nerves
  all show in a log. Read the timeline with that in mind.
- **Give feedback.** The candidate already has the report; a few sentences from you about what
  you saw make it worth their time.

A paid version with live rooms would remove some of these steps: the candidate joins with a code,
interviewers watch the log as it is recorded, and a rooms service witnesses it
([room-protocol.md](room-protocol.md)). Fledge can already join such a room, with screens for
joining, consent and the live room, but there is no public rooms service yet, so this guide is
still the way to run an interview. Company-provided agent access is planned.
