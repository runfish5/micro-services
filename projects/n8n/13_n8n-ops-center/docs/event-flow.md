# Event flow — what reaches you, and what is filtered out on the way

Where events enter, where state lives, and every gate between a raw event and a line in the 7 AM
briefing. Checked against the live instance on 2026-11-04. Which services and accounts each piece
runs on is the [network diagram](../../README.md#the-system) in the n8n README.

Two ideas do most of the work here:

- **A row in a log is an event. A row in a ledger is a decision.** Logs are append-only and
  machine-written; ledgers hold state a human set. Never the same table.
- **Deduplication happens at read time, never at write time.** Failures arrive in bursts, and
  Sheets read-then-write is not atomic — two handlers both read `3` and both write `4`. So the
  digest groups when it renders, and the count is always derived.

---

## 1. The day, left to right

Time runs left → right. Things happen all day on the left, state accumulates in the middle, the
night judges yesterday's visitors, and the morning build turns it all into one message on your
phone at the right.

```mermaid
%%{init: {"theme":"base","themeVariables":{"primaryColor":"#2b4c7e","primaryTextColor":"#ffffff","primaryBorderColor":"#9ec5e8","secondaryColor":"#3d5a80","tertiaryColor":"#44506b","mainBkg":"#2b4c7e","nodeBorder":"#9ec5e8","nodeTextColor":"#ffffff","lineColor":"#94a3b8","textColor":"#ffffff","clusterBkg":"#8899aa1a","clusterBorder":"#94a3b8","titleColor":"#cbd5e1","edgeLabelBackground":"#1f2937","fontSize":"14px"}}}%%
flowchart LR

  subgraph ALLDAY["◷ all day"]
    direction TB
    GM["Gmail in<br/>invoices · receipts"]
    ORG["04 inbox-organizer"]
    FAIL["any workflow fails"]
    ERR["10 error-handler<br/>classify · fingerprint"]
    SITE["website<br/>visits · forms · signups"]
    DOORS["15 visit-log · 17 site-forms<br/>signup-intake"]
    APP["app box<br/>posts its accounts' last day"]
    TRAIL["18 account-trail"]
    GM --> ORG
    FAIL --> ERR
    SITE --> DOORS
    APP --> TRAIL
  end

  subgraph STATE["state that persists"]
    direction TB
    BL["📗 Billing_Ledger<br/>invoices"]
    HELD["📦 stopped_emails<br/>held back on a daily quota"]
    FI["📕 FailedItems<br/>append-only"]
    TASKS["📗 Tasks<br/>one row per obligation"]
    REC["🗄 records store on the app box<br/>visits · messages · subscribers<br/>signups · verdicts"]
    LAST["latest trail<br/>workflow static data"]
  end

  subgraph NIGHT["◷ night"]
    direction TB
    PRUNE["visits-prune 03:00<br/>drops visits past 90 days"]
    BOT["20 bot-detector 04:00<br/>bot · lookalike · human · unsure per visitor"]
  end

  subgraph MORNING["◷ 06:30 → 07:00 · the morning build"]
    direction TB
    COMM["16 commitments 06:30<br/>materialise what is due"]
    UPK["upkeep-digest<br/>group · filter"]
    BRIEF["05 daily briefing 07:00<br/>calendar · prices · sections"]
  end

  subgraph MONTH["◷ 1st of the month · 09:00"]
    EXP["expense-trend-report<br/>6-month chart"]
  end

  subgraph PHONE["📱 Phone"]
    direction TB
    TG["Telegram"]
    MAIL["email alerts"]
  end

  ORG --> BL
  ORG --> HELD
  ERR --> FI
  DOORS --> REC
  TRAIL --> LAST

  PRUNE --> REC
  REC -->|visits| BOT
  BOT -->|verdicts| REC

  BL --> COMM
  COMM --> TASKS
  FI --> UPK
  TASKS --> UPK
  UPK --> BRIEF
  COMM --> BRIEF
  HELD --> BRIEF
  REC --> BRIEF
  LAST --> BRIEF

  BL --> EXP

  BRIEF --> TG
  EXP --> TG
  ERR --> TG
  ERR --> MAIL
  HELD -->|"one alert, Rerun button"| TG

  TG -.-> MENU["12 menu-handler<br/>buttons · typed commands"]
  MENU -.-> TASKS
  MENU -.-> EXP
  MENU -.-> HELD

  OPS["13 ops-center commands<br/>⛔ committed, never imported"]
  OPS -.-> TG

  classDef off fill:#4b5563,stroke:#9ca3af,color:#ffffff
  class OPS off
```

The dotted lines back from Telegram are the only edges that run against time. A button or a typed
command reaches `menu-handler`, which can write a decision into `Tasks` (Kanban: `add`, `doing <n>`,
`done <n>`), send the expense chart on demand, or file the held-back emails again
(`/rerun_attachments`). What it writes into `Tasks` is what tomorrow's build reads.

### Clock times are Zurich time

All hours above are `Europe/Zurich`: `GENERIC_TIMEZONE` and `TZ` are set on the Railway services
([setup.md](../../docs/setup.md)). Checked 2026-11-04: the briefing ran at 06:00 UTC, which is
07:00 in winter time, once a day.

| Workflow | Fires |
|---|---|
| `visits-prune` | daily 03:00 |
| `Bot Detector` | daily 04:00 |
| `commitments` | daily 06:30 |
| `daily briefing` | daily 07:00 |
| `expense-trend-report` | 1st of the month, 09:00 |

**Keep `commitments` before the briefing.** The briefing reads the tasks `commitments` has just
materialised; a briefing scheduled first reads yesterday's. Before touching any schedule, know
that an interval entry without `field` means `days`, and an empty entry `{}` means daily at 00:00:
both add a run silently.

### `expense-trend-report` — monthly, and on demand

It runs on the 1st of the month (`field: months`). On demand it is one tap away: the briefing's
📊 Expenses button, or free text that `menu-handler`'s classifier routes to `expenses`.

> `telegram-command-interface.n8n.json` is committed but has **never been imported** (checked
> 2026-11-04), so `/status`, `/failures`, `/retry` and `/search` do not exist on the live bot,
> although this project's README lists them. `menu-handler` is the only command surface. Either
> import it or stop advertising the commands.

---

## 2. Why the briefing never repeats itself

Every gate drops or merges something. Ordered as they actually execute.

```mermaid
%%{init: {"theme":"base","themeVariables":{"primaryColor":"#2b4c7e","primaryTextColor":"#ffffff","primaryBorderColor":"#9ec5e8","secondaryColor":"#3d5a80","tertiaryColor":"#44506b","mainBkg":"#2b4c7e","nodeBorder":"#9ec5e8","nodeTextColor":"#ffffff","lineColor":"#94a3b8","textColor":"#ffffff","clusterBkg":"#8899aa1a","clusterBorder":"#94a3b8","titleColor":"#cbd5e1","edgeLabelBackground":"#1f2937","fontSize":"14px"}}}%%
flowchart TB
  RAW["📕 FailedItems — every failure<br/>bursts of 4 in 11 minutes"]

  G1{"group by fingerprint"}
  G2{"count >= 3"}
  G3{"is_retryable false"}
  G4{"wont_fix"}
  G5{"done, and nothing since closed_at"}
  G6{"cap at 15"}
  OUT["UPKEEP section<br/>one line per signature<br/>'8× since 27 Jul'"]

  D1["8 identical failures<br/>become ONE line"]
  D2["below threshold<br/>not yet a defect"]
  D3["retryable = infra, not a bug<br/>rate limits and runner timeouts<br/>recur identically by nature"]
  D4["dismissed by hand, forever"]
  D5["fixed — hidden"]
  REOPEN["⚠️ occurrence after closed_at<br/>the fix did not work<br/>reopens itself"]
  SURPLUS["'… +N more, not shown'<br/>reported, never silent"]

  RAW --> G1
  G1 --> D1
  G1 --> G2
  G2 -->|no| D2
  G2 -->|yes| G3
  G3 -->|no| D3
  G3 -->|yes| G4
  G4 -->|yes| D4
  G4 -->|no| G5
  G5 -->|yes| D5
  G5 -->|no| G6
  G5 -.-> REOPEN
  REOPEN --> G6
  G6 --> SURPLUS
  G6 --> OUT

  classDef drop fill:#4b5563,stroke:#9ca3af,color:#ffffff
  classDef keep fill:#14532d,stroke:#22c55e,color:#ffffff
  classDef warn fill:#7c2d12,stroke:#f97316,color:#ffffff
  class D1,D2,D3,D4,D5 drop
  class OUT keep
  class REOPEN,SURPLUS warn
```

**`is_retryable false` is a veto, not a filter.** Recurrence *promotes*; it never demotes.
Repeating byte-identically is not evidence of a defect — rate limits and task-runner timeouts do
exactly that, and are what retry exists for. This is also why a broken classifier was not merely
cosmetic: while every row read as retryable, this gate admitted **nothing, ever**, and the whole
section was dead. See `10_error-handler/CLAUDE.md` § Absence is not a diagnosis.

**`done` is an optimistic hide that audits itself.** Marking something fixed drops it. A new
occurrence timestamped after `closed_at` is proof the fix did not work, so the row returns on its
own, flagged *"recurred after being marked fixed"*. No reopen branch to get wrong, no second book
to reconcile.

---

## 3. The other half — obligations, deduplicated at write time

Failures are grouped when read. Commitments are the mirror image: materialised once, never
rewritten.

```mermaid
%%{init: {"theme":"base","themeVariables":{"primaryColor":"#2b4c7e","primaryTextColor":"#ffffff","primaryBorderColor":"#9ec5e8","secondaryColor":"#3d5a80","tertiaryColor":"#44506b","mainBkg":"#2b4c7e","nodeBorder":"#9ec5e8","nodeTextColor":"#ffffff","lineColor":"#94a3b8","textColor":"#ffffff","clusterBkg":"#8899aa1a","clusterBorder":"#94a3b8","titleColor":"#cbd5e1","edgeLabelBackground":"#1f2937","fontSize":"14px"}}}%%
flowchart LR
  COMM["Commitments tab<br/>hand-written<br/>never touched by automation"]
  GEN["Build New Tasks<br/>one per commitment × period"]
  SKIP{"task_id<br/>already there?"}
  TASKS["📗 Tasks<br/>keyed task_id<br/>talktalk::mobile@2026-09"]
  SEC["COMMITMENTS section"]

  COMM --> GEN --> SKIP
  SKIP -->|yes| NOOP["skip — never rewritten"]
  SKIP -->|no| TASKS
  TASKS --> SEC

  classDef drop fill:#4b5563,stroke:#9ca3af,color:#ffffff
  class NOOP drop
```

**Deliberately an append, not an upsert.** An upsert keyed on `task_id` would look equivalent and
would reset `status`/`assignee`/`closed_at` to `open` every morning — silently undoing yesterday's
taps. Both producers share one grain:

> **`Tasks`: one row per open obligation, keyed by `task_id`.**

`talktalk::mobile@2026-09` (a bill) and `self::code-health@a3f9c1e2` (a defect) are the same grain
from different producers. `::` marks a key this repo minted, which is what makes the financial
reconciler skip bug rows with no code guarding the boundary.

---

## 4. Composition — one plugin failing must not cost you the morning

| Rule | Consequence if broken |
|---|---|
| A plugin returns **exactly one item**, always — empty `blocks`, never zero | Zero items is indistinguishable from a crash |
| Throw only for *genuinely broken* — unreachable sheet, bad credential | "No data" that throws costs the `⚠️` signal its meaning |
| `continueOnFail` on every plugin call | One bad expression takes the whole 7 AM message, calendar and all |
| Plain text only; the briefing escapes centrally | One forgotten `esc()` in any project kills the entire `sendMessage` |
| `order` — anything actionable sorts first | Past 4096 visible chars the collapsed detail shrinks, then the **tail** moves to a second message. What matters must not sit there |
| `enabled: false` is the kill switch | A misbehaving plugin is switched off in one place, not unwired |

An action sends no message of its own: it is meant as one row of the briefing's keyboard, which
waits on an HTTP send (the Telegram node's keyboard is a static `fixedCollection`). Until then
tasks are ticked on 🗂 Kanban. Details: `05_daily-briefing/docs/briefing-plugin-spec.md` § Actions.

---

## Where to change what

| To change… | Edit | Not |
|---|---|---|
| What counts as a defect (threshold, caps) | `upkeep-digest` → `Build Section` constants | the error handler |
| Whether a failure is retryable | `010-error-handler` → `Prepare & Classify Error` | the digest |
| Which sections appear, and in what order | `daily-briefing` → `Plugins` registry | any plugin |
| What a commitment costs or when it is due | the `Commitments` tab | any workflow |

The rule behind that table: **`010` only labels and counts; every policy decision lives read-side**,
so tuning what you see never means editing the error path.

---

*The website and app pipelines appear in §1 only as far as they feed the briefing. Their own docs:
`15_site-visits`, `17_site-forms`, `18_account-trail`, `19_records-store`, `20_bot-detector` and
`shared/signup-intake`.*
