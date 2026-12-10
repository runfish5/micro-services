# n8n

Automation workflows for document processing and AI-powered data extraction.

Batch LLM processing, email attachment organization, invoice OCR, structured output from unstructured text. Runs on free-tier LLM APIs; a few optional parts cost money.

<p align="center">
  <img src="04_inbox-attachment-organizer/assets/cover.png" alt="The inbox attachment organizer in the n8n editor">
</p>

This is the [inbox attachment organizer](04_inbox-attachment-organizer) in the n8n editor: it reads each new email's attachments, sorts out the invoices and receipts, files them to Google Drive and logs them to a sheet. How it and the other workflows connect to Google, the LLM APIs, Telegram and the Railway services is shown in the [network diagram](#the-system) below.

---

## The system

Where everything runs and who talks to whom. n8n sits in one Railway project; Google, the LLM APIs,
Telegram, GitHub, the website and the app box are outside it, and every arrow that crosses into
Railway enters through `Primary`, the only public service.

```mermaid
%%{init: {"theme":"base","themeVariables":{"primaryColor":"#2b4c7e","primaryTextColor":"#ffffff","primaryBorderColor":"#9ec5e8","secondaryColor":"#3d5a80","tertiaryColor":"#44506b","mainBkg":"#2b4c7e","nodeBorder":"#9ec5e8","nodeTextColor":"#ffffff","lineColor":"#94a3b8","textColor":"#ffffff","clusterBkg":"#8899aa1a","clusterBorder":"#94a3b8","titleColor":"#cbd5e1","edgeLabelBackground":"#1f2937","fontSize":"14px"}}}%%
flowchart LR

  subgraph YOU["📱 You"]
    direction TB
    TG["Telegram<br/>briefing · alerts · buttons"]
    INBOX["mailbox<br/>email alerts"]
    DEV["your machine<br/>n8n API · Railway CLI"]
  end

  subgraph RAILWAY["🚂 Railway · n8n in queue mode"]
    direction TB
    PRI["Primary<br/>editor · webhooks · schedules<br/>the only public service"]
    RED["Redis<br/>job queue"]
    WRK["Worker<br/>runs the executions"]
    RUN["Runner<br/>Code nodes"]
    PG["Postgres<br/>runs · credentials · data tables<br/>500 MB volume"]
    GUARD["db-guard<br/>watches database growth"]
    PRI --> RED --> WRK
    RUN -->|"task broker, private network"| WRK
    PRI --> PG
    WRK --> PG
    GUARD -->|"size per workflow"| PG
  end

  subgraph GOOGLE["Google · one OAuth"]
    direction TB
    GMAIL["Gmail"]
    DRIVE["Drive<br/>filed documents"]
    SHEETS["Sheets<br/>ledgers · Tasks · FailedItems"]
    CAL["Calendar"]
    GAS["Apps Script API"]
  end

  subgraph LLMS["LLM APIs · free tiers"]
    direction TB
    LLM["text LLM"]
    VLLM["vision-capable LLM"]
  end

  subgraph OTHER["Other APIs"]
    direction TB
    NOTION["Notion<br/>learning notes"]
    SEARCH["web search<br/>steward research"]
  end

  subgraph GH["GitHub"]
    direction TB
    REPO["this repo"]
    HB["heartbeat Action<br/>every 15 min"]
  end

  subgraph WEB["Website on Vercel"]
    direction TB
    SITE["site · /api routes"]
    MAILAPI["transactional mail API"]
  end

  subgraph BOX["App box · outbound-only tunnel"]
    direction TB
    APP["app"]
    RECS["records API<br/>visits · forms · signups · verdicts"]
  end

  WRK <--> GOOGLE
  WRK --> LLMS
  WRK --> OTHER
  WRK -->|"send"| TG
  TG -->|"taps · commands"| PRI
  WRK -->|"error alerts"| INBOX
  DEV -->|"REST API"| PRI

  SITE -->|"visits · forms · signups, shared secret"| PRI
  WRK -->|"confirmation mail"| MAILAPI
  APP -->|"account trail every 30 min, shared secret"| PRI
  WRK -->|"keep · read · drop, token"| RECS

  HB -->|"/healthz · readiness · n8n API"| PRI
  HB -.->|"guard status"| GUARD
  HB -->|"down alert"| TG
  GUARD -->|"alerts"| TG
  GUARD -.->|"enforce: switches a workflow off"| PRI
  REPO -->|"Railway builds db-guard"| GUARD
```

- **Inside Railway:** `Primary` takes every trigger and puts executions on the `Redis` queue; the
  `Worker` runs them and hands Code nodes to the `Runner`. Setup and every secret's holders:
  [docs/setup.md](docs/setup.md).
- **Two watchers outside n8n:** [db-guard](14_db-janitor) stops a workflow that fills the database,
  and the [GitHub heartbeat](13_n8n-ops-center/docs/external-heartbeat.md) notices when n8n itself
  is down, which nothing inside n8n can.
