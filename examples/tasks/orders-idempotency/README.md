# Orders API

A small HTTP service that takes orders from partner shops, charges them through the payment
gateway and stores them. Built on `node:http` with no dependencies.

```sh
npm start     # http://127.0.0.1:3000, with a fake gateway and the demo API key "demo-key"
npm test
```

## Endpoints

All requests need an `X-Api-Key` header. Bodies are JSON.

| Method and path | Result |
| --- | --- |
| `GET /health` | `200 { "ok": true }`, no key needed |
| `POST /orders` | `201` with the order. Body: `{ "currency": "EUR", "items": [{ "sku", "quantity", "priceCents" }] }` |
| `GET /orders/:id` | `200` with the order, or `404` if it belongs to another client |

Errors always look like `{ "error": { "code": "snake_case_code", "message": "Human words." } }`.

| Status | Codes |
| --- | --- |
| 400 | `invalid_json`, `invalid_order` |
| 401 | `unauthorized` |
| 404 | `not_found` |
| 413 | `body_too_large` |
| 502 | `payment_failed` |

## Code conventions

- `src/app.js` wires the routes. Handlers stay thin and call services in `src/orders.js`.
- Services get their collaborators (store, gateway, clock) passed in by `createApp`. Nothing
  reads `Date.now()` or creates a gateway on its own, so tests can control both.
- Throw `HttpError` for anything the client should see; `sendError` turns it into the error body.
  Anything else becomes a `500 internal` and is logged.
- Header names are lowercase in code, as Node gives them.
- Every API client's data is separate. Use the `clientId` that `authenticate` returns, never the
  raw key.
