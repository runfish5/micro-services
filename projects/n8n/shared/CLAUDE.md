# CLAUDE.md — `shared/` workflows

Architecture notes for the standalone workflows in `projects/n8n/shared/`. This is the
developer/agent-facing reference (durable design facts); `README.md` is the user-facing
description. Read this before editing the JSON. See the root `CLAUDE.md` for repo-wide conventions
(public-repo placeholder rules, sticky-note colors, expression-first editing).

---

## `eval-harness.json` — evaluation harness for any n8n pipeline

A template with a fixed head and tail; the user pastes their own nodes in between. It is the backend
of PromptPotter's `n8n` connector: n8n Evaluations measure the origin, PromptPotter optimizes through
the webhook, and the same Evaluation reproduces the winner. One copy per pipeline under test.

Instances, built from this template (their JSON is not committed: it holds real credential IDs and
keeps production node names):
- `eval-harness - Classify Email (requires_action)`, id `quV6vxoIQxIdfdrR`, webhook `eval-harness-classify`.
  The prompt slot is the `## requires_action` section; Build Answer defaults to `['requires_action']`.
- `eval-harness - Extract Data from String (CRM fill)`, id `6idnhmnjIEXLgqGD`, webhook `eval-harness-extract`.
  The prompt slot is the instruction; the schema arrives in `params.output_schema`.

- **Contract (fixed; the connector ships against it).** `POST /webhook/<path>`, header `X-Webhook-Secret`
  (credential `App webhook secret`, the one every webhook the app calls checks), body `{case_id, input, expected, prompt, params}` →
  `{case_id, answer, raw}`. Evaluations door: sheet `id, query, ground_truth`, optional `prompt`, `schema`.
- **Head.** `Parse Eval Input` (Set in raw JSON mode, so `input` keeps its type) gives both doors one case:
  `case_id`, `input` (text, or an object when it is JSON object text), `prompt` (`""` = production),
  `params`. `expected` is left out, so no middle can pass it to a model.
- **Middle.** Reads `$('Parse Eval Input').first().json`. The default is one LLM chain plus a model sub-node.
  A pasted production node keeps its prompt; only its slot becomes `prompt || <production text>`, and reads
  of nodes the harness lacks (`$('Gmail')`) are rewired to the head. Re-copy it after every production
  prompt change: the eval proves nothing if the copy differs from what runs live.
- **Tail.** `Build Answer` takes the last item's `output`, `text`, `answer`, `response`, `content`,
  `message.content` or `choices[0].message.content`, else the whole item; an error item answers `''`, which
  the connector counts as errored, not wrong. `params.answer_fields`: one field = its value, several = JSON
  of exactly them. The tail's one knob is the default field list for callers that send none.
- **Scoring, no judge** (Evaluations door only). `Score Answer` reads `ground_truth` from the trigger: text =
  exact match ignoring case and outer spaces; a JSON object `{field: [accepted, …]}` = share of its non-null
  fields right, close to PromptPotter's `fields_match`. Sheet columns written: `predicted`, `score`.
- **Same model, same credential** as production, so a score measures what runs live. A campaign sends
  hundreds of calls on that quota: watch it during big runs.
- **Storage:** `saveDataSuccessExecution: none` and `saveDataErrorExecution: none`; the trigger ships with
  `maxRows: 3`. Measure one run against the DB guard (root `CLAUDE.md`) before raising it.

---

## `signup-intake.n8n.json` — Signup Intake → CRM triage

A generic **intake door** for inbound people (waitlist / signups). Two ways in, one pipeline, a
human-in-the-loop promotion gate into a CRM, plus a branded confirmation email.

### Status — LIVE, and the committed path is not the live one (2026-08-13)

Live as `Signup Intake → CRM triage`, id `G766da6yCLuQS50T`, **active**, error-workflow bound.
It has been active all along.

