# CLAUDE.md — 04 inbox-attachment-organizer

n8n workflow that files email attachments to Google Drive using AI. Design priorities: one Google
OAuth for Gmail, Drive and Sheets, and two AI stages to cut cost (a cheap classifier for every
email, the extractor only for financial ones).

**Read `mainflow.md` before the workflow JSON.** It has the node-by-node flow and the sub-workflow
call points.

## Where things are

| File | What |
|---|---|
| `workflows/inbox-attachment-organizer.json` | main workflow (54 nodes) |
| `workflows/subworkflows/stopped-emails.json` | the held-back list: the briefing's `inbox` section and `/rerun_attachments` (menu-handler agent). Live ID `7A07MNHtaj2tnbbX` |
| `workflows/subworkflows/gmail-processor-datesize.json` | Gmail search → target workflow per email. Its Config defaults catch up the organizer. Live ID `eShHXaF_dgYe0K2lMb8AY`. Docs: `docs/gmail-processor-datesize.md` |
| `workflows/gmail-backup.json` | standalone backup, verify and restore of the mailbox. Live ID `13vNowtGuPAKnfhj`. Docs: `docs/gmail-backup.md` |
| `../03_any-file2json-converter` | converts each attachment to text. See its `CLAUDE.md` |
| `../shared/gdrive-recursion.json` | path → Drive folder ID through the `PathToIDLookup` sheet; creates missing folders. Live ID `zBC03d42z8A_SjE0JSM5G` |
| `../02_smart-table-fill` | the contact branch calls `record-search` and `smart-table-fill` (named `smart-CRM-fill` on the instance) |
| `docs/setup-guide.md` | setup steps, `Billing_Ledger` (16 columns) and `PathToIDLookup` schemas |
| `docs/template-listing.md` | the creator-portal fields as submitted. Rules: `../docs/template-submission.md`; the main sticky lives only in the JSON |

`gmail-processor-datesize` and `gmail-backup` are independent: neither calls the other.

## Ledger grain

**One row per invoice, keyed by `invoice_number`.** Invoice + receipt = 1 row. Two orders = 2
rows. Row count never follows attachment or email count. Case table: `README.md` FAQ.

`Prepare Ledger Row` groups by `invoice_number`; `Upsert Ledger Row in Sheets` uses `appendOrUpdate` on that
column. `16_commitments-ledger` reconciles against these rows; nothing in that matching may write
back into either book.

Rules for `Prepare Ledger Row`, and for any many-to-one Code node:

1. **`pairedItem` is mandatory.** Without it `Build Report Message` fails with "Paired item data ...
   is unavailable" *after* the sheet write: the ledger is correct while the run reads as failed.
2. **Placeholder invoice numbers are not keys.** `-`, `N/A`, `UNKNOWN` and the like get an
   `AUTOKEY::<party>::<date>::<msg-id>` key. The message id is required (one sender can send two
   unkeyed documents on one day). "Contains `::`" finds every project-assigned key.

## LLM limits

- One email costs about 5,000 tokens: classifier (about 1.9k), one extractor call per attachment
  (2.4k–3.8k), contact branch.
- **Every LLM call runs before the first write.** Classifier, then (financial only) the extractor
  one document per pass (`Loop Over Documents`), then the contact fill, then `Route by Email
  Category` and the writes: Drive, ledger, report. The documents rejoin the filing branch at
  `Join Documents`. So a stop on a daily quota leaves nothing written, and a rerun files the email
  once; no write needs a check-before-write. Keep it that way: a new LLM call goes before the router.
- **A failed text LLM call fails the run.** `Classify Email` (2 tries) and `Extract Invoice Data`
  (4 tries, 5 s apart) retry in the node; a call that still fails fails the run with the LLM's
  message, and the error handler files it for the resolver's retry, like any failure (a 429 is
  `rate_limit`, retryable; a 402 is `billing_error`, for a person). smart-table-fill reports a
  failed batch in `extraction_error` and goes on; contact-memory-update fails. Only the vision LLM's
  free daily quota holds an email back (below).
- **Not every MIME part is an attachment.** `Drop Non-Attachment Parts` drops every part whose bytes
  the HTML embeds (the mail parser turns each `cid:` part into a `data:` URI), and every S/MIME or PGP
  signature, so logos and `smime.p7s` never reach the vision LLM, the extractor or Drive. The rest
  are renumbered from `attachment_0`.
- The vision LLM free tier allows 5 requests per minute and 20 per day. The converter sends one
  image at a time, 13 s apart **across all runs**: the next free slot is one row in the data table
  `vision_pacing`, taken by compare-and-swap, so overlapping organizer runs (a poll during a
  backfill) still queue. A per-minute 429 that gets through anyway waits and retries. The daily
  cap is not paced, so a backlog of real image attachments still needs a paid tier.
