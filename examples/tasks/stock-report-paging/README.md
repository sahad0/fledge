# Stock ledger

The stock ledger records every movement of goods in and out of the warehouse and produces the
movement report the floor staff read on the handheld screens, plus a CSV export for accounts.

No dependencies. Node's built-in test runner: `npm test`.

## Layout

- `src/ledger.js`: the in-memory ledger. Production backs it with the warehouse database; the
  shape of a movement is the same.
- `src/pagination.js`: paging shared by the report screen and the export.
- `src/report.js`: the movement report, one page at a time.
- `src/export.js`: the CSV export for accounts.
- `src/money.js`: formatting integer cents.

## Conventions

- Quantities are integers: positive for goods in, negative for goods out.
- Money is integer cents everywhere. Format only at the edge (`src/money.js`).
- Timestamps are ISO 8601 strings in UTC.
- Pages are numbered from 1, the way the report screen shows them. The default page size is 20 and
  the largest is 100.