⚠️ **The live webhook path is `promptpotter-waitlist`; this committed copy says `signup-intake`.**
That drift produced a wrong diagnosis on 2026-08-13: a probe of the committed path answered *"the
requested webhook is not registered"* and was read as "never activated". Both halves of the probe
were wrong — the wrong **path**, and a **GET** against a `POST`-only webhook, which returns that same
message even when the workflow is running. **Never conclude a webhook is dead from that string; read
`active` off the API.**

The drift is deliberate for now: the deployed marketing site still posts to the legacy path until the
parked build ships. Rename the live path *after* that deploy, not before.

Consequences of the corrected reading:

- The site's authoritative call (`N8N_WAITLIST_WEBHOOK_URL` → the legacy path) **always worked**. A
  capture failure would have returned a 502 to the submitter, not a silent drop.
- The site's *second* call, to `/webhook/signup-intake`, has **always 404'd** — that path exists in no
  workflow — and `waitlist.ts` swallowed it by design. It only ever duplicated the first call.
- **Executions prove less than they appear to.** One is retained (2026-05-29, status `waiting`) and
  n8n prunes the rest, so an empty list means an empty *window*, not an empty history. The `Signups`
  sheet's single row is the durable evidence that at most one submission ever landed.

**Door 1's sender is now the PromptPotter app**, not the website: on the first `/auth/me` of a new
account it POSTs `{email, name, use_case, signup_source: 'promptpotter-app'}` here, from
`infrastructure/outbound.py::forward_new_account_to_crm`, gated on `N8N_SIGNUP_WEBHOOK_URL` — which
must carry the **live** path. The app also sends its own Telegram notice on a separate outbound
channel, deliberately: that one fires even when this webhook is unset.

### The account email is ON, live and in the files (operator-confirmed 2026-10-12)

`Render Email` and `Send Confirmation Email` are enabled on the instance and in both copies here.
A new account gets one mail, "your account is open", rendered by the website at
`https://promptpotter.com/api/account-open-email` and sent through Gmail.

It was switched off from 2026-08-13 for two reasons, and both are gone. `Render Email` pointed at
a dead host on a renamed route; `.local` and the instance now carry the live URL. And the mail
announced an approval that a brand-new signup did not yet have; since 2026-08-14 signing up *is*
the grant, so the sentence is simply true.

These notes said "disabled" for two months after the instance had it on, and a real signup on
2026-10-11 received the mail while the docs claimed nobody could. When a node's `disabled` flag
changes on the instance, change it here in the same sitting.

### Every signup joins the CRM — the gate was removed on purpose (2026-08-13)

`Keep Signup` fans out to **three** branches: `Add Contact to CRM`, `Send Signup Alert` and
`Render Email`. The CRM row is written for everyone, automatically, by operator decision: a contact
record that exists only after someone taps a button depends on somebody being at their phone.
Curation happens *after* the write.

**Reusing a node across two flows silently reuses its downstream.** The first rewire fed the tap
path's `Add Contact to CRM` from the signup flow, so a fresh signup fell into the tap's tail and died
on a node only a tap ran (execution 6354), *after* the CRM row and the alert were written: the
visible half succeeded, so nothing looked wrong. When wiring into an existing node, look at what it
feeds before assuming it is a leaf.

Two consequences to know:

- **`groups` and `last_topic` are no longer hardcoded to the waitlist.** They are `signup` and
  `={{ 'Signup · ' + $json.source }}`, so an app account is not filed as `website-waitlist`.
  `association` still carries the exact source.

### It stopped being a waitlist (2026-08-14)

Signing up at the app now **grants access immediately**, bounded by a per-account lifetime spend
ceiling instead of by the operator's approval. So the vocabulary was renamed where a human reads it:
`Waitlist Webhook` → `Signup Webhook`, `formTitle: Join the waitlist` → `Get free access`. The earlier
note here argued the opposite — that renaming was a purely cosmetic diff not worth mirroring into
`.local` — and it was right while the thing WAS a waitlist. What changed is not the taste, it is the
referent: the name now describes a class of user that no longer exists.

