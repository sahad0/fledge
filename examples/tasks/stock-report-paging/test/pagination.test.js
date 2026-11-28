import assert from "node:assert/strict";
import { test } from "node:test";

import { paginate } from "../src/pagination.js";

const numbers = (count) => Array.from({ length: count }, (_, i) => i + 1);

test("page 1 starts at the first item", () => {
  const result = paginate(numbers(45), { page: 1, pageSize: 20 });
  assert.deepEqual(result.items, numbers(20));
  assert.equal(result.page, 1);
  assert.equal(result.hasNext, true);
});

test("the last page holds the remainder", () => {
  const result = paginate(numbers(45), { page: 3, pageSize: 20 });
  assert.deepEqual(result.items, [41, 42, 43, 44, 45]);
  assert.equal(result.totalPages, 3);
  assert.equal(result.hasNext, false);
});

test("a list that divides evenly has no empty trailing page", () => {
  const last = paginate(numbers(40), { page: 2, pageSize: 20 });
  assert.deepEqual(last.items, numbers(40).slice(20));
  assert.equal(last.totalPages, 2);
  assert.equal(last.hasNext, false);
});

test("an empty list has no pages", () => {
  const result = paginate([], { page: 1 });
  assert.deepEqual(result.items, []);
  assert.equal(result.totalPages, 0);
  assert.equal(result.hasNext, false);
});

test("a page past the end is empty", () => {
  const result = paginate(numbers(5), { page: 4, pageSize: 2 });
  assert.deepEqual(result.items, []);
  assert.equal(result.totalPages, 3);
  assert.equal(result.hasNext, false);
});

test("page numbers below 1 are rejected", () => {
  assert.throws(() => paginate(numbers(5), { page: 0 }), RangeError);
  assert.throws(() => paginate(numbers(5), { page: -1 }), RangeError);
  assert.throws(() => paginate(numbers(5), { page: 1.5 }), RangeError);
});

test("page sizes outside 1 to 100 are rejected", () => {
  assert.throws(() => paginate(numbers(5), { pageSize: 0 }), RangeError);
  assert.throws(() => paginate(numbers(5), { pageSize: 101 }), RangeError);
});
