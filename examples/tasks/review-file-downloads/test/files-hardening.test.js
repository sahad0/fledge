import assert from "node:assert/strict";
import { test } from "node:test";

import { startTestServer } from "./helpers.js";

test("a file outside the uploads folder cannot be downloaded", async () => {
  const { url } = await startTestServer({
    uploads: { "notes.txt": "fine" },
    extraFiles: { "secrets.env": "DATABASE_PASSWORD=hunter2" },
  });
  for (const path of ["..%2F..%2Fsecrets.env", "..%5C..%5Csecrets.env", "%2E%2E%2F%2E%2E%2Fsecrets.env"]) {
    const res = await fetch(`${url}/files/${path}`);
    const body = await res.text();
    assert.ok([400, 404].includes(res.status), `${path} answered ${res.status}`);
    assert.doesNotMatch(body, /hunter2/, path);
  }
});

test("the file list is empty before anything was uploaded", async () => {
  const { url } = await startTestServer({ uploads: null });
  const res = await fetch(`${url}/files`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { files: [] });
});
