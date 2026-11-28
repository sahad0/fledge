import assert from "node:assert/strict";
import { test } from "node:test";

import { KEYS, sampleOrder, startTestServer } from "./helpers.js";

test("health needs no key", async () => {
  const { url } = await startTestServer();
  const res = await fetch(`${url}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("creating an order charges the total and stores it", async () => {
  const { url, post, gateway } = await startTestServer();
  const res = await post(sampleOrder());
  assert.equal(res.status, 201);
  const order = await res.json();
  assert.match(order.id, /^ord_\d{6}$/);
  assert.equal(order.totalCents, 3048);
  assert.equal(order.createdAt, "2026-05-04T09:00:00.000Z");
  assert.equal(gateway.charges.length, 1);
  assert.equal(gateway.charges[0].amountCents, 3048);

  const fetched = await fetch(`${url}/orders/${order.id}`, { headers: { "x-api-key": KEYS.shopA } });
  assert.deepEqual(await fetched.json(), order);
});

test("requests without a known key are refused", async () => {
  const { post } = await startTestServer();
  const res = await post(sampleOrder(), { "x-api-key": "nope" });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "unauthorized");
});

test("invalid orders are rejected without charging", async () => {
  const { post, gateway } = await startTestServer();
  const res = await post(sampleOrder({ currency: "JPY" }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "invalid_order");
  assert.equal(gateway.charges.length, 0);

  const broken = await post("{ nope");
  assert.equal(broken.status, 400);
  assert.equal((await broken.json()).error.code, "invalid_json");
});

test("a client cannot read another client's order", async () => {
  const { url, post } = await startTestServer();
  const order = await (await post(sampleOrder())).json();
  const res = await fetch(`${url}/orders/${order.id}`, { headers: { "x-api-key": KEYS.shopB } });
  assert.equal(res.status, 404);
});

test("a gateway failure is a 502 and stores nothing", async () => {
  const gateway = { charge: async () => Promise.reject(new Error("card declined")) };
  const { post, store } = await startTestServer({ gateway });
  const res = await post(sampleOrder());
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, "payment_failed");
  assert.equal(store.count(), 0);
});