**The waitlist is PARKED, not removed.** Both doors and the whole pipeline stand exactly as they were; only copy moved. Reviving it is re-editing two strings, not rebuilding a
flow.

⚠️ **The live webhook PATH is untouched and must stay that way.** `.local` still reads
`promptpotter-waitlist`; the box's `N8N_SIGNUP_WEBHOOK_URL` carries it, and renaming the path 404s
every signup POST the moment it is imported. The node's *name* is cosmetic, its *path* is a binding.

**`account_count` rides the app's POST** — `Shape Web Signup` picks it off `$json.body`, `Normalize`
carries it through both doors (Door 2 has none, so `0`), and `Send Signup Alert` renders it as
`*Free tier:* N accounts`. It is deliberately NOT assigned in `Triage`, so it never reaches
`Keep Signup`, whose row is the whole item: a new key there is a new column in the `signups` table.

Two **sticky notes** were corrected in both copies, and the distinction is worth stating: node names
are cosmetics, stickies are documentation. They pointed at `…/api/waitlist-email` and told the
importer to paste the webhook URL into `N8N_WAITLIST_WEBHOOK_URL` — a route and a variable that no
longer exist anywhere. A parked workflow may keep its old vocabulary; it may not keep instructions
that send a reader somewhere gone.

**Flow C is live** — see the 2026-10-12 note above. The email it calls says "your account is
open", which stopped being a lie the moment signing up became the grant.

### Two committed copies

| File | Purpose | IDs |
|------|---------|-----|
| `signup-intake.n8n.json` | Public, version-controlled | **Placeholders** (`YOUR_*`, `CREDENTIAL_ID_*`) |
| `signup-intake.local.n8n.json` | Gitignored import copy | Real sheet IDs, chat ID, webhook IDs, Telegram credential bound; Google Sheets + Gmail credentials are re-selected in the n8n UI on import |

**Both must be kept structurally identical.** When you change the workflow, apply the same change to
both: edit the placeholder file by hand, then mirror into `.local` while preserving its real
bindings (the safe way is a small script: take the placeholder file's `nodes`/`connections`, then
re-inject `credentials`, `webhookId`, `parameters.chatId`, `parameters.documentId`, `parameters.sendTo`
from the local file by node name — and keep the email nodes verbatim from local).

### Two data stores

| Store | Where | Role | Columns |
|-------|-------|------|---------|
| **Signups** | the records store's `signups` table (`Keep Signup`, key `email`) | what each person sent, one row per address | `at, email, first_name, surname, use_case, source, signup_timestamp, known_in_crm` |
| **CRM (Entries)** | `YOUR_ENTRIES_SPREADSHEET_ID`, tab `Entries` | Contact list — written on every signup | `email, first_name, surname, status, groups, association, last_topic, notes, contact_created_at, contact_updated_at` |

The CRM is **read** on every signup (to flag `known_in_crm`) and **written** on every signup too
(§ Every signup joins the CRM). Signups keeps what the person sent; Entries is the contact you curate
afterwards (`status`, `groups`, `notes`). Do not collapse those.

---

### Flow A — fresh signup (two trigger doors → one pipeline)

```
Signup Webhook (POST, header auth)               Hosted Signup Form (n8n-hosted page)
        │  → Respond OK ({ok:true}, async)               │
        ▼                                                 ▼
   Shape Web Signup                                  Shape Form Signup
        └───────────────┬─────────────────────────────────┘
                        ▼
                   Normalize (code) — canonical shape; splits name → first_name/surname; signup_timestamp
                        ▼
                   CRM Lookup (read Entries by email; alwaysOutputData) — empty item if not found
                        ▼
                   Triage (Set) — known_in_crm = $json.email ? 'yes':'no'; carries signup fields from $('Normalize')
                        ▼
                   Keep Signup (records store: keep, table signups, key email)
                        ├──────────────► Add Contact to CRM  — upsert into Entries
                        ├──────────────► Send Signup Alert   — operator alert
                        └──────────────► Render Email → Send Confirmation Email  (Flow C, parallel)
```

