import type { LibraryTask, Task } from "@fledge/core";

const task = (fields: Omit<Task, "checklist" | "testCommand"> & Partial<Pick<Task, "checklist" | "testCommand">>): Task => ({
  checklist: [],
  testCommand: "node --test",
  ...fields,
});

/** The practice library mock mode lists; a sample of what ships under examples/tasks. */
export const PRACTICE_TASKS: ReadonlyArray<LibraryTask> = [
  {
    id: "cart-rounding",
    folder: "cart-rounding",
    task: task({
      id: "cart-rounding",
      title: "Fix cart total rounding",
      summary: "Cart totals drift by a cent on some discounts. Find the cause and fix it with a test.",
      instructions: "Cart totals drift by a cent on some discounts.",
      kind: "bugfix",
      difficulty: "easy",
      stack: "Node.js, no dependencies",
      timeLimitMinutes: 30,
      checklist: ["Totals match to the cent", "A test covers the failing discount"],
    }),
  },
  {
    id: "orders-pagination",
    folder: "orders-pagination",
    task: task({
      id: "orders-pagination",
      title: "Paginate the orders list",
      summary: "The admin dashboard loads every order at once. Add cursor pagination to the handler.",
      instructions: "The admin dashboard loads every order at once. Add cursor pagination to listOrders and the handler, with tests.",
      kind: "feature",
      difficulty: "medium",
      stack: "Node.js, no dependencies",
      timeLimitMinutes: 45,
      checklist: ["Return a next cursor", "Keep the default page size at 50", "Tests cover the last page"],
    }),
  },
  {
    id: "stock-report-paging",
    folder: "stock-report-paging",
    task: task({
      id: "stock-report-paging",
      title: "Review the stock report change",
      summary: "A teammate's change pages the stock report. Review it, fix what is wrong and say why.",
      instructions: "A teammate's change pages the stock report. Review it and fix what is wrong.",
      kind: "review",
      difficulty: "medium",
      stack: "Python 3.12, pytest",
      timeLimitMinutes: 40,
      testCommand: "pytest -q",
    }),
  },
  {
    id: "flaky-scheduler",
    folder: "flaky-scheduler",
    task: task({
      id: "flaky-scheduler",
      title: "Find the flaky scheduler test",
      summary: "One scheduler test fails about one run in five. Find out why and make it reliable.",
      instructions: "One scheduler test fails about one run in five.",
      kind: "debug",
      difficulty: "hard",
      stack: "TypeScript, Node.js",
      timeLimitMinutes: 60,
    }),
  },
];
