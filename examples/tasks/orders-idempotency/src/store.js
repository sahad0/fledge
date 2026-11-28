/** In-memory order storage. Production uses the same interface over Postgres. */
export function createOrderStore() {
  const orders = new Map();
  let next = 1;
  return {
    insert(order) {
      const id = `ord_${String(next++).padStart(6, "0")}`;
      const saved = { id, ...order };
      orders.set(id, saved);
      return saved;
    },
    get(id) {
      return orders.get(id) ?? null;
    },
    count() {
      return orders.size;
    },
  };
}