- **A used-up daily vision quota holds the email back, it does not file it.** The converter reads
  the 429 body (the LLM node drops it, so `Read Quota Error` repeats the call over HTTP) and only a
  per-DAY quota id blocks; the per-minute one waits and retries. The block is a row in the data
  table `vision_quota`; until it expires no image is sent. Each held-back email gets a row in
  `stopped_emails`, keeps `inProgress`, and the first one per model and quota day (same reset hour
  or same local day) sends one Telegram message with a Rerun button. The classifier, the extractor
  and the contact fill hold back the same way on their per-day limit: same list, `stopped_by` names
  the stage, the message names stage, model, limit and reset. The briefing shows an alert while
  rows remain.
  `/rerun_attachments` clears the block and runs every row again: use it after a key or model
  change, before the reset. The HTTP repeat costs one request when the window has just cleared.
- The classifier reads at most 12,000 characters of the body: a free-tier request above 8,000
  tokens is refused as too large ("your request is invalid").

## Production mistakes become eval rows

**Every email that finishes leaves a record of what `Classify Email` saw and answered.** After
`Remove inProgress Label`, `Anonymize Classifier Record` builds the classifier's input exactly as
the prompt reads it, and `Keep Classifier Record` keeps it in the Records Store table
`classify_email`. It neither waits nor fails the run. **Every run adds a row** (no key): a rerun or
a replay adds another row for the same `message_id` instead of overwriting, so the answer that
went out stays next to every later one, each with the store's time `at`. The earliest row of an
email is what production did. n8n drops its own run after 45 days; this pseudonymized record
stays. An email held back on a daily quota writes no record until its rerun finishes.

**Pseudonymized before it leaves n8n:**
- The owner is always John Doe, `john.doe@example.com`. Names in `owner_aliases`
  (Set Run Config: a middle name, a handle) are removed. The company name becomes Doe. The repo
  holds the placeholder `YOUR_OWNER_ALIASES`; `wf:push` fills it from live, or on a first push from
  `.claude/n8n-values.env`, so a middle name never reaches the public repo.
- Every other person the headers name (sender, recipients, copies, reply-to), and the name the
  classifier extracted, gets a stand-in name and address from a hash of their address, so one
  person reads the same in every record. Such a name is replaced as written, Capitalized or in
  capitals, and in lower case only inside a handle or link, so a party called Mark Will leaves
  "will" alone. A person named only in the body keeps their name here; step 3 of the routine
  takes it out.
- An organisation keeps its name: a legal form (`Limited`, `GmbH`, `PBC`…), a name that appears in
  its domain, or a display name that, its tags like `(he/him)`, `[EXT]` or `via LinkedIn` aside,
  holds a digit, a slash or an @. A role mailbox like `no-reply` keeps its local part.
- A street address with its house number, in capitals too, becomes `Musterstrasse 1`, with `0000 Musterstadt` for the
  postcode and town right after it. A `-weg`, `-platz` or `-allee` counts only with its postcode
  and town, so `Arbeitsweg 20` and `Parkplatz 12` stay.
- The digits of IBANs, Swiss social-security numbers, card numbers, phone numbers (with or without
  spaces, and inside `tel:` links) and labelled personal numbers (customer, contract, policy,
  member, insured, patient, passport) become zeros. Receipt and invoice numbers, amounts and dates
  stay. A 10-digit number starting with 0 counts as a phone number.
- Every link becomes `[link]`, in the attachment text and the answer too: a link can carry a
  session secret (a card-update link once did).
- `npm run test:anonymizer` runs the node's code from the workflow JSON on made-up mail. A rule
  added after a leak gets a test there; the repo is public, so test data stays invented.

**The routine:**
1. A wrong decision shows up: a file in the wrong Drive folder, an invoice not filed, a ledger
   row too many.
2. Find its message id in `classify_email`: the earliest row is the answer production acted on.
3. Add one row to the private eval dataset:
   - `query` copied from the record, after Claude reads it for what the code cannot see (a person
     named only in the body, a name in a signature, an address in prose) and replaces each the way
     the code would: a stand-in name, `Musterstrasse 1`, zero digits;
   - the right answer, marked `check` until the owner confirms it;
   - where the mistake was found.
4. If the classifier answered correctly, the mistake is code: for example, a financial email
   files every attachment, a passport copy included. Code mistakes go on the fix list, not into
   the dataset.
5. Before a classifier prompt goes live, it replays the whole dataset through the eval harness
   (`../shared/CLAUDE.md`).

