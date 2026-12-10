# Factory attendance punch API (HR integration)

The HR vendor is not connected yet. This endpoint is ready for that integration
and is the only factory route that does not use a portal session.

- **Endpoint:** `POST /api/factory/ingest/punch`
- **Auth:** `x-factory-punch-key: <API key>` (issued once on the Shifts/Attendance
  screen by a factory administrator; only its SHA-256 hash is stored)
- **Content type:** `application/json`
- **Max batch:** 1000 punches
- **Idempotent:** replaying the same punch never creates a duplicate. The same
  payload also returns the original `import_id` instead of importing twice.

## Single punch

```json
{
  "employee_code": "SEPL-E0001",
  "punched_at": "2026-12-10 17:55:00",
  "direction": "in",
  "source_event_id": "HR-2026-12-10-0001"
}
```

## Batch

```json
{
  "records": [
    {
      "employee_code": "SEPL-E0001",
      "punched_at": "2026-12-10T17:55:00+05:30",
      "direction": "in",
      "source_event_id": "HR-2026-12-10-0001"
    },
    {
      "employee_code": "SEPL-E0001",
      "punched_at": "2026-12-11T06:05:00+05:30",
      "direction": "out",
      "source_event_id": "HR-2026-12-11-0002"
    }
  ]
}
```

## Fields

| Field | Required | Notes |
| --- | --- | --- |
| `employee_id` | one of | Factory employee UUID. |
| `employee_code` | one of | Employee code, case-insensitive. Use this when UUIDs are unavailable. |
| `punched_at` | yes | ISO-8601 with timezone (`2026-12-10T17:55:00+05:30`) or `YYYY-MM-DD HH:mm[:ss]` interpreted as IST. |
| `direction` | yes | `in` or `out`. |
| `source_event_id` | recommended | The HR vendor's punch id. Strongly recommended for deduplication; without it a re-sent identical timestamp/direction is still deduplicated. |
| `raw` | no | Any small vendor payload to retain for audit. |

If the API key is scoped to a department, employees outside that department are
rejected. Invalid rows reject the whole batch with `details` listing each index.

## Responses

`201` (new import) / `200` (replay):

```json
{
  "success": true,
  "source": "HR vendor",
  "received": 2,
  "imported_count": 2,
  "skipped_count": 0,
  "already_imported": false,
  "import_id": "…"
}
```

- `400` invalid JSON, missing fields, unknown/inactive employee, or >1000 rows.
- `401` missing/unknown/inactive API key.
- `500` storage failure.

Punches are append-only. Corrections are requested separately and need a second
approver; the original punches always stay visible in punch and audit history.
