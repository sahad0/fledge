import { config } from "./config.js";

let next = 1;

/** The next invoice number in this process: INV-0001, INV-0002, ... */
export function nextInvoiceNumber() {
  const number = `${config.numberPrefix}${String(next).padStart(4, "0")}`;
  next += 1;
  return number;
}

/** Restarts the sequence. Used by the yearly rollover job and by tests. */
export function resetInvoiceNumbers(start = 1) {
  if (!Number.isInteger(start) || start < 1) throw new RangeError("start must be a positive integer");
  next = start;
}
