# Invoice kit

Builds invoices and renders them as text for emails and the print preview. Used by the billing
worker; no dependencies.

```sh
npm test
```

## Configuration

Settings live in `config/`. `defaults.json` holds the production values; a file named after
`NODE_ENV` (such as `test.json`) overrides any of them. The test script loads `config/test.env`,
which sets `NODE_ENV=test`, so tests run with `config/test.json` applied.

| Setting | Meaning |
| --- | --- |
| `locale` | BCP 47 language tag used to format money, such as `en-GB` |
| `currency` | ISO 4217 code, such as `GBP` |
| `taxRate` | Fraction added on top of the subtotal |
| `dueDays` | Days from issue to due date |
| `numberPrefix` | Text before the invoice number |

## Modules

- `src/invoice.js`: `buildInvoice` prices the lines, adds tax and assigns the next number.
- `src/numbering.js`: the invoice number sequence for this process.
- `src/money.js`: money formatting and tax rounding.
- `src/render.js`: the plain-text layout.
