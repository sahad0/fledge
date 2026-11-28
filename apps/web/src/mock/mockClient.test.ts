import { describe, expect, it } from "vitest";

import { agentState } from "../lib/agentState.ts";
import { headline } from "../lib/report.ts";
import { createMockClient } from "./mockClient.ts";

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
    expect(agentState(events, "claude")).toBe("needs_answer");
    expect(events.some((event) => event.type === "file.edit" && event.data.actor === "human")).toBe(true);
    const tests = events.filter((event) => event.type === "test.run").map((event) => event.data.ok);
    expect(tests.indexOf(false)).toBeLessThan(tests.lastIndexOf(true));
    expect((await client.listTerminals(live.id)).terminals.map((terminal) => terminal.kind)).toEqual(["claude", "codex"]);

    const spike = sessions.find((session) => session.title === "Try the parser")!;
    const report = await client.getReport(spike.id);
    expect(headline(report)).toBe("Too little activity to assess.");
    expect(report.skills.find((skill) => skill.key === "code_quality")?.score).toBeNull();
  });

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
