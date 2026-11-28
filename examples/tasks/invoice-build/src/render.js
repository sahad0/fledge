const WIDTH = 48;

const row = (left, right) => `${left}${" ".repeat(Math.max(1, WIDTH - left.length - right.length))}${right}`;

/** A plain-text invoice for email bodies and the print preview. */
export function renderText(invoice) {
  const lines = [
    `Invoice ${invoice.number}`,
    `To: ${invoice.customer}`,
    `Issued ${invoice.issuedOn}, due ${invoice.dueOn}`,
    "-".repeat(WIDTH),
    ...invoice.lines.map((line) => row(`${line.quantity} x ${line.description}`, line.amount)),
    "-".repeat(WIDTH),
    row("Subtotal", invoice.subtotal),
    row("Tax", invoice.tax),
    row("Total", invoice.total),
  ];
  return `${lines.join("\n")}\n`;
}
