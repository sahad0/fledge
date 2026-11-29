import { isRoomEvent, type FledgeEvent } from "../events.ts";
import type { SessionSummary } from "../session.ts";
import { SCORING } from "./calibration.ts";

// Pure measurements over a session's log. Event `data` is loose JSON from many writers, so every
// field read here tolerates a missing, null or mistyped value instead of throwing.

export interface Anchor {
  readonly seq: number;
  readonly ts: string;
}

export interface BlindAccept extends Anchor {
  readonly edits: number;
  readonly endedBy: "prompt" | "commit" | "end";
}

export interface CaughtError extends Anchor {
  readonly failedSeq: number;
}

export interface ReworkLoop extends Anchor {
  readonly path: string;
  readonly turns: number;
}

export interface TestRunOutcome extends Anchor {
  readonly ok: boolean;
  readonly passed: number | null;
  readonly failed: number | null;
}

export interface Commit extends Anchor {
  readonly sha: string | null;
  readonly message: string | null;
}

export interface SessionAnalysis {
  /** From the first activity to the end; null before anything happened. */
  readonly durationSeconds: number | null;
  /** From the first to the last activity, ignoring session.start and session.end; 0 when none. */
  readonly activeSeconds: number;
  readonly promptCount: number;
  readonly averagePromptChars: number | null;
  /** Agent edits only. */
  readonly editCount: number;
  readonly filesEdited: number;
  readonly humanEditCount: number;
  readonly commandCount: number;
  readonly failedCommandCount: number;
  readonly testRunCount: number;
  readonly passingTestRunCount: number;
  readonly searchCount: number;
  /** Groups of agent edits, each closed by a verification or by the next prompt, commit or end. */
  readonly verifiedChangeSets: number;
  readonly blindAccepts: ReadonlyArray<BlindAccept>;
  readonly editingTurns: number;
  readonly testedEditingTurns: number;
  readonly approvals: number;
  readonly consideredApprovals: number;
  readonly errorsCaught: ReadonlyArray<CaughtError>;
  readonly unresolvedFailures: ReadonlyArray<Anchor>;
  /** From the first prompt to the first agent edit; null without both. */
  readonly planningSeconds: number | null;
  readonly firstPlan: Anchor | null;
  readonly reworkLoops: ReadonlyArray<ReworkLoop>;
  readonly firstPassingTest: Anchor | null;
  readonly lastTest: TestRunOutcome | null;
  readonly commits: ReadonlyArray<Commit>;
  readonly firstPrompt: Anchor | null;
  readonly firstEdit: (Anchor & { readonly path: string | null }) | null;
  readonly sessionEnd: Anchor | null;
}

type Data = Readonly<Record<string, unknown>>;

const asRecord = (value: unknown): Data | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Data) : null;
const asString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;
const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const asBoolean = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);

const timeMs = (ts: unknown): number | null => {
  if (typeof ts !== "string") return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
};

const normalizePath = (value: unknown): string | null =>
  asString(value)?.replaceAll("\\", "/") ?? null;

/** Pass, fail, or null when the run reported nothing to judge by. */
function testOutcome(data: Data): boolean | null {
  const ok = asBoolean(data.ok);
  if (ok !== null) return ok;
  const failed = asNumber(data.failed);
  const passed = asNumber(data.passed);
  if (failed !== null && failed > 0) return false;
  if (passed !== null && passed > 0) return true;
  return null;
}

function commandFailed(data: Data): boolean {
  const failed = asBoolean(data.failed);
  if (failed !== null) return failed;
  const exitCode = asNumber(data.exitCode);
  return exitCode !== null && exitCode !== 0;
}

function promptChars(data: Data): number {
  return asNumber(data.chars) ?? asString(data.text)?.length ?? 0;
}

const anchor = (event: FledgeEvent): Anchor => ({ seq: event.seq, ts: event.ts });

