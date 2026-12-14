#!/usr/bin/env bash
# Runs the daily briefing now, exactly as at 07:00: the real message goes to Telegram.
# Calls the briefing's "Run Briefing Now" webhook with its header secret.
# Needs .claude/n8n-api.env (N8N_API_URL) and .claude/briefing.env (BRIEFING_RUN_TOKEN), both gitignored.
set -euo pipefail
cd "$(dirname "$0")/.."
url=$(sed -n 's/^N8N_API_URL=["'\'']\{0,1\}\([^"'\'']*\).*/\1/p' .claude/n8n-api.env | tr -d '\r' | head -1)
token=$(sed -n 's/^BRIEFING_RUN_TOKEN=//p' .claude/briefing.env | tr -d '\r' | head -1)
[ -n "$url" ] && [ -n "$token" ] || { echo "missing N8N_API_URL or BRIEFING_RUN_TOKEN"; exit 1; }
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "X-Briefing-Token: $token" "${url%/}/webhook/briefing-run")
echo "briefing-run: HTTP $code"
[ "$code" = 200 ]
