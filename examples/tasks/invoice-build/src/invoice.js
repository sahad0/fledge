import { config } from "./config.js";
import { formatMoney, taxOn } from "./money.js";
import { nextInvoiceNumber } from "./numbering.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function addDays(isoDate, days) {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * @param {{ customer: string, issuedOn: string, lines: { description: string, quantity: number, unitCents: number }[] }} input
 */
export function buildInvoice({ customer, issuedOn, lines }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issuedOn)) throw new Error(`issuedOn must be YYYY-MM-DD, got ${issuedOn}`);
  if (lines.length === 0) throw new Error("an invoice needs at least one line");

  const priced = lines.map((line) => {
    const amountCents = line.quantity * line.unitCents;
    return { ...line, amountCents, amount: formatMoney(amountCents) };
  });
  const subtotalCents = priced.reduce((sum, line) => sum + line.amountCents, 0);
  const taxCents = taxOn(subtotalCents);
  const totalCents = subtotalCents + taxCents;

  return {
    number: nextInvoiceNumber(),
    customer,
    issuedOn,
    dueOn: addDays(issuedOn, config.dueDays),
    lines: priced,
    subtotalCents,
    taxCents,
    totalCents,
    subtotal: formatMoney(subtotalCents),
    tax: formatMoney(taxCents),
    total: formatMoney(totalCents),
  };
}
