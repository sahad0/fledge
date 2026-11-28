import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

import { loadConfig } from "../src/config.js";
import { startServer } from "../src/server.js";

/**
 * A server over a fresh data folder. `uploads` maps file names to contents; pass null to start
 * without an uploads folder at all, as on a fresh install.
 */
export async function startTestServer({ uploads = {}, extraFiles = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "notes-test-"));
  const config = loadConfig({ NOTES_DATA_DIR: join(root, "data"), PORT: "0" });
  mkdirSync(config.dataDir, { recursive: true });
  if (uploads !== null) {
    mkdirSync(config.uploadsDir, { recursive: true });
    for (const [name, content] of Object.entries(uploads)) writeFileSync(join(config.uploadsDir, name), content);
  }
  for (const [path, content] of Object.entries(extraFiles)) writeFileSync(join(root, path), content);

  const server = await startServer(config);
  after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { url: `http://127.0.0.1:${server.address().port}`, config, root };
}
