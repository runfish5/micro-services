# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

## What This Is

Personal assistant (steward) that serves as the central touchpoint for the user via Telegram. Manages morning briefings with today's calendar, dispatches on-demand tasks through inline buttons and slash commands, and delegates to specialized subworkflows. Uses a config-driven agent registry and conversation-aware AI routing.

## How It Works

1. `daily-briefing.json` fires at 7 AM (or manual trigger), fetches Google Calendar events for today
2. Calls `price-checker.json` to get current prices for tracked products
3. Formats a combined message with calendar + price tracker section, appends 3 inline keyboard buttons
3. Sends to Telegram; user taps a button whenever they want
4. `menu-handler.json` (always-on) receives the callback query. Its Telegram Trigger admits only the owner (Restrict to User IDs); anyone else's message or tap starts no execution. Also callable as a subworkflow via Execute Workflow Trigger for error handling and orchestration.
5. **Config node** provides the agent registry (name → workflowId + description)
6. **Normalize** parses input using the registry to identify known actions
7. **Route** dispatches: known actions go to a dynamic Execute Workflow; free text goes to the AI Classifier
8. **AI Classifier** routes free text to either subworkflows or LLM backends, reading the conversation so far (Load History); a message for an agent with commands becomes that command (`/deals add …` without typing it)
9. `/help` is a built-in command — Route sends directly to Build Help node which generates a dynamic command list from the Config registry
10. Each subworkflow handles its own Telegram reply; LLM backend responses are formatted and sent by the hub

## Architecture: Config-Driven Routing

The menu-handler uses a **Config code node** as the single source of truth for available agents:

```javascript
const agents = {
  expenses: { workflowId: '...', label: 'Expense Report',  desc: 'Monthly expense trends...', ready: true  },
  learning: { workflowId: '...', label: 'Learning Notes',  desc: 'AI-summarized notes...',     ready: true  },
  deals:    { workflowId: '...', label: 'Deal Finder',     desc: 'Price tracker + deal research', ready: true  }
};
```

Agents with `ready: false` are stubs — friendly "not available yet" message instead of dispatching.

### Adding a New Agent

1. Add entry to Config node `agents` object with `workflowId`, `label`, `desc`, and `ready: false`
2. Add agent key to the Classifier Output Parser `route_type` enum
3. (Optional) Add inline button to daily-briefing.json
4. Set `ready: true` once the subworkflow is tested and production-ready

Everything else adapts automatically from the registry.

### Two Routing Paths

| Path | Trigger | How it works |
|------|---------|-------------|
| Deterministic | Button tap, /command | Normalize matches registry key → dynamic Execute Workflow |
| AI-classified | Free text | Classifier routes to agents OR LLM backends (reasoning LLM, Brave, Perplexity (disabled)) |
| Built-in | /help | Route matches directly → Build Help → Send Reply |
| Subworkflow | Execute Workflow Trigger | Parent passes {text, chatId}; Normalize routes through AI Classifier |

### Conversation Memory

The AI Classifier is a Basic LLM Chain, which takes no memory input, so two Chat Memory Manager nodes carry the conversation, both on `Router Memory` (Postgres, keyed by Telegram chatId). `Load History` reads it and `Format History` hands the last 5 exchanges to the classifier and the reasoning chain; the classifier restates `query` so it stands alone ("And their competitors?" becomes "NVIDIA's competitors"), so every backend gets the context. `Save Turn` records each LLM-backend reply (user text + the reply's first 600 characters); agent replies are not recorded. On the instance it uses n8n's own database (`n8n_chat_histories`), so it counts against that volume; rows are a few hundred bytes each and are never pruned.

## Where Information Lives

### Workflows
- `../05_daily-briefing/daily-briefing.json` - Extracted to standalone project (Mode B buttons still reference menu-handler here)
- `workflows/menu-handler.json` - Config-driven hub with AI routing (27 nodes + 4 sticky notes)
- `workflows/subworkflows/learning-notes.json` - Notion AI summary (12 nodes)
- `workflows/subworkflows/deal-finder.json` - Shopping advisor + price tracker with Sheets CRUD + Perplexity + price history charts (45 nodes + 4 sticky notes)
- `workflows/subworkflows/price-checker.json` - Batch price checking engine with history logging (14 nodes + 2 sticky notes)

### Documentation
- `workflows/mainflow.md` - Node breakdown, credentials, "how to add agent" guide
- `setup-guide.md` - Post-import configuration checklist

## Key Configuration

| Parameter | Location | Value |
|-----------|----------|-------|
| Morning schedule | daily-briefing / Schedule Trigger | 7 AM daily |
| Calendar | daily-briefing / Get Today's Events | `YOUR_GOOGLE_CALENDAR_EMAIL` |
| Chat ID | daily-briefing / Send to Telegram | `YOUR_CHAT_ID_1` |
| Allowed users | menu-handler / Telegram Trigger (Restrict to User IDs) | `YOUR_CHAT_ID_1` (comma-separate more) |
| Agent registry | menu-handler / Config | expenses, learning, deals, board, task, rerun_attachments |
| Notion search term | learning-notes / Config | `NVIDIA` (configurable) |

## Post-Import Setup

After importing `menu-handler.json`:
1. Update Config node `workflowId` values to match your n8n instance
2. Set credential IDs for OpenRouter, Telegram, Postgres, and Brave Search
3. Verify Postgres is accessible (Router Memory's chat history)

## Response Forwarding

Both `Run Skill` and `Run Skill (AI)` have `onError: continueOnFail` and connect to `Format Skill Response` → `Send Reply`. The guard node checks:
- If `data.error`: subworkflow dispatch failed — replies with "temporarily unavailable" (prevents error handler cascade)
- If `response` present: forwards to Telegram via Send Reply
- If empty/missing: does nothing (subworkflow already sent its own reply)

This means subworkflows can either handle their own replies (deal-finder, learning-notes) OR return `{chatId, response}` for the hub to forward.

## Dependencies

- **Google Calendar OAuth** - Calendar: `CREDENTIAL_ID_GOOGLE_CALENDAR`
- **Telegram API** - Bot: `CREDENTIAL_ID_TELEGRAM` (n8n_house_bot)
- **OpenRouter API** - Classifier + reasoning: `CREDENTIAL_ID_OPENROUTER`
- **Perplexity API** - Research queries: `CREDENTIAL_ID_PERPLEXITY`
- **Brave Search API** - Header Auth: `CREDENTIAL_ID_BRAVE_SEARCH` (see [mainflow.md](workflows/mainflow.md#credentials))
- **Notion API** - Account 2: `CREDENTIAL_ID_NOTION`
- **Google Gemini** - PaLM API: `CREDENTIAL_ID_GEMINI`
- **Postgres** - Router Memory: `CREDENTIAL_ID_POSTGRES`
- **Project 04** - expense-trend-report (callable via Execute Workflow Trigger)
