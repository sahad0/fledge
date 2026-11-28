/** 123456 -> "1,234.56"; -500 -> "-5.00". */
export function formatCents(cents) {
  if (!Number.isInteger(cents)) throw new TypeError(`expected integer cents, got ${cents}`);
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = String(abs % 100).padStart(2, "0");
  return `${sign}${whole}.${fraction}`;
}
