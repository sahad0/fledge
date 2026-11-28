import assert from "node:assert/strict";
import { test } from "node:test";

import { createLedger } from "../src/ledger.js";

test("movements list oldest first, whatever order they were recorded in", () => {
  const ledger = createLedger();
  ledger.record({ sku: "A", quantity: 1, unitCostCents: 10, at: "2026-03-02T10:00:00Z" });
  ledger.record({ sku: "A", quantity: 2, unitCostCents: 10, at: "2026-03-01T10:00:00Z" });
  assert.deepEqual(
    ledger.list().map((m) => m.id),
    [2, 1],
  );
});

test("on-hand stock sums the movements of one SKU", () => {
  const ledger = createLedger();
  ledger.record({ sku: "a", quantity: 10, unitCostCents: 10, at: "2026-03-01T10:00:00Z" });
  ledger.record({ sku: "A", quantity: -3, unitCostCents: 10, at: "2026-03-01T11:00:00Z" });
  ledger.record({ sku: "B", quantity: 7, unitCostCents: 10, at: "2026-03-01T12:00:00Z" });
  assert.equal(ledger.onHand("A"), 7);
});

test("bad movements are rejected", () => {
  const ledger = createLedger();
  const base = { sku: "A", quantity: 1, unitCostCents: 10, at: "2026-03-01T10:00:00Z" };
  assert.throws(() => ledger.record({ ...base, quantity: 0 }), /quantity/);
  assert.throws(() => ledger.record({ ...base, unitCostCents: 1.5 }), /unitCostCents/);
  assert.throws(() => ledger.record({ ...base, at: "yesterday" }), /timestamp/);
});
