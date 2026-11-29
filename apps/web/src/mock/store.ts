import { agentsInLog } from "@fledge/core";
import type { CandidateNote, EventData, EventSource, EventType, FledgeEvent, SessionDetail, Task } from "@fledge/core";

import { cartScenario } from "./cartScenario.ts";
import { LogBuilder } from "./logBuilder.ts";
import { refundScenario } from "./refundScenario.ts";
import { REFUND_WORKSPACE, type FileMap } from "./sampleFiles.ts";

export interface MockSession {
  detail: SessionDetail;
  log: LogBuilder;
  before: FileMap;
  files: FileMap;
  changedBy: Map<string, Array<"agent" | "human">>;
  lastChanged: Map<string, string>;
  notes: CandidateNote[];
}

type Listener = (event: FledgeEvent) => void;

const MINUTE = 60_000;

/** The recording sample session, which mock mode opens with a Claude and a Codex terminal. */
export const REFUND_SESSION_ID = "7d3c9a10-5e2b-4f61-9b8e-2a6f0c1d4e57";

export const REFUND_TASK: Task = {
  id: "refund-endpoint",
  title: "Add a refund endpoint",
  instructions:
    "Add a POST /refunds endpoint to the payments API. A refund must reference a captured payment and cannot exceed what is left to refund.",
  summary: "Add a refund endpoint that cannot refund more than is left on a captured payment.",
  kind: "feature",
  difficulty: "medium",
  stack: "Python 3.12, FastAPI",
  checklist: ["Refund a captured payment", "Reject refunds above the remaining amount", "Only the payment's owner can refund", "All tests pass"],
  testCommand: "pytest -q",
  timeLimitMinutes: 60,
};

function summary(log: LogBuilder, base: Omit<SessionDetail, "eventCount" | "lastSeq" | "firstActivityAt" | "workspaceName" | "agents">): SessionDetail {
  const events = log.events;
  return {
    ...base,
    agents: agentsInLog(events),
    workspaceName: base.workspaceRoot.split(/[\\/]+/).filter(Boolean).at(-1) ?? base.workspaceRoot,
    eventCount: events.length,
    lastSeq: events.at(-1)?.seq ?? null,
    firstActivityAt: events.find((event) => event.type !== "session.start")?.ts ?? null,
  };
}

/** The candidate's notes on the ended sample: one beside the third prompt, one on the whole session. */
function cartNotes(sessionId: string, events: ReadonlyArray<FledgeEvent>): CandidateNote[] {
  const prompts = events.filter((event) => event.type === "prompt.submitted");
  const turn = prompts[2] ?? prompts[0];
  const end = events.at(-1)!.ts;
  const note = (id: string, seq: number | null, text: string): CandidateNote => ({ id, sessionId, seq, text, createdAt: end, updatedAt: end });
  return [
    ...(turn === undefined
      ? []
      : [note("n-turn", turn.seq, "I asked for floats first on purpose, to see the drift reproduce before switching the totals to integer cents.")]),
    note("n-general", null, "The checkout tests were already flaky before I started; the two reruns near the end were for that, not for my change."),
  ];
}

/** In-memory sessions, files and event logs behind the mock client. */
export class MockStore {
  readonly sessions = new Map<string, MockSession>();
  readonly #listeners = new Set<Listener>();

  constructor() {
    const now = Date.now();

    const refundId = REFUND_SESSION_ID;
    const refundStart = now - 22 * MINUTE;
    const refundLog = refundScenario(refundId, refundStart);
    const changedBy = new Map(Object.entries(REFUND_WORKSPACE.changedBy).map(([path, who]) => [path, [...who]]));
    const lastChanged = new Map<string, string>();
    for (const event of refundLog.events) {
      if (event.type === "file.edit" && typeof event.data.path === "string") lastChanged.set(event.data.path, event.ts);
    }
    this.sessions.set(refundId, {
      detail: summary(refundLog, {
        id: refundId,
        title: "Add a refund endpoint",
        workspaceRoot: REFUND_WORKSPACE.root,
        provider: "claude",
        model: null,
        createdAt: new Date(refundStart).toISOString(),
        endedAt: null,
        status: "recording",
        hasGap: false,
        startHeadSha: "a81c03f",
        taskId: REFUND_TASK.id,
        taskTitle: REFUND_TASK.title,
        task: REFUND_TASK,
        branch: "feature/refunds",
      }),
      log: refundLog,
      before: { ...REFUND_WORKSPACE.before },
      files: { ...REFUND_WORKSPACE.after },
      changedBy,
      lastChanged,
      notes: [],
    });

    const cartId = "c2a51f87-0b9e-4d3a-8c71-6e4f9d20b13a";
    const cartStart = now - 26 * 60 * MINUTE;
    const cartLog = new LogBuilder(cartId, cartStart);
    cartLog.events.push(...cartScenario(cartId, cartStart));
    const cartEnd = cartLog.events.at(-1)!.ts;
    this.sessions.set(cartId, {
      detail: summary(cartLog, {
        id: cartId,
        title: "Fix cart total rounding",
        workspaceRoot: "C:\\Users\\you\\code\\shop-cart",
        provider: "claude",
        model: null,
        createdAt: new Date(cartStart).toISOString(),
        endedAt: cartEnd,
        status: "ended",
        hasGap: false,
        startHeadSha: "4b1f0c2e9d",
        taskId: "cart-rounding",
        taskTitle: "Fix cart total rounding",
        task: null,
        branch: "main",
      }),
      log: cartLog,
      before: {},
      files: {},
      changedBy: new Map(),
      lastChanged: new Map(),
      notes: cartNotes(cartId, cartLog.events),
    });

    const spikeId = "e90b4c26-71d8-4a05-b3f2-58c1a7e6d092";
    const spikeStart = now - 3 * 24 * 60 * MINUTE;
    const spikeLog = new LogBuilder(spikeId, spikeStart);
    spikeLog.push("session.start", "system", null, { title: "Try the parser", workspaceRoot: "C:\\Users\\you\\code\\parser-spike", provider: "codex", model: null, task: null, headSha: null }, 0);
    spikeLog.push("prompt.submitted", "user", "codex", { itemId: null, text: "Sketch a tokenizer for the config format.", chars: 41, intent: "prompt" }, 50);
    spikeLog.push("agent.response", "agent", "codex", { itemId: null, text: "Here is a first tokenizer outline.", chars: 34, phase: null }, 80);
    spikeLog.push("session.end", "system", null, { reason: "user" }, 540);
    this.sessions.set(spikeId, {
      detail: summary(spikeLog, {
        id: spikeId,
        title: "Try the parser",
        workspaceRoot: "C:\\Users\\you\\code\\parser-spike",
        provider: "codex",
        model: null,
        createdAt: new Date(spikeStart).toISOString(),
        endedAt: spikeLog.events.at(-1)!.ts,
        status: "ended",
        hasGap: true,
        startHeadSha: null,
        taskId: null,
        taskTitle: null,
        task: null,
        branch: null,
      }),
      log: spikeLog,
      before: {},
      files: {},
      changedBy: new Map(),
      lastChanged: new Map(),
      notes: [],
    });
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  append(sessionId: string, type: EventType, source: EventSource, provider: string | null, data: EventData): FledgeEvent {
    const session = this.sessions.get(sessionId)!;
    const event = session.log.push(type, source, provider, data);
    session.detail = { ...session.detail, agents: agentsInLog(session.log.events), eventCount: session.log.events.length, lastSeq: event.seq, firstActivityAt: session.detail.firstActivityAt ?? event.ts };
    for (const listener of this.#listeners) listener(event);
    return event;
  }
}
