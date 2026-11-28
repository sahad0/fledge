// In-memory stock movements. Production backs this with the warehouse database; the shape of a
// movement is the same.

/**
 * @typedef {object} Movement
 * @property {number} id
 * @property {string} sku
 * @property {number} quantity  Positive for goods in, negative for goods out.
 * @property {number} unitCostCents
 * @property {string} at  ISO 8601, UTC.
 * @property {string} [note]
 */

export function createLedger() {
  /** @type {Movement[]} */
  const movements = [];
  let nextId = 1;

  return {
    /** @param {Omit<Movement, "id">} input */
    record({ sku, quantity, unitCostCents, at, note }) {
      if (typeof sku !== "string" || sku.trim() === "") throw new Error("sku is required");
      if (!Number.isInteger(quantity) || quantity === 0) {
        throw new Error("quantity must be a non-zero integer");
      }
      if (!Number.isInteger(unitCostCents) || unitCostCents < 0) {
        throw new Error("unitCostCents must be a non-negative integer");
      }
      if (Number.isNaN(Date.parse(at))) throw new Error(`invalid timestamp: ${at}`);
      const movement = { id: nextId++, sku: sku.trim().toUpperCase(), quantity, unitCostCents, at };
      if (note) movement.note = note;
      movements.push(movement);
      return movement;
    },

    /** Movements oldest first, optionally for one SKU. Ties keep the order they were recorded in. */
    list(sku) {
      const wanted = sku === undefined ? null : sku.trim().toUpperCase();
      return movements
        .filter((movement) => wanted === null || movement.sku === wanted)
        .sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);
    },

    onHand(sku) {
      const wanted = sku.trim().toUpperCase();
      let total = 0;
      for (const movement of movements) if (movement.sku === wanted) total += movement.quantity;
      return total;
    },
  };
}
