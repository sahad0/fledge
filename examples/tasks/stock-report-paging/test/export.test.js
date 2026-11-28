import assert from "node:assert/strict";
import { test } from "node:test";

import { exportCsv } from "../src/export.js";
import { createLedger } from "../src/ledger.js";
import { seededLedger } from "./fixtures.js";

const ids = (csv) =>
  csv
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => Number(line.split(",")[0]));

test("the export has every movement exactly once, oldest first", () => {
  for (const count of [1, 99, 100, 101, 250]) {
    const csv = exportCsv(seededLedger(count));
    assert.deepEqual(ids(csv), Array.from({ length: count }, (_, i) => i + 1), `${count} movements`);
  }
});

test("an empty ledger exports only the header", () => {
  assert.equal(exportCsv(createLedger()), "id,date,sku,quantity,unit_cost_cents,note\n");
});

test("notes with commas and quotes are quoted", () => {
  const ledger = createLedger();
  ledger.record({ sku: "WASHER", quantity: 5, unitCostCents: 2, at: "2026-03-03T10:00:00Z", note: 'Bay 4, "returns"' });
  assert.equal(exportCsv(ledger).split("\n")[1], '1,2026-03-03,WASHER,5,2,"Bay 4, ""returns"""');
});
