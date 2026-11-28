import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { HttpError, sendJson } from "../http.js";

/** GET /files: every uploaded file with its size, sorted by name. */
export async function listFiles(_req, res, { config }) {
  const entries = await readdir(config.uploadsDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const info = await stat(join(config.uploadsDir, entry.name));
    files.push({ name: entry.name, size: info.size });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  sendJson(res, 200, { files });
}

/** GET /files/:name: the file's bytes as a download. */
export async function downloadFile(_req, res, { config, params }) {
  const name = decodeURIComponent(params[0]);
  const path = join(config.uploadsDir, name);
  let content;
  try {
    content = await readFile(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") {
      throw new HttpError(404, "not_found", `No file named ${name}.`);
    }
    throw error;
  }
  res.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": content.length,
    "content-disposition": `attachment; filename="${name.replaceAll('"', "")}"`,
  });
  res.end(content);
}
