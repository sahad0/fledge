// Sample workspaces for mock mode. `before` is the workspace at session start, `after` what is on
// disk now; a missing side means the file did not exist.

export type FileMap = Record<string, string>;

const TASK_REFUND = JSON.stringify(
  {
    id: "refund-endpoint",
    title: "Add a refund endpoint",
    instructions:
      "Add a POST /refunds endpoint to the payments API. A refund must reference a captured payment and cannot exceed what is left to refund.",
    checklist: ["Refund a captured payment", "Reject refunds above the remaining amount", "Only the payment's owner can refund", "All tests pass"],
    testCommand: "pytest -q",
    timeLimitMinutes: 60,
  },
  null,
  2,
);

const PAYMENTS_BEFORE = `from fastapi import APIRouter, HTTPException
from models.payment import Payment

router = APIRouter()


@router.post("/payments/{payment_id}/capture")
def capture(payment_id: str):
    payment = Payment.get(payment_id)
    if payment is None:
        raise HTTPException(404, "No such payment")
    return payment.capture()
`;

const PAYMENTS_AFTER = `from fastapi import APIRouter, HTTPException
from models.payment import Payment

router = APIRouter()


@router.post("/payments/{payment_id}/capture")
def capture(payment_id: str):
    payment = Payment.get(payment_id)
    if payment is None:
        raise HTTPException(404, "No such payment")
    if payment.captured:
        raise HTTPException(409, "Payment already captured")
    return payment.capture()


def remaining_refundable(payment: Payment) -> int:
    return payment.amount_minor - payment.refunded_minor
`;

const REFUNDS = `from fastapi import APIRouter, HTTPException
from models.payment import Payment

router = APIRouter()

@router.post("/refunds")
def create_refund(payment_id: str, amount_minor: int):
    payment = Payment.get(payment_id)
    if payment is None or not payment.captured:
        raise HTTPException(404, "No captured payment")
    remaining = payment.amount_minor - payment.refunded_minor
    if amount_minor > remaining:
        raise HTTPException(422, "Refund exceeds remaining amount")
    return payment.refund(amount_minor)

# TODO: only the payment's owner may refund
`;

const MODEL = `from dataclasses import dataclass


@dataclass
class Payment:
    id: str
    owner_id: str
    amount_minor: int
    refunded_minor: int = 0
    captured: bool = False

    _store = {}

    @classmethod
    def get(cls, payment_id: str) -> "Payment | None":
        return cls._store.get(payment_id)

    def capture(self) -> "Payment":
        self.captured = True
        return self

    def refund(self, amount_minor: int) -> "Payment":
        self.refunded_minor += amount_minor
        return self
`;

const AUTH = `def current_user_id(request) -> str:
    return request.headers.get("x-user-id", "")
`;

const TEST_PAYMENTS = `from models.payment import Payment


def test_capture_marks_payment_captured():
    payment = Payment(id="p1", owner_id="u1", amount_minor=1000)
    assert payment.capture().captured
`;

const TEST_REFUNDS = `import pytest
from fastapi import HTTPException

from api.refunds import create_refund
from models.payment import Payment


def make(amount=1000, refunded=0):
    payment = Payment(id="p1", owner_id="u1", amount_minor=amount, refunded_minor=refunded, captured=True)
    Payment._store["p1"] = payment
    return payment


def test_refund_captured_payment():
    make()
    assert create_refund("p1", 400).refunded_minor == 400


def test_rejects_refund_above_remaining():
    make(refunded=900)
    with pytest.raises(HTTPException):
        create_refund("p1", 200)


def test_partial_refunds_add_up():
    make()
    create_refund("p1", 300)
    assert create_refund("p1", 300).refunded_minor == 600
`;

const README = `# payments-api

A small payments service used for the refund exercise.

Run the tests with \`pytest -q\`.
`;

export const REFUND_WORKSPACE = {
  root: "C:\\Users\\you\\code\\payments-api",
  before: {
    "fledge.task.json": TASK_REFUND,
    "README.md": README,
    "requirements.txt": "fastapi==0.115.0\npytest==8.3.3\n",
    "api/__init__.py": "",
    "api/payments.py": PAYMENTS_BEFORE,
    "api/auth.py": AUTH,
    "models/__init__.py": "",
    "models/payment.py": MODEL,
    "tests/test_payments.py": TEST_PAYMENTS,
  } satisfies FileMap,
  after: {
    "fledge.task.json": TASK_REFUND,
    "README.md": README,
    "requirements.txt": "fastapi==0.115.0\npytest==8.3.3\n",
    "api/__init__.py": "",
    "api/payments.py": PAYMENTS_AFTER,
    "api/refunds.py": REFUNDS,
    "api/auth.py": AUTH,
    "models/__init__.py": "",
    "models/payment.py": MODEL,
    "tests/test_payments.py": TEST_PAYMENTS,
    "tests/test_refunds.py": TEST_REFUNDS,
  } satisfies FileMap,
  /** Who changed each file during the session, oldest first. */
  changedBy: {
    "api/payments.py": ["agent"],
    "api/refunds.py": ["agent", "agent"],
    "tests/test_refunds.py": ["agent", "human"],
  } as Record<string, ReadonlyArray<"agent" | "human">>,
};

export const ORDERS_FILES: FileMap = {
  "package.json": JSON.stringify({ name: "orders-service", type: "module", scripts: { test: "node --test" } }, null, 2) + "\n",
  "README.md": "# orders-service\n\nLists orders for the admin dashboard.\n",
  "src/orders.js": `export function listOrders(db, { limit = 50 } = {}) {\n  return db.orders.slice(0, limit);\n}\n`,
  "src/server.js": `import { listOrders } from "./orders.js";\n\nexport function handle(request, db) {\n  return listOrders(db);\n}\n`,
  "test/orders.test.js": `import test from "node:test";\nimport assert from "node:assert";\nimport { listOrders } from "../src/orders.js";\n\ntest("lists orders", () => {\n  assert.equal(listOrders({ orders: [1, 2, 3] }).length, 3);\n});\n`,
};

/** The workspace a mock interview room starts in. */
export const INTERVIEW_FILES: FileMap = {
  "fledge.task.json": JSON.stringify({ id: "interview-iv_sample", title: "Fix the refund rounding bug" }, null, 2) + "\n",
  "package.json": JSON.stringify({ name: "refunds", type: "module", scripts: { test: "node --test" } }, null, 2) + "\n",
  "src/refunds.js": `/** The amount to refund: a share of what was paid, in currency units. */\nexport function refund(paid, share) {\n  return Math.floor(paid * share * 100) / 100;\n}\n`,
  "test/refunds.test.js": `import test from "node:test";\nimport assert from "node:assert";\nimport { refund } from "../src/refunds.js";\n\ntest("refunds half", () => {\n  assert.equal(refund(10, 0.5), 5);\n});\n`,
};
