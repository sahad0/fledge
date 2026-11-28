import { createLedger } from "../src/ledger.js";

/** A ledger with `count` movements of one SKU, one per hour from 1 March 2026, alternating in and out. */
export function seededLedger(count, sku = "BOLT-M6") {
  const ledger = createLedger();
  const start = Date.parse("2026-03-01T08:00:00Z");
  for (let i = 0; i < count; i += 1) {
    ledger.record({
      sku,
      quantity: i % 3 === 2 ? -4 : 10,
      unitCostCents: 125,
      at: new Date(start + i * 3_600_000).toISOString(),
    });
  }
  return ledger;
}
