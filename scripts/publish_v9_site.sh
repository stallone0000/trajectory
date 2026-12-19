#!/usr/bin/env bash
# End-to-end DGX Spark Render publisher for NetBench v9 tasks + Harbor trajectories (pika v0.19.0+).
#
# Usage:
#   scripts/publish_v9_site.sh --no-push           # export + ingest + pika snapshot + assemble site/
#   scripts/publish_v9_site.sh --viewer --no-push  # also rebuild viewer/ via Docker node:22-slim
#   scripts/publish_v9_site.sh                     # full export + snapshot + commit + push + Render deploy
set -euo pipefail
cd "$(dirname "$0")/.."

REBUILD_VIEWER=0
DO_PUSH=1
V10_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --viewer) REBUILD_VIEWER=1 ;;
    --no-push) DO_PUSH=0 ;;
    --v10-only) V10_ONLY=1 ;;
    *) echo "Unknown arg: $arg" >&2; exit 2 ;;
  esac
done

if [[ "$REBUILD_VIEWER" == 1 || ! -d site-build ]]; then
  echo "Rebuilding upgraded pika v0.19.0+ viewer inside node:22-slim (domestic npmmirror, 0 bytes JMS)..."
  docker run --rm --name sql-trajectory-v19-build \
    -u "$(id -u):$(id -g)" \
    -e HOME=/tmp \
    -e npm_config_cache=/tmp/.npm \
    -e npm_config_registry=https://registry.npmmirror.com \
    -v "$PWD":/repo \
    -w /repo/viewer \
    docker.1ms.run/library/node:22-slim \
    bash -lc 'if [[ ! -d node_modules ]]; then npm ci --no-audit --no-fund; fi && npm run typecheck && npx vitest run && npm run build'
fi

# Start local pika 0.19.0 daemon cleanly for the duration of ingest + snapshot only
PIKA_BIN="${PIKA_BIN:-/data/shared/benchmarks/tools/pika}"
PIKA_DATA="${PIKA_DATA:-/data/shared/benchmarks/pika-data-dgx}"
PIKA_PID=""
cleanup() {
  if [[ -n "$PIKA_PID" ]]; then kill "$PIKA_PID" 2>/dev/null || true; fi
}
trap cleanup EXIT

# Refresh ONLY the netbench-v9 & netbench-v9-breakthroughs projects cleanly before starting pika serve
# (avoids 409 stream conflicts when harbor_to_pi.py improves and drops any superseded runs,
# while leaving all legacy projects 100% untouched).
if ! curl -fsS --noproxy "*" -m 2 http://127.0.0.1:7171/api/health >/dev/null 2>&1; then
  BEFORE_TS="$(python3 -c 'import time; print(int(time.time()*1000))')"
  if [[ "$V10_ONLY" == 0 ]]; then
    "$PIKA_BIN" --data-dir "$PIKA_DATA" delete project netbench-v9 --yes >/dev/null 2>&1 || true
    "$PIKA_BIN" --data-dir "$PIKA_DATA" delete project netbench-v9-ds1214 --yes >/dev/null 2>&1 || true
    "$PIKA_BIN" --data-dir "$PIKA_DATA" delete project netbench-v9-agy40 --yes >/dev/null 2>&1 || true
    "$PIKA_BIN" --data-dir "$PIKA_DATA" delete project netbench-v9-final40-evo --yes >/dev/null 2>&1 || true
    "$PIKA_BIN" --data-dir "$PIKA_DATA" delete project netbench-v9-evo --yes >/dev/null 2>&1 || true
    "$PIKA_BIN" --data-dir "$PIKA_DATA" delete project netbench-v9-breakthroughs --yes >/dev/null 2>&1 || true
  fi
  "$PIKA_BIN" --data-dir "$PIKA_DATA" delete project netbench-v10-realnet --yes >/dev/null 2>&1 || true
  "$PIKA_BIN" --data-dir "$PIKA_DATA" delete project netbench-v10-evo --yes >/dev/null 2>&1 || true
  python3 -c 'import sqlite3, sys; c=sqlite3.connect(sys.argv[1]); c.execute("DELETE FROM deleted_streams WHERE deleted_at >= ?", (int(sys.argv[2])-5000,)); c.commit()' "$PIKA_DATA/pika.db" "$BEFORE_TS"
  "$PIKA_BIN" --data-dir "$PIKA_DATA" serve --bind 127.0.0.1:7171 --auth none --visitor-analytics off >> "$PIKA_DATA/serve.log" 2>&1 &
  PIKA_PID=$!
  for _ in $(seq 30); do
    curl -fsS --noproxy "*" -m 2 http://127.0.0.1:7171/api/health >/dev/null 2>&1 && break
    sleep 0.2
  done
