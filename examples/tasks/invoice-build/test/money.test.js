import assert from "node:assert/strict";
import { test } from "node:test";

import { formatMoney, taxOn } from "../src/money.js";

test("money uses the configured locale and currency", () => {
  assert.equal(formatMoney(123450), "$1,234.50");
  assert.equal(formatMoney(5), "$0.05");
});

test("an explicit locale and currency win over the configuration", () => {
  assert.equal(formatMoney(123450, { locale: "en-GB", currency: "GBP" }), "£1,234.50");
});

test("tax rounds half away from zero", () => {
  assert.equal(taxOn(1000, 0.08), 80);
  assert.equal(taxOn(1250, 0.002), 3);
  assert.equal(taxOn(-1250, 0.002), -3);
});

test("money needs integer cents", () => {
  assert.throws(() => formatMoney(12.5), TypeError);
});