- **Door 1 — Signup Webhook**: for senders that have a site. Its original sender was `promptpotter-web`
  `/api/waitlist`, which POSTed `{ email, name, use_case, signup_source }` and set its own `source`.
  That route now sits in that repo's `internal/parked-waitlist/`, so **no site posts here today** —
  the PromptPotter app does, with an extra `account_count` (see below).
  It admits only a sender holding `X-Webhook-Secret` (credential `App webhook secret`, the app's
  `N8N_WEBHOOK_SECRET`): the path is in config files, so it is no secret.
  `responseMode: responseNode` → `Respond OK` returns `{ok:true}` immediately, then the rest runs async.
- **Door 2 — Hosted Signup Form**: a `formTrigger`-hosted public page (no website needed). Form field
  labels (`Email`, `Name`, `Use case`) **must** match the keys read in `Shape Form Signup`.
- **`known_in_crm`** is derived in `Triage` purely from whether `CRM Lookup` returned a row. It is
  stored on the Signups row and drives the Telegram message.

### The compact CRM preview (the one curated feature on the alert)

`Send Signup Alert` always shows name / email / source / use case / `Already in CRM: YES/no`. **When
`known_in_crm === 'yes'`**, the message text appends a short preview of the existing contact:

```
📇 In CRM as <status> · <groups>
🗒 Last topic: <last_topic>
📅 Since: <contact_created_at trimmed to YYYY-MM-DD>
```

Design constraints (intentional — do not expand):
- Read **directly** from `$('CRM Lookup').first().json` inside the Notify text expression. It is *not*
  routed through `Triage`/`Keep Signup`, so the signups table stays clean (8 columns) and `Triage` stays a
  plain Set node.
- Field selection is curated for "interesting at a glance": `status` (+ `groups`), `last_topic`, and
  the added-date. **`notes` is deliberately omitted** because it can be long.
- The whole block is a single gated ternary; a not-in-CRM signup renders none of it. Target size: a
  fresh signup fits ~half a small phone screen, an in-CRM one up to ~one screen — **never more**. If
  you change the field set, keep it short and keep `notes` out (or hard-truncate).

### Flow C — confirmation email (parallel branch; template owned by the website)

`Keep Signup` fans out to `Render Email` (HTTP Request) → `Send Confirmation Email` (Gmail).
- Runs **in parallel** with the Telegram alert. `Render Email` uses `onError: continueErrorOutput`
  (its error output is intentionally unconnected → on failure nothing downstream runs, the run still
  succeeds) and `Send Confirmation Email` is `onError: continueRegularOutput` — so a render or bounce
  failure never blocks the operator notification.
- **The branded email is NOT in this repo.** Its HTML/copy/design tokens live in **`promptpotter-web`**
  (the website), the single source of truth, alongside the brand images:
  - `promptpotter-web/src/lib/account-open-email.ts` — `renderAccountOpenEmail({firstName, useCase, year})`
    → `{ subject, html, text }`. All the logic (HTML-escaping `use_case`, the "there" greeting fallback,
    subject, plain-text alt, year) lives here. **Renamed from `waitlist-email.ts` on 2026-08-13**, and
    its copy now announces an approved account rather than a place in a queue — see the ⚠️ above.
  - `promptpotter-web/src/pages/api/account-open-email.ts` — thin Astro/Vercel serverless route
    (`prerender = false`, GET + POST) that calls the lib and returns the JSON.
- `Render Email` POSTs `{ first_name, use_case }` (from `Triage`) to that endpoint and gets back
  `{ subject, html, text }`. `Send Confirmation Email` then uses `sendTo = {{ $('Triage').item.json.email }}`,
  `subject = {{ $json.subject }}`, `message = {{ $json.html }}`. **No brand HTML, copy, colors, image URLs,
  or `app.promptpotter.com` references remain in the workflow** — the public template is fully generic.
