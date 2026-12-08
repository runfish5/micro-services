# n8n Troubleshooting

## Subworkflows Not Reflecting Changes

Execution behaves differently than when you tested? You tested the subworkflow directly, not via the parent - and forgot to republish.

**Fix**: Republish the subworkflow.


If publish button won't work (an error like *1 node has issues, fix them before publishing.*):

<img src="assets/trouble-shooting-publish-error1.png" width="300">

1. Go to Executions
2. Pick a successful run → Copy to Editor
3. Publish

This works because the execution data fills in whatever n8n thinks is missing.

---

## Every Code Node Times Out After 60 s

Runs fail with `Task request timed out after 60 seconds — task runner is currently down`, all
with the same ~1m duration. The `Runner` service can't reach the task broker on `Primary`
(its log says "Waiting for task broker to be ready" or "Task broker is down"). The usual cause
is version drift: Runner and Primary must run the same n8n version, or the broker rejects the
runner.

**Fix**: redeploy `Runner` and `Primary` together (`railway redeploy -s <service> -y`);
Postgres and Redis can stay up. If Runner comes up while Primary is still migrating, redeploy
Runner once more after Primary is stable. Alerts still arrive through the error handler's
runner-proof branch (`10_error-handler/CLAUDE.md`).

---

## LLM Structured Output Errors

Error: "Model output doesn't fit required format", "Failed to parse", or an error naming the
structured output parser sub-node.

**Cause**: The LLM failed to return valid JSON matching the required schema. Smaller or older models struggle with structured output.

**Fix**: Use a model with stronger structured-output support, or simplify the schema (fewer required
fields, shallower nesting).

> **An empty error `{}` in the error handler is NOT this.** That line used to appear here, and it was
> wrong: n8n nests the error at `$json.execution.error`, so reading `$json.error` yielded `{}` on
> *every* failure and the handler's fallback labelled all of them `llm_schema_error`. If you see an
> empty error object, suspect the extraction path — not the model. See
> `10_error-handler/CLAUDE.md` § Absence is not a diagnosis.

---

## Apps Script Execution API

### 404 "Requested resource/entity was not found"

- **Most common:** You're using Script ID instead of Deployment ID
- **Fix:** Get the Deployment ID from Deploy > Manage deployments (starts with `AKfycb...`)

### 403 Permission Errors (incl. GCP Project Migration)

Switched to a new GCP project but kept the same Apps Script? This is the most common cause:

1. **Re-link Apps Script** — script.google.com → Project Settings → Change project → enter new **Project Number** (not ID)
2. **Re-authorize locally** — run `testWriteContactData()` from the Apps Script editor → accept OAuth consent for the new project
3. **Re-enable API** — GCP Console → APIs & Services → enable **Apps Script API** in the new project
4. **Reconnect n8n credential** — Disconnect → Reconnect the Google OAuth2 API credential (clears cached token)

Still 403? Verify all 3 scopes in `appsscript.json` match the n8n credential. See [credentials-guide.md](credentials-guide.md#403-troubleshooting) for the full table.

### Dataset Size Limitation

The Apps Script loads the entire sheet into memory to find rows:
- Works well for sheets < 5,000 rows
- May timeout or fail on very large sheets (10,000+ rows)
- Apps Script has 6-minute execution limit and ~6MB heap

---

## Rate Limit Errors (HTTP 429)

Error: "Rate limit exceeded" when using free-tier APIs (e.g., Groq 5 req/min).

**Fix**: Add a Split In Batches + Wait loop before your LLM node. Set batch size to your API's requests-per-minute limit, wait time to 60s.

**Workflow-specific:**

- **smart-table-fill**:
  1. Disconnect "Build Output Schema" → "Extract Data from String"
  2. Add **Split In Batches** node (Batch Size: 5)
  3. Add **Wait** node (60 seconds)
  4. Wire: `Build Output Schema → Split In Batches → Extract Data from String → Wait → (loop back to Split In Batches)`
  5. Connect Split In Batches **second output** (done) → "Merge Outputs"

---

## "Referenced node doesn't exist" After Import

Error: `Referenced node doesn't exist` with stack trace pointing to `workflow-data-proxy.js`.

**Cause**: Re-importing a workflow without deleting the old one first. n8n appends `1` to
colliding node names (`AI Classifier` → `AI Classifier1`) but expressions like
`$node['AI Classifier']` still reference the original name.

**Prevention**: Delete the old workflow before importing the updated version.

**Fix**:
1. Open the workflow in the n8n editor
2. Find nodes with `1` suffix (e.g., `AI Classifier1`, `Brave Search1`)
3. Either rename them back (remove the `1`) or update all `$node['...']` expressions to match
4. Save and republish

---

## "Could not get parameter" After Import (Google Sheets)

Error: `Could not get parameter "sheetName"` on a Google Sheets node that worked before export.

**Cause**: the node's **operation** is an expression (e.g. `append` or `appendOrUpdate` chosen at runtime).
When a workflow is imported or pasted, the editor cannot evaluate that expression, so it drops every
parameter that depends on the operation (sheet, columns, options) and keeps the expression without
its `=`. Found 2026-10-01 while testing smart-folder2table as a template.

**Prevention**: never put an expression on a resource or operation field. Pick a fixed operation
(`appendOrUpdate` covers both "new row" and "update this row"), or use two nodes.

**Fix**: re-select the operation, sheet and columns in the node, then save.

---

## Google OAuth "Client Authentication Failed"

<img src="assets/trouble-shooting-oauth-client-auth-failed.png" width="500">

OAuth callback fails with **"Client authentication failed"** when connecting a Google service in n8n.

The downloaded credential JSON filename contains the Client ID (e.g., `client_secret_000-000.apps.googleusercontent.com.json`). **Fix**: Check that the Client Secret in n8n matches the one for this Client ID in Cloud Console.
