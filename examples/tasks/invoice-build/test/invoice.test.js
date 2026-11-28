import assert from "node:assert/strict";
import { test } from "node:test";

import { buildInvoice } from "../src/invoice.js";

const consulting = {
  customer: "Harbour Analytics",
  issuedOn: "2026-02-10",
  lines: [
    { description: "Consulting hour", quantity: 3, unitCents: 12000 },
    { description: "Travel", quantity: 1, unitCents: 4550 },
  ],
};

test("lines are priced and tax is added", () => {
  const invoice = buildInvoice(consulting);
  assert.deepEqual(
    invoice.lines.map((line) => line.amount),
    ["$360.00", "$45.50"],
  );
  assert.equal(invoice.subtotalCents, 40550);
  assert.equal(invoice.taxCents, 3244);
  assert.equal(invoice.total, "$437.94");
});

test("the due date counts days across the end of the month", () => {
  assert.equal(buildInvoice(consulting).dueOn, "2026-03-12");
});

test("an invoice needs lines and a proper date", () => {
  assert.throws(() => buildInvoice({ ...consulting, lines: [] }), /at least one line/);
  assert.throws(() => buildInvoice({ ...consulting, issuedOn: "10/02/2026" }), /YYYY-MM-DD/);
});