- **Endpoint URL is a bound placeholder**, exactly like the sheet IDs: committed file =
  `YOUR_CONFIRMATION_EMAIL_ENDPOINT`; `.local` = `https://promptpotter.com/api/account-open-email`.
  The live workflow only works once `promptpotter-web` is deployed with the route — and as of
  2026-08-14 it is **not**: the newest Vercel build predates the rename, so the apex still answers
  the retired `/api/waitlist-email` and 404s the new one. Deploy before enabling the two nodes.
  The `.local` copy previously named `promptpotter.dev/api/waitlist-email` and was wrong twice over
  — the route was renamed and `.com` is the canonical domain — so an import would have 404'd on both
  counts. **Apex, not `www`:** `promptpotter.com` serves the route directly and `www.` 307s to it,
  so naming `www` buys a redirect hop on every send for nothing.
- Requires the **Gmail OAuth** credential bound on import.

**Design facts (now maintained in `promptpotter-web/src/lib/account-open-email.ts`, not here):** mobile-first;
bright warm paper `#F7F0DE` (matched to the hero image family; the site `--paper #F5F1EA` nudged warmer);
cobalt `#090C9B`; ember wordmark header banner; **no dark content card**; structure = wordmark → eyebrow +
heading + thank-you line → "thank you" hero image → two teaser cards whose images **alternate sides**
(`/product` "built like a template, model-agnostic, timeless"; `/docs` "open engine, hosted when you
want it") → optional `use_case` → reply-to-a-human line → footer. Both domains come from
`src/data/instance.ts` (`site_url`, `app_url`) rather than being written into the template — the old
hardcoded "invites open ~**June**" promise is gone, and so is the `.dev` host. Images served from
`promptpotter-web/public/email/`: `wordmark.jpg` (cropped ~70px),
`thankyou.jpg` (heart-sign wizard), `card-solutions.png` (jar), `card-howitworks.png` (wizard). To change
copy/layout/images, edit the website lib + `public/email/` — never this repo.

---

### Node / credential map (for binding on import)

- **Google Sheets OAuth** → `CRM Lookup`, `Add Contact to CRM` (the Entries doc). The signup row
  goes through the records store (`Keep Signup`).
- **Telegram Bot** → `Send Signup Alert`. Set `YOUR_CHAT_ID` on it.
- **App webhook secret** (Header Auth, name `X-Webhook-Secret`) → `Signup Webhook`: the one
  credential every webhook the app calls checks (the eval harness and Account Trail too).
- **Gmail OAuth** → `Send Confirmation Email`.
- After activating, copy the Webhook **Production URL** into the sender's own config, and grab the
  **Form Trigger** URL to share/bookmark. The variable this used to name, `N8N_WAITLIST_WEBHOOK_URL`,
  no longer exists — `promptpotter-web` dropped it from its `astro.config.mjs` env schema when the
  form was parked, so a revival introduces the variable rather than reusing one.

### Removed / do not reintroduce (unless explicitly asked)

A richer in-CRM-handling prototype was built and then reverted by decision. Do **not** re-add these
without the operator asking:
- A `Signup History` lookup node (prior-signup count / sources on the alert).
- A `🔁 Update CRM` button + `updatecrm` switch branch (`Lookup Signup (Update)` → `Update CRM (Entries)`
  → `Mark Re-engaged` → `Confirm Updated`) and the `re-engaged` status.
- Converting `Triage` to a Code node.
- Buttons on the alert and a Telegram Trigger here (Keep/Dismiss went 2026-11-28). A bot delivers to
  one webhook, menu-handler's, so this workflow never receives a tap; the CRM row is written on arrival.

The kept outcome from that round is **only** the compact CRM preview described above. The decision was:
keep the two-store model simple; surface *context* on the alert, not new write-paths.
