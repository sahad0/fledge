import assert from "node:assert/strict";
import { test } from "node:test";

import { createFakeGateway } from "../src/gateway.js";
import { heldGateway, KEYS, sampleOrder, startTestServer } from "./helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;

test("a retry with the same key returns the first response and charges once", async () => {
  const { post, gateway, store } = await startTestServer();
  const first = await post(sampleOrder(), { "idempotency-key": "order-7f3a" });
  assert.equal(first.status, 201);
  assert.equal(first.headers.get("idempotent-replayed"), null);
  const created = await first.json();

  const retry = await post(sampleOrder(), { "idempotency-key": "order-7f3a" });
  assert.equal(retry.status, 201);
  assert.equal(retry.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await retry.json(), created);
  assert.equal(gateway.charges.length, 1);
  assert.equal(store.count(), 1);
});

test("requests without a key are never deduplicated", async () => {
  const { post, gateway } = await startTestServer();
  await post(sampleOrder());
  await post(sampleOrder());
  assert.equal(gateway.charges.length, 2);
});

test("reusing a key with a different body is an error", async () => {
  const { post, gateway } = await startTestServer();
  await post(sampleOrder(), { "idempotency-key": "order-1" });
  const res = await post(sampleOrder({ currency: "GBP" }), { "idempotency-key": "order-1" });
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "idempotency_key_reused");
  assert.equal(gateway.charges.length, 1);
});

test("a retry while the first request is still running is refused", async () => {
  const gateway = heldGateway();
  const { post, store } = await startTestServer({ gateway });
  const first = post(sampleOrder(), { "idempotency-key": "slow-1" });
  await gateway.waitForCharges(1);

  const outcome = await Promise.race([
    post(sampleOrder(), { "idempotency-key": "slow-1" }),
    gateway.waitForCharges(2).then(() => "charged"),
  ]);
  gateway.settleAll();
  assert.notEqual(outcome, "charged", "the retry reached the payment gateway");
  assert.equal(outcome.status, 409);
  assert.equal((await outcome.json()).error.code, "idempotency_key_in_flight");

  assert.equal((await first).status, 201);
  assert.equal(gateway.charges.length, 1);
  assert.equal(store.count(), 1);
});

test("keys belong to one API client", async () => {
  const { post, gateway } = await startTestServer();
  const a = await (await post(sampleOrder(), { "idempotency-key": "shared" })).json();
  const res = await post(sampleOrder(), { "idempotency-key": "shared", "x-api-key": KEYS.shopB });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("idempotent-replayed"), null);
  assert.notEqual((await res.json()).id, a.id);
  assert.equal(gateway.charges.length, 2);
});

test("client errors are replayed, server errors are not stored", async () => {
  const { post } = await startTestServer();
  const invalid = await post(sampleOrder({ items: [] }), { "idempotency-key": "bad-1" });
  assert.equal(invalid.status, 400);
  const replay = await post(sampleOrder({ items: [] }), { "idempotency-key": "bad-1" });
  assert.equal(replay.status, 400);
  assert.equal(replay.headers.get("idempotent-replayed"), "true");

  const gateway = heldGateway();
  const flaky = await startTestServer({ gateway });
  const failing = flaky.post(sampleOrder(), { "idempotency-key": "retry-me" });
  await gateway.waitForCharges(1);
  gateway.failNext();
  assert.equal((await failing).status, 502);

  const retried = flaky.post(sampleOrder(), { "idempotency-key": "retry-me" });
  await gateway.waitForCharges(1);
  gateway.settleNext();
  const res = await retried;
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("idempotent-replayed"), null);
});

test("keys expire after 24 hours", async () => {
  const { post, clock, gateway } = await startTestServer({ gateway: createFakeGateway() });
  const first = await (await post(sampleOrder(), { "idempotency-key": "daily" })).json();

  clock.current += DAY_MS - 60_000;
  const within = await post(sampleOrder(), { "idempotency-key": "daily" });
  assert.equal(within.headers.get("idempotent-replayed"), "true");

  clock.current += 2 * 60_000;
  const later = await post(sampleOrder(), { "idempotency-key": "daily" });
  assert.equal(later.status, 201);
  assert.equal(later.headers.get("idempotent-replayed"), null);
  assert.notEqual((await later.json()).id, first.id);
  assert.equal(gateway.charges.length, 2);
});

test("malformed keys are rejected before anything runs", async () => {
  const { post, gateway } = await startTestServer();
  for (const key of ["", "x".repeat(256), "has space"]) {
    const res = await post(sampleOrder(), { "idempotency-key": key });
    assert.equal(res.status, 400, JSON.stringify(key));
    assert.equal((await res.json()).error.code, "invalid_idempotency_key");
  }
  assert.equal(gateway.charges.length, 0);
});
