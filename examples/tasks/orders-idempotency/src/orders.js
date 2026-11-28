import { HttpError } from "./http.js";

const CURRENCIES = new Set(["EUR", "GBP", "USD"]);
const MAX_ITEMS = 50;

function invalid(message) {
  return new HttpError(400, "invalid_order", message);
}

function validate(input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw invalid("The body must be an object.");
  }
  if (!CURRENCIES.has(input.currency)) throw invalid("currency must be one of EUR, GBP, USD.");
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > MAX_ITEMS) {
    throw invalid(`items must hold 1 to ${MAX_ITEMS} entries.`);
  }
  return {
    currency: input.currency,
    items: input.items.map((item, index) => {
      const { sku, quantity, priceCents } = item ?? {};
      if (typeof sku !== "string" || sku === "") throw invalid(`items[${index}].sku is required.`);
      if (!Number.isInteger(quantity) || quantity < 1) throw invalid(`items[${index}].quantity must be a positive integer.`);
      if (!Number.isInteger(priceCents) || priceCents < 0) throw invalid(`items[${index}].priceCents must be a non-negative integer.`);
      return { sku, quantity, priceCents };
    }),
  };
}

/**
 * @param {{ store: ReturnType<import("./store.js").createOrderStore>, gateway: { charge: Function }, clock: { now(): number } }} deps
 */
export function createOrderService({ store, gateway, clock }) {
  return {
    async createOrder(clientId, input) {
      const order = validate(input);
      const totalCents = order.items.reduce((sum, item) => sum + item.quantity * item.priceCents, 0);
      let charge;
      try {
        charge = await gateway.charge({ amountCents: totalCents, currency: order.currency, reference: clientId });
      } catch (error) {
        throw new HttpError(502, "payment_failed", `The payment gateway did not accept the charge: ${error.message}`);
      }
      return store.insert({
        clientId,
        ...order,
        totalCents,
        chargeId: charge.chargeId,
        createdAt: new Date(clock.now()).toISOString(),
      });
    },

    getOrder(clientId, id) {
      const order = store.get(id);
      if (order === null || order.clientId !== clientId) {
        throw new HttpError(404, "not_found", `No order ${id}.`);
      }
      return order;
    },
  };
}
