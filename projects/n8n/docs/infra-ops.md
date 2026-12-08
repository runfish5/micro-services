# Infrastructure Operations

Infrastructure and container-layer operations for the n8n instance. Separate from n8n workflow-level troubleshooting (see `troubleshooting.md`).

## Binary Data Mode

n8n keeps binary data (email attachments, PDFs, images) for as long as it keeps the run they
belong to. Where it keeps them depends on `N8N_DEFAULT_BINARY_DATA_MODE`:

| Mode | Where | Works in queue mode? |
|---|---|---|
| `database` | table `binary_data` in PostgreSQL | yes. This is what a queue-mode instance uses |
| `filesystem` | files on the n8n container's disk | **no.** Primary and worker are separate containers with no shared disk, so one cannot read what the other wrote |
| `s3` | external object storage | yes, licensed feature |

An earlier version of this page recommended `filesystem`. That advice only holds for a
single-container instance. On the queue-mode setup described here, attachments live in Postgres
and count against its volume, until the guard deletes them (below). A run of the
inbox-attachment-organizer holds about 100 KB of run data on disk.

So the size of the database is governed by four things, each decided in exactly one place:

| Question | Decided by |
|---|---|
| Is a run stored at all? | the workflow settings `saveDataSuccessExecution` / `saveDataErrorExecution` |
| How long is it kept? | `EXECUTIONS_DATA_MAX_AGE` (pruning, below) |
| Are its files kept? | the growth guard: a file stays only while its run needs it (below) |
| What if something still runs away? | the 2,000-run ceiling (below) and the growth guard's limits |

## Execution Pruning (n8n Built-in)

n8n deletes old runs by itself, configured through environment variables. Pruning runs on the
**primary** only, so the variables are set there and nowhere else:

| Variable | n8n default | This setup |
|----------|-------------|------------|
| `EXECUTIONS_DATA_PRUNE` | `true` | `true` |
| `EXECUTIONS_DATA_MAX_AGE` | `336` (hours = 14 days) | `1080` (45 days): how long a run is kept |
| `EXECUTIONS_DATA_PRUNE_MAX_COUNT` | `10000` | `2000`: a ceiling that protects the volume, not a retention |

The age decides how long runs stay: in normal use about 1,000 runs are stored and the ceiling
never acts. A big batch (an eval, a catch-up) reaches it, and then the **oldest** runs go first.
Why 2,000: that many organizer runs, the heaviest common kind, are about 200 MB, which keeps the
volume below the guard's 70% warning; n8n's default of 10,000 would allow about 1 GB.

**Current state (2026-12-08): live matches this table** (set on the primary; the worker and runner
hold none of these). Check with `railway variables --service primary`: the oldest finished run
must be at most 45 days old and at most 2,000 runs stored.

Pruning deletes rows; PostgreSQL then reuses that space but does not hand it back to the volume
(see VACUUM below). That is fine: a table that stops growing is the goal.

A run that is `waiting` (a Wait node, a form, a send-and-wait) is not pruned by age: one waiting
since May 2026 is still stored.

**n8n keeps no files of a successful run.** n8n itself keeps a run's files (attachments,
downloads) for as long as the run, and leaves them behind in `binary_data` when it removes the
run. The growth guard decides instead, with one rule: a file stays only while its run needs it,
meaning the run is still stored and is running, waiting, failed or manual (the editor). Every other
file is deleted `file_hours` (1) after its run ended: the files of a successful run, and those of
a run that is gone. A successful run stays in the list with all its steps, without its files; the
attachments are still in the mailbox.

If runs older than the limit are still there, do not assume the variable is the cause. Run
`scripts/db-guard.sh preflight` and read `executions`: per status and mode it shows the age of
the oldest run (`oldest_days`, to compare with `EXECUTIONS_DATA_MAX_AGE`) and how many runs are
soft-deleted or have no end time.

## Run-Time Limit

| Variable | n8n default | This setup |
|----------|-------------|------------|
| `EXECUTIONS_TIMEOUT` | `-1` (none) | `900` (seconds): every run ends after 15 minutes |
| `EXECUTIONS_TIMEOUT_MAX` | `3600` | `7200`: the most a single workflow may ask for |

A workflow that legitimately runs longer sets its own `executionTimeout` in its settings, up to
the maximum. This is the only limit that acts *before* a run writes its data.

## Database Growth Guard

[`14_db-janitor`](../14_db-janitor/workflows/mainflow.md) is a small sixth service next to
Postgres (variables: [`railway/db-guard.env.example`](railway/db-guard.env.example)). It checks
the database every 2 minutes, switches off a workflow that stores too much, and switches off everything with a trigger when the
volume passes 85%. Alerts, allowances for big jobs and the disk-full recovery steps are in its
[runbook](../14_db-janitor/docs/runbook.md).

## Volume Management

### Monitoring

The growth guard measures the volume from inside Postgres (all databases plus the write-ahead
log) and warns at 70%. The host's metrics dashboard shows the same volume from outside; the two
differ by a fixed overhead, which the guard's `overhead_mb` accounts for.

### Write-Ahead Log

The write-ahead log (`pg_wal`) lives on the same volume as the data. PostgreSQL's default
`max_wal_size` is 1 GB: on a 500 MB volume the log alone may fill the disk during heavy writing.
`scripts/db-guard.sh tune-wal` sets `max_wal_size = 64MB` and `min_wal_size = 32MB`.

### VACUUM

PostgreSQL doesn't return disk space after deleting rows.

```sql
-- Standard VACUUM: non-blocking, makes the space reusable inside the table
VACUUM ANALYZE;

-- Full VACUUM: rewrites the table and returns space to the volume
VACUUM FULL execution_data;
```

`VACUUM FULL` blocks the table and **needs free space of about the size the table will have
afterwards**. On a nearly full volume it fails, and on a full one Postgres does not start at all.
For that case see "If the disk is full anyway" in the
[runbook](../14_db-janitor/docs/runbook.md).

Which variable sits on which service, and every secret: [`setup.md`](setup.md).
