import { config } from "./config.js";

const formatters = new Map();

function formatterFor(locale, currency) {
  const key = `${locale}|${currency}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(locale, { style: "currency", currency });
    formatters.set(key, formatter);
  }
  return formatter;
}

/** Integer cents as money in the configured locale and currency. */
export function formatMoney(cents, { locale = config.locale, currency = config.currency } = {}) {
  if (!Number.isInteger(cents)) throw new TypeError(`expected integer cents, got ${cents}`);
  return formatterFor(locale, currency).format(cents / 100);
}

/** Tax on an amount, rounded half away from zero to the cent. */
export function taxOn(cents, rate = config.taxRate) {
  const exact = cents * rate;
  return Math.sign(exact) * Math.round(Math.abs(exact));
}
