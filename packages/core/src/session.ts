import type { AgentUse } from "./agents.ts";
import type { Task } from "./task.ts";

export type SessionStatus = "recording" | "ended";

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  /** Absolute path of the workspace folder (a git work tree). */
  readonly workspaceRoot: string;
  /** The workspace folder's name, for display; in an exported bundle `workspaceRoot` is this too. */
  readonly workspaceName: string;
  /**
   * Agent picked when the session was created, if any. Only a starting choice: say which agents
   * were used from `agents` (or a report's `agents`), which come from the log.
   */
  readonly provider: string | null;
  /** The agents the log shows (`agentsInLog`), in order of first appearance. */
  readonly agents: ReadonlyArray<AgentUse>;
  readonly model: string | null;
  /** When the session record was created. Not when work started: see `firstActivityAt`. */
  readonly createdAt: string;
  /** Timestamp of the first event after `session.start`; null until something happens. */
  readonly firstActivityAt: string | null;
  readonly endedAt: string | null;
  readonly status: SessionStatus;
  readonly eventCount: number;
  readonly lastSeq: number | null;
  /** The recorder knows it missed events, so the log is incomplete. */
  readonly hasGap: boolean;
  /** HEAD when the session started; null for a repository with no commits. */
  readonly startHeadSha: string | null;
  readonly taskId: string | null;
  readonly taskTitle: string | null;
}

export interface SessionDetail extends SessionSummary {
  /** The task snapshotted at session start; later edits to the file do not change it. */
  readonly task: Task | null;
  /** The branch checked out when the session started; null on a detached HEAD or when unknown. */
  readonly branch: string | null;
}
