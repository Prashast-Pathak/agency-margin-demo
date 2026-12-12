#!/usr/bin/env bash
set -euo pipefail
BASE_URL="${MARGINBRIEF_URL:-http://127.0.0.1:8787}"
curl --fail --silent --show-error "$BASE_URL/api/health" >/dev/null
curl --fail --silent --show-error "$BASE_URL/api/ready" >/dev/null
printf '%s\n' "MarginBrief is healthy at $BASE_URL"
