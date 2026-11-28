import { authenticate } from "./auth.js";
import { HttpError, readJson, sendError, sendJson } from "./http.js";
import { createOrderService } from "./orders.js";

/**
 * The request handler with every collaborator passed in.
 * @param {{ store: object, gateway: object, clock: { now(): number }, apiKeys: Map<string, string> }} deps
 */
export function createApp({ store, gateway, clock, apiKeys }) {
  const orders = createOrderService({ store, gateway, clock });

  const routes = [
    {
      method: "GET",
      pattern: /^\/health$/,
      public: true,
      handle: async (_req, res) => sendJson(res, 200, { ok: true }),
    },
    {
      method: "POST",
      pattern: /^\/orders$/,
      handle: async (req, res, { clientId }) => {
        const body = await readJson(req);
        const order = await orders.createOrder(clientId, body);
        sendJson(res, 201, order);
      },
    },
    {
      method: "GET",
      pattern: /^\/orders\/([A-Za-z0-9_]+)$/,
      handle: async (_req, res, { clientId, params }) => {
        sendJson(res, 200, orders.getOrder(clientId, params[0]));
      },
    },
  ];

  return async function handle(req, res) {
    try {
      const { pathname } = new URL(req.url ?? "/", "http://localhost");
      const route = routes.find((entry) => entry.method === req.method && entry.pattern.test(pathname));
      if (route === undefined) throw new HttpError(404, "not_found", `No route for ${req.method} ${pathname}.`);
      const clientId = route.public ? null : authenticate(req, apiKeys);
      const params = route.pattern.exec(pathname).slice(1);
      await route.handle(req, res, { clientId, params });
    } catch (error) {
      sendError(res, error);
    }
  };
}
