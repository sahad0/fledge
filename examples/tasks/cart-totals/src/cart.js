// All amounts are integer cents.

/** Sum of price x quantity over the cart's items. */
export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

/**
 * The amount to charge: subtotal, minus the discount code if any, plus tax, rounded to a cent.
 * @param {{ price: number, quantity: number }[]} items
 * @param {{ discountCode?: string, taxRate?: number }} [options]
 */
export function total(items, options = {}) {
  const { taxRate = 0 } = options;
  const base = subtotal(items);
  // TODO: discount codes are not applied yet.
  return Math.round(base + base * taxRate);
}
