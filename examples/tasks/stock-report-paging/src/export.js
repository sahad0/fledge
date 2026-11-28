import { MAX_PAGE_SIZE, paginate } from "./pagination.js";

const HEADER = "id,date,sku,quantity,unit_cost_cents,note";

const csvField = (value) => {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/**
 * Every movement as CSV for accounts, read page by page the same way the report screen reads them.
 * @param {ReturnType<import("./ledger.js").createLedger>} ledger
 * @param {string} [sku]
 */
export function exportCsv(ledger, sku) {
  const movements = ledger.list(sku);
  const lines = [HEADER];
  // start at 0, starting at 1 loses the first page
  for (let page = 0; ; page++) {
    const { items } = paginate(movements, { page, pageSize: MAX_PAGE_SIZE });
    if (items.length === 0) break;
    for (const m of items) {
      lines.push([m.id, m.at.slice(0, 10), m.sku, m.quantity, m.unitCostCents, m.note].map(csvField).join(","));
    }
  }
  return `${lines.join("\n")}\n`;
}
