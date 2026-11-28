import { formatCents } from "./money.js";
import { DEFAULT_PAGE_SIZE, paginate } from "./pagination.js";

const signed = (n) => (n > 0 ? `+${n}` : String(n));

function toRow(m) {
  return {
    id: m.id,
    date: m.at.slice(0, 10),
    sku: m.sku,
    quantity: signed(m.quantity),
    value: formatCents(m.quantity * m.unitCostCents),
    note: m.note ?? "",
  };
}

/**
 * The movement report as the handheld screen shows it: one page of rows plus the paging line.
 * @param {ReturnType<import("./ledger.js").createLedger>} ledger
 * @param {{ sku?: string, page?: number, pageSize?: number }} [options]
 */
export function movementReport(ledger, { sku, page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  const movements = ledger.list(sku);
  const result = paginate(movements, { page, pageSize });
  const pages = result.totalPages + 1;

  return {
    title: sku === undefined ? "All movements" : `Movements for ${sku.trim().toUpperCase()}`,
    rows: result.items.map(toRow),
    pageLabel: `Page ${page} of ${pages}`,
    hasNext: result.hasNext,
    onHand: sku === undefined ? null : ledger.onHand(sku),
  };
}
