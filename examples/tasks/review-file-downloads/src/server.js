import { createServer } from "node:http";

import { loadConfig } from "./config.js";
import { HttpError, sendError } from "./http.js";
import { downloadFile, listFiles } from "./routes/files.js";
import { health } from "./routes/health.js";

const ROUTES = [
  { method: "GET", pattern: /^\/health$/, handle: health },
  { method: "GET", pattern: /^\/files$/, handle: listFiles },
  { method: "GET", pattern: /^\/files\/([^/]+)$/, handle: downloadFile },
];

export function createApp(config) {
  return async function handle(req, res) {
    try {
      const { pathname } = new URL(req.url ?? "/", "http://localhost");
      const route = ROUTES.find((entry) => entry.method === req.method && entry.pattern.test(pathname));
      if (route === undefined) throw new HttpError(404, "not_found", `No route for ${req.method} ${pathname}.`);
      const params = route.pattern.exec(pathname).slice(1);
      await route.handle(req, res, { config, params });
    } catch (error) {
      sendError(res, error);
    }
  };
}

export function startServer(config) {
  const server = createServer(createApp(config));
  return new Promise((resolve) => server.listen(config.port, "127.0.0.1", () => resolve(server)));
}

if (import.meta.main) {
  const config = loadConfig();
  const server = await startServer(config);
  console.log(`Notes service on http://127.0.0.1:${server.address().port}`);
}
