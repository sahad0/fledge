import assert from "node:assert/strict";
import { test } from "node:test";

import { subtotal, total } from "../src/cart.js";

const cart = [
  { price: 1250, quantity: 2 },
  { price: 499, quantity: 1 },
];

test("subtotal adds price times quantity", () => {
  assert.equal(subtotal(cart), 2999);
});

test("total adds tax and rounds to the cent", () => {
  assert.equal(total(cart, { taxRate: 0.08 }), 3239);
});

test("SAVE10 takes 10% off before tax", () => {
  assert.equal(total(cart, { discountCode: "SAVE10" }), 2699);
  assert.equal(total(cart, { discountCode: "SAVE10", taxRate: 0.08 }), 2915);
});

test("FLAT500 takes 5.00 off and never goes below zero", () => {
  assert.equal(total(cart, { discountCode: "FLAT500" }), 2499);
  assert.equal(total([{ price: 300, quantity: 1 }], { discountCode: "FLAT500" }), 0);
});

test("discount codes are case-insensitive", () => {
  assert.equal(total(cart, { discountCode: "save10" }), 2699);
});

test("an unknown discount code is an error", () => {
  assert.throws(() => total(cart, { discountCode: "FREE" }), /unknown discount code/i);
});
