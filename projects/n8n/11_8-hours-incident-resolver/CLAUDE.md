# 8-Hour Task Resolver

Auto-retries failed workflow executions logged in FailedItems sheet every 8 hours.

## Flow

```
Every 8 Hours → Read FailedItems → Prepare Items → Loop Over Items
                                        ↓
                              (assign _rowIndex, filter pending_retry, sort DESC)
```

**Per item in loop:**
```
retry_count < 3?
├─ YES → Wait (60 s, none before the first) → Execute Retry via API → (poll only if unfinished) → If Success?
│                                                              ├─ YES → Archive → Delete → Loop
│                                                              └─ NO  → Update retry_count → Loop
└─ NO  → Mark Escalated → Update Sheet → Telegram Alert → Loop
```

## Row Index Pattern (v6)

**Why `_rowIndex`?** Google Sheets delete shifts rows up. Without tracking original row numbers, deleting row 5 makes former row 6 become new row 5, causing wrong deletions.

**Solution:**
1. Assign `_rowIndex` at fetch time, from the `row_number` the read reports
2. Sort DESC before processing (delete row 10 first, then row 5)
3. The delete takes it as `startIndex` (with `numberToDelete: 1`). The node ignores any other key: until
   2026-11-27 it was `options.startRowNumber`, so every delete hit the default, row 2.

The "Prepare Items" node does all three: assigns indices, filters, and sorts in one step.

---

## CRITICAL: Use n8n API Retry Only

**DO NOT replace with Execute Workflow nodes.** The resolver uses:
```
POST /api/v1/executions/{execution_id}/retry
```

- **API Retry** preserves original trigger data (Gmail message, webhook payload)
- **Execute Workflow** loses trigger context - the retry would start with empty input
- The body sends `loadWorkflow: true`: the retry runs the workflow as saved now, so a fix landed since
  the failure applies (a probe on 2026-11-27 retried a failed run after its throw was removed, and it succeeded).
  The response's `workflowData` is always the failed run's snapshot, so it cannot show which version
  ran. The first live pass (2026-11-28) retried 23689 as 23799: `success`, archived, row deleted.
- **The call waits for the run and returns it**, so the response's `status` is the outcome. Never poll
  the new run for success: a workflow with `saveDataSuccessExecution: none` deletes it on success, and
  a GET returns 404. The original run's `retrySuccessId` is the signal that survives, and the poll
  reads it for the rare retry that comes back unfinished.

**What it picks up is decided upstream.** The error handler writes `status`, and the resolver selects
`pending_retry` + `is_retryable`. A sub-workflow run and the resolver's own run arrive as
`needs_review` (`10_error-handler/CLAUDE.md`). The live workflow must be named `8-hour Task
Resolver`, because that name is how the handler recognizes the resolver's own failures. The `status`
values are `pending_retry` (queued), `needs_review` (a person decides), `retry_failed` (one failed
attempt, counted on the original's row), `escalated` (three retries spent) and `outdated` (too old to retry: on 2026-11-27, the 234-row backlog of runs n8n had already
pruned or that no longer need retrying).

**A workflow the resolver may retry must be safe to run twice.** A retry replays the whole run,
including every write that already went through before the failure. So each write either matches
what is there (an upsert on a key, a label, a set) or checks first and skips what is already done:
04's `Find Filed Copy` before its Drive upload, smart-table-fill's `writeContactData` matching the row
by email under a lock. A write that creates something on every call duplicates it on every retry.

---

## Setup

### 1. Create n8n API Key

1. n8n Settings → n8n API → Create an API Key
2. Copy the key immediately (shown only once)

### 2. Create Header Auth Credential

1. Credentials → Add Credential → Header Auth
2. Configure:
   - **Name:** `n8n API`
   - **Name (header field):** `X-N8N-API-KEY`
   - **Value:** `<your API key>`

### 3. Link Credential

Open workflow and select the "n8n API" credential in both HTTP Request nodes:
- "Execute Retry via API"
- "Poll Execution Status"

Every other placeholder needs a live value too: `YOUR_N8N_INSTANCE` in both URLs,
`YOUR_FAILEDITEMS_SHEET_ID`, `YOUR_ALLTIME_LOGS_SHEET_ID`, `YOUR_CHAT_ID_1`, and the Sheets and Telegram
credentials. An import that skips one stays broken without a word, and the live copy did until
2026-11-27.

### 4. Set Error Handler as Default

Settings → Error Workflow → Select "Error Handler"

---

## Networking

| Setup | URL |
|-------|-----|
| **Railway / Cloud** | External URL (e.g., `https://your-app.up.railway.app`) |
| Docker Desktop | `http://host.docker.internal:5678` |
| Docker Linux | `http://172.17.0.1:5678` |
| Native install | `http://localhost:5678` |

**Current:** Railway (`https://YOUR_N8N_INSTANCE.up.railway.app`)

---

## Troubleshooting

### "ECONNREFUSED ::1:5678"
n8n is in Docker but URL uses localhost. Change to `host.docker.internal:5678`.

### API returns 401 Unauthorized
API key invalid or credential not linked. Recreate API key and re-link credential.

### Execution times out
The retry call itself waits up to 10 min (`Execute Retry via API` timeout); past that the node fails and
the resolver's own run alerts CODE RED. A retry that comes back unfinished (a Wait over 65 s) is polled
for 5 min (`POLL_DEADLINE_MS` in "Evaluate Poll"), then counts as a failed attempt.

### Retry starts but fails again
Underlying issue not resolved. Check the new execution's error for root cause.

### Items incorrectly archived (pre-v6)
If items were deleted despite failed retry, check All-Time Logs for `execution_status: "error"` entries - these were incorrectly archived due to earlier bugs.