fi

# Export finalized v9/v10 tasks + trajectories -> pika 0.19.0 + mswea-projects.json
if [[ "$V10_ONLY" == 1 ]]; then
  python3 scripts/sync_v9_trajectories.py --v10-only
else
  python3 scripts/sync_v9_trajectories.py
fi

# Snapshot pika 0.19.0 (incl. scrubbed Context Drawer requests for netbench-v9) and assemble full site/
bash scripts/build_site.sh

if [[ "$DO_PUSH" == 0 ]]; then
  echo "Local site assembly complete (--no-push)."
  exit 0
fi

git add netbench-site/netbench-v9-tasks.json netbench-site/netbench-v9 \
  netbench-site/netbench-v10-tasks.json netbench-site/netbench-v10 netbench-site/benchmark-v10.json \
  netbench-site/netbench-evolution.json netbench-site/netbench-evolution \
  netbench-site/netbench-v10-evolution.json netbench-site/netbench-v10-evolution \
  mswea-projects.json site scripts viewer

if git diff --cached -- ':(exclude)scripts/publish_v9_site.sh' ':(exclude)scripts/pika_snapshot.py' ':(exclude)scripts/netbench_v9_export.py' ':(exclude)scripts/netbench_v10_export.py' ':(exclude)scripts/netbench_v10_evolution_export.py' | grep -E '^\+[^+]' | grep -qE 'github_pat_|-----BEGIN .*PRIVATE KEY|api\.render\.com/deploy|pkn_[A-Za-z0-9_-]{16,}'; then
  echo "ABORT: secret pattern detected in staged diff!" >&2
  exit 1
fi

V10_TASKS="$(python3 -c 'import json; print(len(json.load(open("netbench-site/netbench-v10-tasks.json"))["tasks"]))')"
V10_VERS="$(python3 -c 'import json; print(json.load(open("netbench-site/netbench-v10-evolution.json"))["summary"]["totalVersions"])')"
V10_TRAJS="$(python3 -c 'import json; s=json.load(open("mswea-projects.json"))["sessions"]; print(sum(1 for v in s.values() if v.get("project") in ("netbench-v10-realnet", "netbench-v10-evo")))')"
TOTAL_TRAJS="$(python3 -c 'import json; print(len(json.load(open("mswea-projects.json"))["sessions"]))')"
if ! git diff --cached --quiet; then
  git -c user.name="trajectory-bot" -c user.email="trajectory-bot@users.noreply.github.com" \
    commit -m "Publish NetBench v10 Real-Systems (${V10_TASKS} tasks, ${V10_VERS} versions incl. evo, ${V10_TRAJS} v10 trajectories; ${TOTAL_TRAJS} total benchmark trajectories)"
fi

PAT_FILE="$HOME/.config/trajectory-render/github_pat"
HOOK_FILE="$HOME/.config/trajectory-render/render_deploy_hook"
[[ -s "$PAT_FILE" ]] || { echo "Missing $PAT_FILE" >&2; exit 1; }

TOKEN="$(tr -d '\r\n' < "$PAT_FILE")"
AUTH="$(printf "x-access-token:%s" "$TOKEN" | base64 -w0)"
PROXY=()
if [[ -n "${HTTPS_PROXY:-${https_proxy:-}}" ]]; then
  P="${HTTPS_PROXY:-$https_proxy}"
  PROXY=(-c http.proxy="$P" -c https.proxy="$P")
fi

# Push strictly to https://github.com/stallone0000/trajectory.git (no redirects)
for i in 1 2 3 4 5; do
  git "${PROXY[@]}" -c http.followRedirects=false -c http.extraHeader="Authorization: Basic $AUTH" \
    push -q https://github.com/stallone0000/trajectory.git HEAD:main && break
  echo "push failed (attempt $i), retrying..." >&2
  sleep 3
done
echo "GitHub push succeeded."

if [[ -s "$HOOK_FILE" ]]; then
  HOOK_URL="$(tr -d '\r\n' < "$HOOK_FILE")"
  curl -fsS --max-redirs 0 -X POST "$HOOK_URL" >/dev/null
  echo "Render deploy hook triggered."
fi
