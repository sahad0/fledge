# Principles

Fledge exists so developers can get hired the proper way: for how they really work. These are the
commitments that follow from that. If the code ever disagrees with this page, the code is wrong.

## Real tools, not puzzles

Tasks look like real work in real codebases, done with the agents, editors and terminals a
developer would use on the job. No trick questions, no whiteboard algorithms, no banned tools.

## The developer sees everything that is recorded

Every event in the log is visible to the developer during and after the session, in the same
timeline the reviewer sees. Nothing is recorded in a hidden channel.

## The developer always gets their report and can reply

The report is generated on the developer's own machine, so they always have it, before anyone
else does. They can add their own notes to it, and those notes travel with the exported file.

## No surveillance

No webcam, no microphone, no keystroke logging, no screen capture, no tracking of other windows
or browsing. Fledge records the work inside the session: prompts, agent actions, edits, commands
run in its own terminals, tests and commits.

## Open, explained scoring that never decides alone

Every formula, weight and threshold is in the open source code and explained in plain words in
[docs/scoring.md](docs/scoring.md). Each score shows the evidence behind it. A score is there to
guide a conversation between people; a person makes the decision.

## No score without enough evidence

A session that is too short or too thin gets no overall score, and the report says why. Neither
does a log that fails its tamper check. A missing number is better than a misleading one.

## Local by default

The free version has no servers and no accounts. Your sessions stay on your machine until you
choose to export one, and you decide who gets the file, or until you join a live interview and
agree, after reading exactly what will be shared and with whom, to share that one session. Fledge keeps only what it needs: no
contents of secret files, no copies of your files once a session ends, no real folder paths in
the log, and you can delete a session or everything at any time.

## Honest labels

A session recorded on the candidate's own machine is labelled self-recorded. A tamper check that
passes says the log was not edited after it was written; it does not prove the work was done as
shown, and Fledge never claims it does. A log a rooms service witnessed is labelled witnessed
only when the service's signatures check with keys built into Fledge; one signed by a service
Fledge does not know says exactly that. Witnessed means the service saw each event when it was
recorded, not that the work was done as shown.
