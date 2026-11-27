# error-handler

Global error handler for all n8n workflows. Catches failures, classifies errors, logs to Google Sheets, and sends Telegram alerts.

## Purpose

Set as n8n's Error Workflow (Settings > Error Workflow) to catch all workflow failures. Provides:
- Error classification by type and severity
- Persistent logging to FailedItems Google Sheet
- Telegram alerts with color-coded severity
- CODE RED alerts for watchdog failures (8-hour Task Resolver) — these also continue into normal logging + alerts
- Long message chunking for Telegram's 4096 char limit

**Alerting (runner-proof + email):** every failure fires on **both Telegram and email** (email reuses the Gmail OAuth credential). A `Runner/Infra Down?` branch sends an **expression-only** alert (no Code node) so it survives task-runner outages — the normal Code-node pipeline can't. Regex must be plain JS (no inline `(?i)` flag). Part of the lab's active safety net → see `../13_n8n-ops-center/docs/external-heartbeat.md`.

## Error Classification

**Structured signal first, text second.** `error.httpCode` is carried by every `NodeApiError` and
is unambiguous; substring matching is not, and getting this backwards cost months (below). Text
matching remains the fallback for `NodeOperationError`, which carries no code.

| Type | Severity | Retryable | Trigger |
|------|----------|-----------|---------|
| `handler_blind` | critical | No | **This workflow** could not find the error in the trigger payload. A failed trigger with an empty `trigger.error` says so and gets the action `open_the_failed_trigger` |
| `auth_error` | critical | No | `401`/`403`, credential issues |
| `rate_limit` | high | Yes | `429`, quota exceeded |
| `config_error` | high | No | `404` (a wrong id, never a transient), or a node parameter never set (`columns.schema is required`, *Could not get parameter*) |
| `network_error` | high | Yes | `5xx`/`522`/`408`/`ECONN*`, timeout, *timed out*, task runner not matched |
| `llm_schema_error` | high | Yes | "doesn't fit required format", "output parser", "failed to parse" |
| `validation_error` | medium | No | `400`, missing required fields |
| `parse_error` | medium | No | Invalid JSON, syntax errors |
| `resource_error` | critical | No | Out of memory/disk |
| `unknown` | medium | No | Unclassified errors |

Non-retryable rows are written with `status: needs_review`, not `pending_retry` — the resolver
selects on **both** `status === 'pending_retry'` and `is_retryable === true`, and `status` used to
be hardcoded for every row regardless of type. Two retryable runs are `needs_review` too: a
sub-workflow run (`execution_mode: integrated`), and the resolver's own run (`is_resolver_failure`, the one
place its name is spelled). The resolver never retries a sub-workflow run alone. If its parent failed, the
parent's retry re-runs it. If the parent went on, the failure waits for a person, because the handler runs
while the parent is still running and cannot tell the two cases apart. A failed retry (`execution_mode:
retry`) is `retry_failed`: the original's row counts the attempt, and queuing the retry too would fork it.

**A sub-workflow's failure is a flag, not a type.** The parent's error carries the child's
`workflowId`/`executionId`, and the child's own run already alerted with the cause. The parent row keeps
the error's own type (a child's 429 still auto-retries the parent, a child's dead credential still
alerts once). Only its Telegram text shrinks, to one line naming where the parent stopped and the child's
execution. The email keeps the full message. `FailedItems` has no `child_*` column, so the row does not
carry the child's ids.

### Absence is not a diagnosis

The extraction fallback used to be the sentence *"LLM output did not match required schema"*, and
the `llm_schema_error` branch matched that exact string — one n8n **never emits**. The handler
invented a symptom and then diagnosed it. Combined with reading `$json.error` (n8n nests it at
`$json.execution.error`), extraction found nothing on *every* failure, so **100% of rows were
labelled `llm_schema_error`, retryable** — for months. Everything downstream agreed, because
everything downstream reads this one field.

Three rules earned by that, all load-bearing:

1. **A missing value may become `unknown`; it may never become a specific cause.** If the handler
   cannot see the error, that *is* the incident → `handler_blind`, which names the payload keys it
   did find, so the next n8n upgrade that moves the shape says so on day one. The same holds for
   the alert's fields: an attachment count no node reported is unknown, and the alert prints the
   attachment and LLM-call lines only for a failed node with a known cost.
2. **`llm_schema_error` must stay above `parse_error` and `validation_error`.** *"doesn't fit
   required format"* contains `required`, and *"failed to parse"* contains `parse` — either branch
   swallows it, and the type silently goes back to being unreachable.
3. **Non-retryable is what makes a defect visible.** `upkeep-digest` only promotes an
   already-non-retryable signature, so a wrong `is_retryable` hides a bug rather than merely
   mislabelling it.

Verified against the 285-failure retained corpus on 2026-08-12: `llm_schema_error` **0**,
`network_error` 108, `rate_limit` 68, `config_error` 53, `validation_error` 29, `unknown` 24,
`parse_error` 2 — across 36 distinct fingerprints, where the old code produced one signature
per node.

### Telegram alerts are HTML, escaped in the Telegram node

