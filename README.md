# Trip Expense Tracker

Web version of `Trip_26.xlsx`: a common pool with contributions, multi-currency expenses
(split among selected members, or everyone), pool currency exchanges, payouts, per-member
balances per currency and a reconciliation check. Seeded with the data from the workbook.

- `public/` – static app (no build step). Calculations live in `public/calc.js`.
- `api/data.js` – Vercel function storing the trip as one JSON document in Upstash Redis.
- `npm test` – checks the maths against the Excel's computed values, and the API.

## Configuration (Vercel environment variables)

| Variable | Purpose |
|---|---|
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis (set automatically when you connect an Upstash database in Vercel → Storage). `UPSTASH_REDIS_REST_URL/TOKEN` also work. |
| `EDIT_PIN` | Optional. If set, adding/editing requires this PIN (viewing does not). |
| `TRIP_KEY` | Optional. Redis key, default `trip:main`. |

Without a database the app still works, but data is saved only in each person's browser.

## Deploy

```bash
vercel deploy --prod
```
