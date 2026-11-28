import assert from "node:assert/strict";
import { test } from "node:test";

import { createLedger } from "../src/ledger.js";
import { movementReport } from "../src/report.js";
import { seededLedger } from "./fixtures.js";

test("the first page shows the oldest movements", () => {
  const report = movementReport(seededLedger(45));
  assert.equal(report.rows.length, 20);
  assert.equal(report.rows[0].id, 1);
  assert.equal(report.rows[19].id, 20);
  assert.equal(report.pageLabel, "Page 1 of 3");
  assert.equal(report.hasNext, true);
});

test("the page label is right when the ledger fills its pages exactly", () => {
  const report = movementReport(seededLedger(40), { page: 2 });
  assert.equal(report.rows.at(-1).id, 40);
  assert.equal(report.pageLabel, "Page 2 of 2");
  assert.equal(report.hasNext, false);
});

test("rows are formatted for the screen", () => {
  const ledger = createLedger();
  ledger.record({ sku: "nut-m6", quantity: 1200, unitCostCents: 4, at: "2026-03-02T09:30:00Z" });
  ledger.record({ sku: "NUT-M6", quantity: -50, unitCostCents: 4, at: "2026-03-02T11:00:00Z", note: "Order 5512" });

  const report = movementReport(ledger, { sku: "nut-m6" });
  assert.equal(report.title, "Movements for NUT-M6");
  assert.deepEqual(report.rows, [
    { id: 1, date: "2026-03-02", sku: "NUT-M6", quantity: "+1200", value: "48.00", note: "" },
    { id: 2, date: "2026-03-02", sku: "NUT-M6", quantity: "-50", value: "-2.00", note: "Order 5512" },
  ]);
  assert.equal(report.onHand, 1150);
});