`Format Telegram Alert` outputs raw text, and the email gets it unchanged. Every Telegram node sets
`parse_mode: HTML` and escapes `& < >` in each interpolated value. The runner-proof alert stays
expression-only. The root rule and why it matters: root `CLAUDE.md`, *Telegram text*.

### A dead credential: one Telegram alert, and no alert path through it

`auth_error` covers `401`/`403` and the dead-key texts that carry no such code: a revoked Google
OAuth ("needs to be reconnected", no `httpCode`) and a bad Gemini key (a `400`). The classifier
names the `credential` (from the message, else the failed node).

- **One plain Telegram alert per credential**, saying what to reconnect. Every workflow using it
  fails on its next run; the repeats are logged and emailed, not sent to Telegram. The memory is
  the n8n data table `dead_credentials` (`credential`, `last_seen`), which needs no credential of
  its own. A spell ends after 36 h with no failure from that credential.
- **Nothing on the alert path may depend on the credential that died.** `Append to FailedItems`,
  both Telegram senders and the email continue on error, and `Format Telegram Alert` reads
  `Prepare & Classify Error` by name, never `$json`. Until 2026-10-27 a dead Sheets credential
  failed `Append to FailedItems` first and every alert behind it was lost (2026-10-23 onwards).
- A dead Telegram credential can only reach email; a dead Gmail credential only Telegram.

## Bindings and open points

- 21 of 22 active workflows carry an `errorWorkflow`. Keep it that way: an unbound workflow
  produces no `FailedItems` row, so the handler, the 8-hour resolver and the UPKEEP section never
  see it.
- The handler itself is unbound on purpose (self-binding would loop). Its own failures are
  therefore not logged. If that matters, bind it to a second, minimal handler.
- The handler retries nothing itself. A rate-limited run gets its `FailedItems` row like every
  other failure, and the resolver retries it. smart-folder2table and any-file2json-converter do not
  yet wait out a per-minute 429 in the flow through `shared/llm-rate-limit.json`, as smart-table-fill
  and the organizer do.
- The resolver (`11_8-hours-incident-resolver`) is active since 2026-11-27.
- A sub-workflow failure its parent went past is never retried automatically, for example
  `smart-CRM-fill` calling `contact-memory-update` without waiting. It has three cases: the parent
  failed (its retry covers it), the parent went on and the child is a side-effect write (a retry would
  be right), and the parent is a harness or only wanted the result (a retry wastes calls). To tell
  them apart, the resolver would read the parent's status at retry time
  (`data.parentExecution.executionId`).

## LLM Cost Estimation

Calculates expected Groq/Google API calls for retry scheduling (rate-limit awareness). Cost varies by failed node - earlier failures = more work remaining.

## Setup

1. Import workflows/010-error-handler.json into n8n
2. Configure credentials (Google Sheets, Telegram)
3. Create `FailedItems` sheet with headers (see workflow sticky note)
4. Activate workflow
5. Set as Error Workflow in n8n Settings

Full guide: [docs/setup-guide.md](docs/setup-guide.md)

## Node Edits After Import

Settings cleared on import that must be re-selected manually:

| Node | Setting | Value |
|------|---------|-------|
| **Append to FailedItems** | Document | Your FailedItems spreadsheet |
| **Append to FailedItems** | Sheet | `FailedItems` |
| **Append to FailedItems** | Column to Match On | `execution_id` |
| **Send Telegram Alert** | Chat ID | `YOUR_CHAT_ID_1` |
| **CODE RED Alert** | Chat ID | `YOUR_CHAT_ID_1` |

## Recurrence → the morning UPKEEP section

`Prepare & Classify Error` also computes a **`fingerprint`** — `hash(workflow_id + failed_node +
normalised message)` — and writes it, with `error_signature`, to `FailedItems`. A failure that
repeats byte-identically is a defect, not an incident, and this is the only thing in the lab that
can tell the difference.

`workflows/upkeep-digest.json` is the briefing plugin that renders them. It **groups at read
time and never counts into a column**: failures arrive in bursts, Sheets read-then-write is not
atomic, and an upsert could reset a status a human set. Events are counted; state is stored.

Two rules that are easy to get wrong:

- **Recurrence promotes, it never demotes.** Repeating identically is not evidence of a defect —
  rate limits and runner timeouts do exactly that, and are what retry exists for. Recurrence may
  lift an already-non-retryable error to "defect"; the classifier keeps the veto.
- **`FailedItems` needs the `fingerprint` and `error_signature` headers.** The append uses
  `autoMapInputData`, which silently drops fields with no matching column.

Design, corpus evidence and the staged plan: [docs/upkeep-tasks-spec.md](docs/upkeep-tasks-spec.md).

## Dependencies

- Google Sheets (FailedItems logging; `upkeep-digest` also reads the `Tasks` tab in the
  Billing_Ledger document — two different spreadsheets)
- Telegram (alerts)
- Works with: `11_8-hours-incident-resolver`, `05_daily-briefing` (plugin seam),
  `16_commitments-ledger` (the `Tasks` table and the tap handler)