The read in step 3 holds while rows come one mistake at a time. A bulk import needs a dedicated
PII detector there instead; the owner's notes list candidates.

The dataset holds personal mail even when pseudonymized: it never goes into a repo.

## Non-obvious architecture

**One execution per email.** The trigger hands each email to `Process Each Email`, which runs this
workflow again from the catch-up entry. Everything after the entry reads one email (`first()`, one
cleaned body), so a poll that returned several emails used to file the first and leave the rest in
`inProgress` with no error. `Merge All Branches` passes on one item (choose branch, input 2):
labels set once. Inputs 1 and 2 both come from `Update Contact Record`, after the last LLM call:
measured in a sandbox (executions 14699–14702), n8n runs a 3-input choose-branch Merge at the end
of a run when 2 of its 3 inputs have data, never with 1; a 2-input one never runs with 1.

**Backfill has one path: `gmail-processor-datesize` with its Config defaults.** Open it, click
**Execute workflow**, and click again until `Summarize Run` shows `left_for_next_run: 0`. From an
agent session, call it from a throwaway webhook workflow that passes nothing (at most
`max_emails`), then delete that workflow. It finds the emails the organizer missed and runs the
organizer's catch-up entry once per email, one after another, 45 s apart, so each passes the same
guards as live mail: inline images dropped, the shared vision slot, the vision per-minute waits,
and the stopped list when the vision daily quota runs out (one alert per model and day, the run
goes on; `/rerun_attachments` files them after the reset). A target run that fails (a vision 429
that outlasts its waits, or a text LLM call that fails) stops the processor there after one
alert, and the next click continues. Never call the organizer directly in a loop, and never
start two backfills at once.

**Three Gmail labels.** `inProgress` is set at the start and removed at the end, so an email that
keeps it is a failed run, including runs that hung or were wired wrong and never raised an error.
`n8n` marks a finished run. `gdr` marks a saved attachment. The contact branch and the routed
branch (notify, financial, fallback) converge at `Merge All Branches` → `Add n8n Label` → `Remove inProgress Label`; the Merge is
what guarantees the tags fire exactly once. This proves a run completed, not that its data is right.

**The trigger skips finished mail (`-label:n8n` in its search).** n8n does not keep the Gmail
trigger's position: the stored `lastTimeChecked` stays where the workflow was last saved, so a
restart of the main service polls again from there and runs every email since. The label makes
that replay skip each finished email. Only an unfinished one (`inProgress`) runs again. Before the
filter, a restart on 2026-12-08 re-sent about 20 Telegram pings for mail back to Nov 30.

**Optional archiving.** `archive_when_filed` is a field in the node `Set Run Config` (default
`false`). When `true`, `Remove inProgress Label` also removes `INBOX` from an email whose document
was filed (`Add gdr Label` ran). It is a label change only and runs last, so a failed run never archives.

**A "validation error" on `Classify Email` has two possible causes.** The node compiles the
schema of `Classifier Output Schema` before it sees model output, so a schema defect (for example a
duplicate entry in `required`) fails every run. A model wrapping its JSON in prose fails only now
and then, and `maxTries: 2` covers it. Read the execution to tell which: a schema failure names
the schema, a parse failure says the output does not fit the format.

**Financial emails without attachments** skip the Drive upload but are still written to the ledger
and reported.

**A re-run reuses the filed copy.** `Find Filed Copy` looks in the target folder for a file of the
same name and bytes; only when none is there does `Upload File to Drive` run, and `Merge Filed`
rejoins both paths. A re-run that extracts another date targets another folder and files again.

**The catch-up search excludes `label:gdr`**, so a filed email costs no second classification. It excludes `category:promotions` because the called path
enters at `Set Run Config` and skips `Skip Promotions`. Keep the processor rule-free: no whitelist,
no labels.

**`PathToIDLookup` is keyed on `path` alone.** A test copy with another `root_folder_id` but the
same `target_path` gets a cache hit and writes into the real `/Accounting` tree. A test must
change `root_path` and `root_folder_id` together.

**Successful runs are listed, without their files.** The organizer saves every run
(`saveDataSuccessExecution: all`). The growth guard deletes the files of a successful run an hour
after it ended (`projects/n8n/docs/infra-ops.md`); the attachments stay in the mailbox. A failed
run keeps its files for the error handler and a retry. The five workflows it calls still run with
`saveDataSuccessExecution: none`: the organizer's run shows what they returned. A catch-up stores
one run per email.

**`gmail-backup` stores nothing in n8n, on purpose.** Keep `saveDataSuccessExecution: none` and
`saveDataErrorExecution: none`, and keep `Save Email to Drive` as one HTTP request: a Convert to
File + Drive node pair would write every email into n8n's own database.
