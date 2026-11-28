/**
 * Stand-in for the payment gateway client. The real one has the same `charge` method and rejects
 * when the gateway declines or cannot be reached.
 */
export function createFakeGateway() {
  const charges = [];
  return {
    charges,
    async charge({ amountCents, currency, reference }) {
      const chargeId = `ch_${charges.length + 1}`;
      charges.push({ chargeId, amountCents, currency, reference });
      return { chargeId };
    },
  };
}
