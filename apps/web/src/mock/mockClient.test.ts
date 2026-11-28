import { describe, expect, it } from "vitest";

import { agentState } from "../lib/agentState.ts";
import { headline, TOO_LITTLE_EVIDENCE } from "../lib/report.ts";
import { createMockClient } from "./mockClient.ts";
import { REFUND_CLAUDE_TERMINAL } from "./refundScenario.ts";
import { inspectSampleBundle } from "./sampleBundles.ts";

// Mock mode is how the UI gets reviewed without a server, so its sample data must stay coherent.
describe("mock client", () => {
  it("serves one recording and at least one ended session", async () => {
    const client = createMockClient();
    const { sessions } = await client.listSessions();
    expect(sessions.some((session) => session.status === "recording")).toBe(true);
    expect(sessions.some((session) => session.status === "ended")).toBe(true);
  });

  it("scores the ended session from about 200 events, with moments that point at real events", async () => {
    const client = createMockClient();
    const ended = (await client.listSessions()).sessions.find((session) => session.title === "Fix cart total rounding")!;
    const page = await client.getEvents(ended.id, -1, 2000);
    expect(page.events.length).toBeGreaterThanOrEqual(190);
    expect(page.events.map((event) => event.seq)).toEqual(page.events.map((_, index) => index));
    const timestamps = page.events.map((event) => Date.parse(event.ts));
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));

    const report = await client.getReport(ended.id);
    expect(report.overallScore).not.toBeNull();
    expect(report.keyMoments.length).toBeGreaterThan(0);
    const seqs = new Set(page.events.map((event) => event.seq));
    for (const moment of report.keyMoments) expect(seqs.has(moment.seq)).toBe(true);
  });

  it("covers every state the screens show", async () => {
    const client = createMockClient();
    const { sessions } = await client.listSessions();
    const live = sessions.find((session) => session.status === "recording")!;
    const events = (await client.getEvents(live.id, -1, 2000)).events;
    expect(agentState(events, REFUND_CLAUDE_TERMINAL)).toBe("needs_answer");
    expect((await client.getSession(live.id)).branch).toBe("feature/refunds");
    expect(events.some((event) => event.type === "file.edit" && event.data.actor === "human")).toBe(true);
    const tests = events.filter((event) => event.type === "test.run").map((event) => event.data.ok);
    expect(tests.indexOf(false)).toBeLessThan(tests.lastIndexOf(true));
    const open = (await client.listTerminals(live.id)).terminals;
    expect(open.map((terminal) => [terminal.kind, terminal.commandCapture])).toEqual([
      ["claude", null],
      ["codex", null],
      ["shell", "unavailable"],
    ]);

    const spike = sessions.find((session) => session.title === "Try the parser")!;
    const report = await client.getReport(spike.id);
    expect(report.evidence.sufficient).toBe(false);
    expect(report.evidence.reasons.length).toBeGreaterThan(0);
    expect(report.overallScore).toBeNull();
    expect(headline(report)).toBe(TOO_LITTLE_EVIDENCE);

    const tools = (await client.getTools()).tools;
    const missing = tools.find((tool) => !tool.installed);
    expect(missing?.installCommand).toBeTruthy();
    expect(missing?.installUrl).toMatch(/^https:\/\//);
  });

  it("deletes ended sessions only, and everything when asked", async () => {
    const client = createMockClient();
    const { sessions } = await client.listSessions();
    const live = sessions.find((session) => session.status === "recording")!;
    const ended = sessions.find((session) => session.status === "ended")!;
    await expect(client.deleteSession(live.id)).rejects.toMatchObject({ code: "session_recording", status: 409 });
    expect(await client.deleteSession(ended.id)).toEqual({ sessionId: ended.id, deleted: true });
    expect((await client.listSessions()).sessions.some((session) => session.id === ended.id)).toBe(false);
    expect((await client.deleteAllSessions()).deletedSessions).toBe(sessions.length - 1);
    expect((await client.listSessions()).sessions).toEqual([]);
  });

  it("lists practice tasks and starts a session on a fresh practice workspace", async () => {
    const client = createMockClient();
    const { tasks } = await client.listLibraryTasks();
    expect(tasks.length).toBeGreaterThanOrEqual(3);
    const { workspaceRoot } = await client.createPracticeWorkspace(tasks[0]!.id);
    const preview = await client.inspectWorkspace(workspaceRoot);
    expect(preview.problem).toBeNull();
    expect(preview.task?.id).toBe(tasks[0]!.id);
    const session = await client.createSession({ workspaceRoot });
    expect(session.task?.title).toBe(tasks[0]!.task.title);
    expect((await client.inspectWorkspace("C:\\code\\not-git")).problem?.code).toBe("not_a_git_repo");
  });

  it("keeps notes and verifies exported bundles, catching an altered one", async () => {
    const client = createMockClient();
    const ended = (await client.listSessions()).sessions.find((session) => session.title === "Fix cart total rounding")!;
    expect((await client.listNotes(ended.id)).notes.length).toBe(2);
    const added = await client.addNote(ended.id, { text: "  A note.  ", seq: 3 });
    expect(added.text).toBe("A note.");
    expect((await client.updateNote(ended.id, added.id, { text: "Changed." })).text).toBe("Changed.");
    await client.deleteNote(ended.id, added.id);
    expect((await client.getReport(ended.id)).notes.length).toBe(2);

    const verified = await inspectSampleBundle(client, "verified");
    expect(verified.verified).toMatchObject({ chainOk: true, firstBrokenSeq: null, reportMatches: true });
    expect(verified.notes.length).toBe(2);
    const altered = await inspectSampleBundle(client, "altered");
    expect(altered.verified.chainOk).toBe(false);
    expect(altered.verified.firstBrokenSeq).not.toBeNull();
    expect(altered.verified.reportMatches).toBe(false);
    const rescored = await inspectSampleBundle(client, "rescored");
    expect(rescored.verified).toMatchObject({ chainOk: true, firstBrokenSeq: null, reportMatches: false });
    // Many calls, each with the mock's simulated latency.
  }, 20_000);

  it("shows changes for the recording session and records a saved edit", async () => {
    const client = createMockClient();
    const live = (await client.listSessions()).sessions.find((session) => session.status === "recording")!;
    const { files } = await client.getChanges(live.id);
    expect(files.map((file) => [file.path, file.status])).toEqual([
      ["api/payments.py", "modified"],
      ["api/refunds.py", "added"],
      ["tests/test_refunds.py", "added"],
    ]);
    const saved = await client.writeFile(live.id, { path: "README.md", content: "changed\n" });
    expect(saved.seq).not.toBeNull();
    expect((await client.getChanges(live.id)).files.find((file) => file.path === "README.md")?.lastChangedBy).toBe("human");
  });
});
