import assert from "node:assert/strict";
import { test } from "node:test";

import { startTestServer } from "./helpers.js";

test("lists uploaded files sorted by name", async () => {
  const { url } = await startTestServer({ uploads: { "b.txt": "bee", "a.txt": "a" } });
  const res = await fetch(`${url}/files`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    files: [
      { name: "a.txt", size: 1 },
      { name: "b.txt", size: 3 },
    ],
  });
});

test("downloads a file", async () => {
  const { url } = await startTestServer({ uploads: { "minutes.txt": "Agreed: ship on Friday." } });
  const res = await fetch(`${url}/files/minutes.txt`);
  assert.ok(res);
  await res.arrayBuffer();
});

test("a missing file is a 404", async () => {
  const { url } = await startTestServer({ uploads: {} });
  const res = await fetch(`${url}/files/nothing.txt`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");
});
