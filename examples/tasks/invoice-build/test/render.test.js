import assert from "node:assert/strict";
import { test } from "node:test";

import { buildInvoice } from "../src/invoice.js";
import { renderText } from "../src/render.js";

const order = {
  customer: "Corner Bakery",
  issuedOn: "2026-06-01",
  lines: [
    { description: "Oven service", quantity: 1, unitCents: 18900 },
    { description: "Door seal", quantity: 2, unitCents: 2475 },
  ],
};

test("amounts line up on the right edge", () => {
  const text = renderText(buildInvoice(order));
  const amountLines = text.split("\n").filter((line) => line.includes("$"));
  assert.equal(amountLines.length, 5);
  for (const line of amountLines) assert.equal(line.length, 48, line);
});

test("renders the whole invoice", () => {
  assert.equal(
    renderText(buildInvoice(order)),
    [
      "Invoice INV-0001",
      "To: Corner Bakery",
      "Issued 2026-06-01, due 2026-07-01",
      "------------------------------------------------",
      "1 x Oven service                         $189.00",
      "2 x Door seal                             $49.50",
      "------------------------------------------------",
      "Subtotal                                 $238.50",
      "Tax                                       $19.08",
      "Total                                    $257.58",
      "",
    ].join("\n"),
  );
});
