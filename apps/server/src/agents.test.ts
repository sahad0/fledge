// Which agents a session used comes from its log: the sessions list, the session and the report
// agree with `agentsInLog`, whatever agent (if any) was picked when the session was created.
import { agentsInLog, eventInput, type EventInput } from "@fledge/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestServer, type TestServer } from "./test/helpers.ts";

describe("the agents a session used", () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const newSession = async (provider: string | null) => {
    const { workspaceRoot } = (await t.api("POST", "/api/tasks/library/cart-totals/workspaces")).json;
    return (await t.api("POST", "/api/sessions", { workspaceRoot, provider })).json.id as string;
  };
  const append = (session: string, type: string, source: string, provider: string | null, data: Record<string, unknown>) =>
    t.server.service.store.append(session, [eventInput(type as never, { session, ts: new Date().toISOString(), source: source as never, provider, data: data as never }) as EventInput]);
  const launch = (session: string, kind: string) =>
    append(session, "tool.call", "user", kind === "shell" ? null : kind, { itemId: `t-${kind}`, tool: `launch:${kind}`, kind: "other", input: {}, terminalId: `t-${kind}` });
  const prompt = (session: string, provider: string) => append(session, "prompt.submitted", "user", provider, { itemId: null, text: "Fix it.", chars: 7, intent: "prompt" });

  const check = async (session: string) => {
    const expected = agentsInLog(t.server.service.store.allEvents(session));
    const listed = (await t.api("GET", "/api/sessions")).json.sessions.find((s: { id: string }) => s.id === session);
    expect(listed.agents).toEqual(expected);
    expect((await t.api("GET", `/api/sessions/${session}`)).json.agents).toEqual(expected);
    expect((await t.api("GET", `/api/sessions/${session}/report`)).json.agents).toEqual(expected);
    return expected;
  };

  it("starts with none and uses Claude Code later, as a live interview does", async () => {
    const id = await newSession(null);
    expect(await check(id)).toEqual([]);
    launch(id, "shell");
    launch(id, "claude");
    prompt(id, "claude");
    append(id, "agent.response", "agent", "claude", { itemId: null, text: "Done.", chars: 5, phase: null });
    expect(await check(id)).toEqual([{ provider: "claude", acted: true }]);
  });

  it("does not claim the agent picked at the start when it never acted", async () => {
    const id = await newSession("claude");
    launch(id, "shell");
    expect(await check(id)).toEqual([]);
    expect((await t.api("GET", `/api/sessions/${id}`)).json.provider).toBe("claude");
  });

  it("names two agents in order, one only opened", async () => {
    const id = await newSession("claude");
    launch(id, "codex");
    launch(id, "claude");
    prompt(id, "claude");
    expect(await check(id)).toEqual([
      { provider: "codex", acted: false },
      { provider: "claude", acted: true },
    ]);
  });

  it("recomputes the agents from the log when a bundle is opened", async () => {
    const id = await newSession(null);
    launch(id, "claude");
    prompt(id, "claude");
    const bundle = (await t.api("GET", `/api/sessions/${id}/bundle`)).json;
    // A bundle that claims something else about the agents still shows what its log says.
    const forged = { ...bundle, session: { ...bundle.session, agents: [{ provider: "gemini", acted: true }] }, report: { ...bundle.report, agents: [] } };
    const opened = (await t.api("POST", "/api/bundles/inspect", forged)).json;
    expect(opened.report.agents).toEqual([{ provider: "claude", acted: true }]);
    expect(opened.verified.reportMatches).toBe(true);
  });
});
