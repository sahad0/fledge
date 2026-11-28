import assert from "node:assert/strict";
import { test } from "node:test";

import { startTestServer } from "./helpers.js";

test("health answers", async () => {
  const { url } = await startTestServer();
  const res = await fetch(`${url}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, service: "notes" });
});

test("unknown routes are a 404 in the usual error shape", async () => {
  const { url } = await startTestServer();
  const res = await fetch(`${url}/nope`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");
});
