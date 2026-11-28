# n8n Operations Center - Mainflow Documentation

## Overview

Workflow monitoring and incident management via Telegram for the home lab automation system.

**Workflow ID:** (assigned after import)
**Node Count:** 22 (including 4 sticky notes)

## Architecture

```
Telegram Trigger (owner only: anyone else starts no execution)
      │
      ▼
┌─────────────┐
│ Parse       │  Extract command + args from /command text
│ Command     │
└─────────────┘
      │
      ▼
┌─────────────────────────────────────────────────┐
│              Command Router (Switch)             │
├─────────┬─────────┬─────────┬─────────┬─────────┤
│ /help   │ /status │/failures│ /retry  │ /search │
└────┬────┴────┬────┴────┬────┴────┬────┴────┬────┘
     │         │         │         │         │
     ▼         ▼         ▼         ▼         ▼
  Format    n8n API   Sheets    n8n API   Sheets
  Help      Status    Read      Retry     Query
     │         │         │         │         │
     └─────────┴─────────┴────┬────┴─────────┘
                              ▼
                    ┌─────────────────┐
                    │  Merge + Split  │
                    │  Long Messages  │
                    └────────┬────────┘
                             ▼
                    ┌─────────────────┐
                    │ Send Telegram   │
                    │ Response        │
                    └─────────────────┘
```

## Node Reference

### Entry & Security (Nodes 1-2)

| Node | Type | Purpose |
|------|------|---------|
| Telegram Trigger | telegramTrigger | Receives messages from the owner only (Restrict to User IDs = `YOUR_CHAT_ID_1`), credential: `n8n_house_bot` |

### Command Parsing (Nodes 3-4)

| Node | Type | Purpose |
|------|------|---------|
| Parse Command | Code | Extracts `{chatId, command, args, rawText}` from message |
| Command Router | Switch | Routes to handler based on command name |

### Command Handlers

#### /help (Node 5)

| Node | Type | Purpose |
|------|------|---------|
| Format Help | Code | Returns static help text with command list |

#### /status (Nodes 6-7)

| Node | Type | Purpose |
|------|------|---------|
| Get Executions | HTTP Request | `GET /api/v1/executions?limit=10` |
| Format Status | Code | Formats execution list with status emojis |

#### /failures (Nodes 8-9)

| Node | Type | Purpose |
|------|------|---------|
| Read FailedItems | Google Sheets | Reads from `FailedItems` sheet |
| Format Failures | Code | Filters pending_retry/escalated, formats with severity emojis |

#### /retry (Nodes 10-13)

| Node | Type | Purpose |
|------|------|---------|
| Has Execution ID? | IF | Validates args contains execution ID |
| Retry Missing ID | Code | Error response if no ID provided |
| Execute Retry | HTTP Request | `POST /api/v1/executions/{id}/retry` |
| Format Retry | Code | Reports new execution ID or error |

#### /search (Nodes 14-17)

| Node | Type | Purpose |
|------|------|---------|
| Has Search Query? | IF | Validates args contains search term |
| Search Missing Query | Code | Error response if no query provided |
| Read Invoices | Google Sheets | Reads from `Billing_Ledger` sheet |
| Format Search | Code | Case-insensitive filter by supplier_name |

#### Fallback (Node 18)

| Node | Type | Purpose |
|------|------|---------|
| Unknown Command | Code | Handles unrecognized commands and non-command messages |

### Response Pipeline (Nodes 19-22)

| Node | Type | Purpose |
|------|------|---------|
| Merge Responses | Merge | Combines all handler outputs |
| Split Long Message | Code | Chunks messages >4000 chars |
| Loop Over Chunks | Split In Batches | Iterates over chunks |
| Send Response | Telegram | Sends with Markdown parsing, adds part numbers |

## Data Flow

### Input (from Telegram Trigger)
```json
{
  "message": {
    "chat": { "id": YOUR_CHAT_ID_1 },
    "text": "/status"
  }
}
```

### After Parse Command
```json
{
  "chatId": "YOUR_CHAT_ID_1",
  "command": "status",
  "args": "",
  "rawText": "/status"
}
```

### Handler Output (all handlers)
```json
{
  "chatId": "YOUR_CHAT_ID_1",
  "response": "formatted message text"
}
```

### After Split Long Message
```json
{
  "chatId": "YOUR_CHAT_ID_1",
  "chunk": "message chunk",
  "part": 1,
  "total": 1
}
```

## Credentials Used

| Credential | ID | Used By |
|------------|-----|---------|
| n8n_house_bot (Telegram) | `CREDENTIAL_ID_TELEGRAM` | Trigger, Send Response |
| Header Auth account (n8n API) | `CREDENTIAL_ID_N8N_API` | Get Executions, Execute Retry |
| GoogleDriveMAIN | `CREDENTIAL_ID_GOOGLE_DRIVE` | Read FailedItems, Read Invoices |

## External Dependencies

| Resource | Document ID | Sheet |
|----------|-------------|-------|
| FailedItems | `YOUR_FAILEDITEMS_SHEET_ID` | gid=0 |
| Billing_Ledger | `YOUR_BILLING_LEDGER_SHEET_ID` | gid=0 |
| Steward_Deals | — | Requirements, Tracked Prices |
| n8n API | `https://YOUR_N8N_INSTANCE.up.railway.app` | - |

## Commands Reference

| Command | Args | Description |
|---------|------|-------------|
| `/help` | - | Show available commands |
| `/status` | - | List 10 most recent executions |
| `/failures` | - | List pending failures from FailedItems |
| `/retry` | `<execution_id>` | Retry a failed execution |
| `/search` | `<query>` | Search invoices by supplier name |

## Response Formatting

### Status Emojis
- `✅` success
- `❌` error
- `⏳` running
- `⏸` waiting
- `⛔` canceled

### Severity Emojis (failures)
- `🔴` critical
- `🟠` high
- `🟡` medium
- `🟢` low

## Message Chunking

Telegram has a 4096 character message limit. Messages over 4000 characters are automatically split into multiple messages with part indicators:

```
[1/3] First chunk of message...
[2/3] Second chunk...
[3/3] Final chunk.
```

## Security

- **Owner only**: the trigger's Restrict to User IDs drops anyone else's message before an execution starts, without a reply
- **One trigger per bot**: Telegram delivers a bot's updates to one webhook, and `n8n_house_bot` is menu-handler's; deploying this beside it takes that webhook away
- **No command injection**: Command parsing uses regex, args are passed as strings to API

## Extending Commands

To add a new command:

1. Add a new case to **Command Router** switch node
2. Create handler nodes (validation → action → format response)
3. Connect format node to **Merge Responses**
4. Handler must output `{chatId, response}`