- **What happens over a day,** from an email or a failure to the 7 AM briefing:
  [event flow](13_n8n-ops-center/docs/event-flow.md).

---

## Mk1 and Mk2

This folder is **Mk1** ("mark 1"): quick to set up, and meant to teach. Everything in it runs on
the stack above, and a change to it adds no new service or dependency. The planned videos use Mk1.

**Mk2** is planned, not started: Mk1 plus extensions that need a few new dependencies, above all a
database on [TypeDB](https://typedb.com) that the full setup needs. Mk2 builds on Mk1 and does not
replace it: the two are developed side by side, and Mk1 stays as simple as it is. Where Mk2 will
live is not decided yet.

n8n's own database (Postgres: runs, files, credentials) belongs to Mk1. TypeDB would be a separate
data layer, not a replacement for it.

---

## 🌟 Featured Projects

### [04_inbox-attachment-organizer](04_inbox-attachment-organizer)

Automatically process email attachments, understand content through AI, and file to structured Google Drive folders.

**Jump to:** [Use Cases](04_inbox-attachment-organizer#-use-cases) · [Quick Start](04_inbox-attachment-organizer/docs/setup-guide.md)


### [02_smart-table-fill](02_smart-table-fill)

Extract structured data from unstructured text into any Google Sheets table — zero schema configuration required.

**Jump to:** [Use Cases](02_smart-table-fill#-use-cases) · [Quick Start](02_smart-table-fill/docs/setup-guide.md)

---

## 📋 Full List

| | Project | Description |
|:---:|---------|-------------|
| <img src="00_telegram-invoice-ocr-to-excel/assets/cover.png" width="80"> | [00_telegram-invoice-ocr](00_telegram-invoice-ocr-to-excel) | Photo → Telegram bot → Google Sheets |
| <img src="01_LLM-bulk-responses/assets/cover.png" width="80"> | [01_LLM-bulk-responses](01_LLM-bulk-responses) | Batch process spreadsheet rows with AI |
| <img src="02_smart-table-fill/assets/cover.png" width="80"> | [02_smart-table-fill](02_smart-table-fill) | Text in, structured data out |
| | [03_any-file2json-converter](03_any-file2json-converter) | Any file to JSON, as a sub-workflow other workflows call |
| <img src="04_inbox-attachment-organizer/assets/cover.png" width="80"> | [04_inbox-attachment-organizer](04_inbox-attachment-organizer) | Email attachments → AI → Google Drive |
| | [05_daily-briefing](05_daily-briefing) | Morning briefing to Telegram: calendar, commitments, site, upkeep |
| | [06_exact-recall-across-collections](06_exact-recall-across-collections) | Vector search over sources too big to paste (initial commit) |
| | [07_local-outbox](07_local-outbox) | One-way channel from the lab to a machine it cannot reach (spec) |
| | [10_error-handler](10_error-handler) | Global error handler: classification, alerts, upkeep digest |
| | [11_8-hours-incident-resolver](11_8-hours-incident-resolver) | Works through a Google Sheet of failed items |
| | [12_steward](12_steward) | Personal assistant on Telegram: menu, deals, learning notes |
| | [13_n8n-ops-center](13_n8n-ops-center) | Monitoring docs, external heartbeat, event flow |
| | [14_db-janitor](14_db-janitor) | Database growth guard, a service next to Postgres |
| | [15_site-visits](15_site-visits) | Website visit telemetry intake |
| | [16_commitments-ledger](16_commitments-ledger) | What we signed up for, reconciled against the invoices |
| | [17_site-forms](17_site-forms) | Website contact form and double opt-in newsletter |
| | [18_account-trail](18_account-trail) | What each app account did, told by the app |
| | [19_records-store](19_records-store) | One keep/read/drop store: Google Sheets or your own server |
| | [20_bot-detector](20_bot-detector) | Bot, lookalike, human or unsure per website visitor per day |
| | [shared](shared) | Workflows several projects call: gdrive-recursion, signup-intake |

---

## 📚 Resources

- [credentials-guide.md](credentials-guide.md) — Setting up API credentials
- [troubleshooting.md](troubleshooting.md) — Common issues and fixes
- [docs/workflow-as-code-sdk.md](docs/workflow-as-code-sdk.md) — Optional: edit these workflows as typed TypeScript

> **Prefer code over the visual editor?** These workflows are plain JSON, so you can integrate the official [`@n8n/workflow-sdk`](https://www.npmjs.com/package/@n8n/workflow-sdk) to turn any workflow into typed TypeScript, refactor it with full autocomplete and type-checking, and build it back to JSON. It's an optional add-on — the n8n UI remains the primary way to edit. Setup and commands: [docs/workflow-as-code-sdk.md](docs/workflow-as-code-sdk.md).


> **Privacy:** LLM providers often have lenient data policies to improve their services. If you're concerned about privacy, review provider policies first. You can configure privacy settings at the provider level when creating your API key. See [PRIVACY.md](PRIVACY.md).
