# error-handler Flow

```
Error Trigger → Runner/Infra Down? ──TRUE──┬─> 🚨 Runner-Proof Alert (Telegram)
                       │                   └─> 📧 Runner-Proof Email (Gmail)
                     FALSE                      [both expression-only, no Code node]
                       ▼
            Prepare & Classify Error → Is Resolver Failure?
                                                          │
                                                TRUE ──> CODE RED Alert
                                                  │   (TRUE also continues below)
                                                FALSE
                                                  ▼
                                         Append to FailedItems   (continues on error)
                                                          │
                                                 Check Dead Credential ──TRUE──> Recall ─> Remember Dead Credential
                                                          │ FALSE                            │
                                                Format Telegram Alert <──────────────────────┘
                                                          │ ──> 📧 Email Alert (Gmail, full message)
                                                          │
                                                 Split Long Message
                                                          │
                                                  Loop Over Chunks ⇄ Send Telegram Alert  [chunks 1/N]
```

## Key Nodes

| Node | Purpose |
|------|---------|
| **Error Trigger** | n8n's built-in error trigger - receives all workflow failures |
| **Runner/Infra Down?** | IF (expression-only). Regex-matches the raw error message for task-runner/timeout signatures (`task request timed out`, `task runner`, `not ready`, `at capacity`, `task broker`). TRUE → runner-proof alert; FALSE → normal pipeline |
| **🚨 Runner-Proof Alert** | Telegram alert built with **expressions only** (no Code node). Survives a task-runner outage — the normal pipeline can't, because it starts with Code nodes that time out when the runner is down |
| **📧 Runner-Proof Email** | Same runner-proof alert via Gmail (reuses the `Gmail OAuth` credential; recipient `YOUR_ALERT_EMAIL`). Parallel to the Telegram node off the TRUE branch, so both get the raw error data |
| **📧 Email Alert** | Mirrors the normal rich alert to email. Fed from `Format Telegram Alert` (`fullMessage`) so it sends the complete message in one email (no 4096-char chunking). Reuses `Gmail OAuth` |
| **Label Alert Email → Archive Alert Email** | Both alert emails get the `n8n-alert` label (`YOUR_ALERT_LABEL_ID`) and leave the inbox: the email is the record, Telegram the live channel. Both continue on error |
| **Prepare & Classify Error** | Single Code node: extracts execution context (failed node, error message, retry_input, attachment count), then classifies error type/severity/retryability, calculates LLM cost estimate |
| **Is Resolver Failure?** | Checks if the 8-hour Task Resolver itself failed (watchdog scenario) |
| **CODE RED Alert** | Immediate critical alert; the TRUE branch also continues into FailedItems logging + the rich Telegram/email alerts |
| **Append to FailedItems** | Logs to Google Sheets with upsert on execution_id. Continues on error, so a dead Sheets credential cannot swallow the alert |
| **Check Dead Credential** | `error_type` is `auth_error` → look up the dead credential |
| **Recall / Remember Dead Credential** | Data table `dead_credentials`: when this credential last failed, then stamp it now |
| **Format Telegram Alert** | Builds message with severity emoji, and LLM cost info only for a node with a known cost. A sub-workflow's failure (`child_execution_id` set) gets one Telegram line naming where the parent stopped and the child's execution; the email keeps the full message. A dead credential gets one plain "reconnect X" message the first time in 36 h, and nothing on Telegram after |
| **Split Long Message** | Chunks messages over 4000 chars for Telegram limit; sends nothing when the message is empty |
| **Loop Over Chunks** | Sends each chunk as `[1/N]`, `[2/N]`, etc. |

> **Alert channels:** every failure now fires on **both Telegram and email**, reusing existing credentials — no SMTP/extra setup. The regex in `Runner/Infra Down?` must be plain JS (no inline `(?i)` flag — n8n rejects it); case-insensitivity is done via `.toLowerCase()` on the left value.

## Rate limits

The handler retries nothing itself. A rate-limited run gets its `FailedItems` row like every other
failure, and the 8-hour resolver retries it through the API. A per-minute 429 is best waited out in the
flow, as smart-table-fill and the organizer do through `shared/llm-rate-limit.json`.

## Output Fields (FailedItems Sheet)

```
timestamp | workflow_id | workflow_name | execution_id | execution_mode |
failed_node | retry_of | error_message | error_stack | error_name |
started_at | status | retry_count | error_type | severity |
is_retryable | suggested_action | retry_input | retry_params
```

## Credentials

- `CREDENTIAL_ID_GOOGLE_DRIVE` - Google Sheets OAuth for FailedItems logging
- `CREDENTIAL_ID_TELEGRAM_IMPORTANT` - Telegram bot for alerts
