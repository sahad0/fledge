import { after } from "node:test";

import { createApp } from "../src/app.js";
import { createFakeGateway } from "../src/gateway.js";
import { startServer } from "../src/server.js";
import { createOrderStore } from "../src/store.js";

export const KEYS = { shopA: "key-a", shopB: "key-b" };

/** A running server on a free port with a controllable clock, gateway and store. */
export async function startTestServer({ gateway = createFakeGateway(), now = Date.parse("2026-05-04T09:00:00Z") } = {}) {
  const clock = { current: now, now: () => clock.current };
  const store = createOrderStore();
  const app = createApp({
    store,
    gateway,
    clock,
    apiKeys: new Map([
      [KEYS.shopA, "shop-a"],
      [KEYS.shopB, "shop-b"],
    ]),
  });
  const server = await startServer(app, 0);
  after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}`;

  const post = (body, headers = {}) =>
    fetch(`${url}/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": KEYS.shopA, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  return { url, clock, store, gateway, post };
}

export const sampleOrder = (overrides = {}) => ({
  currency: "EUR",
  items: [
    { sku: "TEA-EARLGREY-250", quantity: 2, priceCents: 899 },
    { sku: "MUG-WHITE", quantity: 1, priceCents: 1250 },
  ],
  ...overrides,
});

/** A gateway whose charges wait until the test settles them. */
export function heldGateway() {
  const pending = [];
  let notify = () => {};
  return {
    charges: [],
    charge(request) {
      this.charges.push(request);
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        notify();
      });
    },
    /** Resolves once `count` charges are waiting. */
    waitForCharges(count) {
      return new Promise((resolve) => {
        notify = () => pending.length >= count && resolve();
        notify();
      });
    },
    settleNext(result = { chargeId: `ch_held_${this.charges.length}` }) {
      pending.shift().resolve(result);
    },
    failNext(message = "gateway timeout") {
      pending.shift().reject(new Error(message));
    },
    settleAll() {
      while (pending.length > 0) this.settleNext();
    },
  };
}
