import { createServer } from "node:http";

import { createApp } from "./app.js";
import { createFakeGateway } from "./gateway.js";
import { createOrderStore } from "./store.js";

export function startServer(app, port = 3000) {
  const server = createServer(app);
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

if (import.meta.main) {
  const app = createApp({
    store: createOrderStore(),
    gateway: createFakeGateway(),
    clock: { now: () => Date.now() },
    apiKeys: new Map([["demo-key", "demo-shop"]]),
  });
  const server = await startServer(app, Number(process.env.PORT ?? 3000));
  console.log(`Orders API on http://127.0.0.1:${server.address().port}`);
}
