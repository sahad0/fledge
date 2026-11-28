import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { nextInvoiceNumber, resetInvoiceNumbers } from "../src/numbering.js";

beforeEach(() => resetInvoiceNumbers());

test("numbers count up from INV-0001", () => {
  assert.equal(nextInvoiceNumber(), "INV-0001");
  assert.equal(nextInvoiceNumber(), "INV-0002");
});

test("the sequence can restart from any number", () => {
  resetInvoiceNumbers(120);
  assert.equal(nextInvoiceNumber(), "INV-0120");
});

test("restarting below 1 is refused", () => {
  assert.throws(() => resetInvoiceNumbers(0), RangeError);
});