export function analyzeEvents(
  session: Pick<SessionSummary, "status" | "endedAt">,
  rawEvents: ReadonlyArray<FledgeEvent>,
): SessionAnalysis {
  // Room events (an interviewer's question, a pause) record the room, not the work: they never count
  // as activity, close a change set or anchor a moment.
  const events = rawEvents.filter((event) => !isRoomEvent(event)).sort((a, b) => a.seq - b.seq);

  let promptCount = 0;
  let promptCharsTotal = 0;
  let editCount = 0;
  let humanEditCount = 0;
  const files = new Set<string>();
  let commandCount = 0;
  let failedCommandCount = 0;
  let testRunCount = 0;
  let passingTestRunCount = 0;
  let searchCount = 0;
  let approvals = 0;
  let consideredApprovals = 0;

  let pendingEdits = 0;
  let verifiedChangeSets = 0;
  const blindAccepts: BlindAccept[] = [];

  // Turn -1 holds anything before the first prompt.
  let turn = -1;
  const editingTurns = new Set<number>();
  const testedTurns = new Set<number>();
  // path -> turn -> first edit in that turn
  const editsByPath = new Map<string, Map<number, FledgeEvent>>();

  let sawEdit = false;
  let openFailure: Anchor | null = null;
  const errorsCaught: CaughtError[] = [];

  let firstActivity: FledgeEvent | null = null;
  let firstPlan: Anchor | null = null;
  let firstPassingTest: Anchor | null = null;
  let lastTest: TestRunOutcome | null = null;
  const commits: Commit[] = [];
  let firstPrompt: Anchor | null = null;
  let firstEdit: SessionAnalysis["firstEdit"] = null;
  let sessionEnd: Anchor | null = null;

  const verify = () => {
    if (pendingEdits > 0) verifiedChangeSets += 1;
    pendingEdits = 0;
  };
  const closeChangeSet = (event: FledgeEvent, endedBy: BlindAccept["endedBy"]) => {
    if (pendingEdits > 0) blindAccepts.push({ ...anchor(event), edits: pendingEdits, endedBy });
    pendingEdits = 0;
  };

  for (const event of events) {
    const data = asRecord(event.data) ?? {};
    if (event.type !== "session.start" && event.type !== "session.end") firstActivity ??= event;
    switch (event.type) {
      case "session.end":
        closeChangeSet(event, "end");
        sessionEnd ??= anchor(event);
        break;
      case "prompt.submitted":
        closeChangeSet(event, "prompt");
        turn += 1;
        promptCount += 1;
        promptCharsTotal += promptChars(data);
        firstPrompt ??= anchor(event);
        break;
      case "tool.call": {
        const kind = asString(data.kind);
        if (kind === "search" || kind === "web") searchCount += 1;
        if (kind === "plan") firstPlan ??= anchor(event);
        break;
      }
      case "tool.result": {
        const latencyMs = asNumber(asRecord(data.approval)?.latencyMs);
        if (latencyMs !== null) {
          approvals += 1;
          if (latencyMs > SCORING.consideredApprovalMs) {
            consideredApprovals += 1;
            verify();
          }
        }
        break;
      }
      case "file.edit": {
        // A human edit is the candidate's own work, not an agent change to verify.
        if (data.actor === "human") {
          humanEditCount += 1;
          break;
        }
        editCount += 1;
        pendingEdits += 1;
        sawEdit = true;
        editingTurns.add(turn);
        const path = normalizePath(data.path);
        firstEdit ??= { ...anchor(event), path };
        if (path !== null) {
          files.add(path);
          const byTurn = editsByPath.get(path) ?? new Map<number, FledgeEvent>();
          if (!byTurn.has(turn)) byTurn.set(turn, event);
          editsByPath.set(path, byTurn);
        }
        break;
      }
      case "command.run":
        commandCount += 1;
        if (commandFailed(data)) {
          failedCommandCount += 1;
          if (sawEdit) openFailure ??= anchor(event);
        }
        break;
      case "test.run": {
        testRunCount += 1;
        verify();
        if (editingTurns.has(turn)) testedTurns.add(turn);
        const ok = testOutcome(data);
        if (ok === null) break;
        lastTest = {
          ...anchor(event),
          ok,
          passed: asNumber(data.passed),
          failed: asNumber(data.failed),
        };
        if (ok) {
          passingTestRunCount += 1;
          firstPassingTest ??= anchor(event);
          if (openFailure !== null) {
            errorsCaught.push({ ...anchor(event), failedSeq: openFailure.seq });
            openFailure = null;
          }
        } else if (sawEdit) {
          openFailure ??= anchor(event);
        }
        break;
      }
      case "git.commit":
        closeChangeSet(event, "commit");
        commits.push({
          ...anchor(event),
          sha: asString(data.sha),
          message: asString(data.message),
        });
        break;
    }
  }

  // An ended session closes its last change set even when the log has no session.end entry.
  const lastEvent = events.at(-1);
  if (session.status === "ended" && lastEvent !== undefined) closeChangeSet(lastEvent, "end");

  const startMs = timeMs(firstActivity?.ts);
  const lastActivity = events.findLast(
    (event) => event.type !== "session.start" && event.type !== "session.end",
  );
  const lastActivityMs = timeMs(lastActivity?.ts);
  const activeSeconds =
    startMs !== null && lastActivityMs !== null ? Math.max(0, (lastActivityMs - startMs) / 1000) : 0;
  const endMs = timeMs(sessionEnd?.ts) ?? timeMs(session.endedAt) ?? timeMs(lastEvent?.ts);
  const durationSeconds =
    startMs !== null && endMs !== null && endMs >= startMs ? (endMs - startMs) / 1000 : null;

  const promptMs = timeMs(firstPrompt?.ts);
  const editMs = timeMs(firstEdit?.ts);
  const planningSeconds =
    promptMs !== null && editMs !== null && firstEdit!.seq > firstPrompt!.seq
      ? Math.max(0, (editMs - promptMs) / 1000)
      : null;

  return {
    durationSeconds,
    activeSeconds,
    promptCount,
    averagePromptChars: promptCount > 0 ? promptCharsTotal / promptCount : null,
    editCount,
    filesEdited: files.size,
    humanEditCount,
    commandCount,
    failedCommandCount,
    testRunCount,
    passingTestRunCount,
    searchCount,
    verifiedChangeSets,
    blindAccepts,
    editingTurns: editingTurns.size,
    testedEditingTurns: testedTurns.size,
    approvals,
    consideredApprovals,
    errorsCaught,
    unresolvedFailures: openFailure === null ? [] : [openFailure],
    planningSeconds,
    firstPlan,
    reworkLoops: findReworkLoops(editsByPath),
    firstPassingTest,
    lastTest,
    commits,
    firstPrompt,
    firstEdit,
    sessionEnd,
  };
}

function findReworkLoops(
  editsByPath: ReadonlyMap<string, ReadonlyMap<number, FledgeEvent>>,
): ReworkLoop[] {
  const loops: ReworkLoop[] = [];
  for (const [path, byTurn] of editsByPath) {
    const turns = [...byTurn.keys()].sort((a, b) => a - b);
    let runStart = 0;
    for (let index = 1; index <= turns.length; index += 1) {
      const continues = index < turns.length && turns[index] === turns[index - 1]! + 1;
      if (continues) continue;
      const length = index - runStart;
      if (length >= SCORING.reworkTurns) {
        // The loop is visible from the edit that made it one.
        const event = byTurn.get(turns[runStart + SCORING.reworkTurns - 1]!)!;
        loops.push({ ...anchor(event), path, turns: length });
      }
      runStart = index;
    }
  }
  return loops.sort((a, b) => a.seq - b.seq);
}
