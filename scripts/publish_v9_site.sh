#!/usr/bin/env bash
# Export finalized DGX Spark v9 Semantic Tree-Merge tasks, assemble static site/ (preserving all
# existing pika sessions & Final 120 data without requiring a running pika daemon), and optionally
# commit, push to GitHub, and trigger Render deployment.
#
# Usage:
#   scripts/publish_v9_site.sh --no-push           # export + sync site/ only (local verification)
#   scripts/publish_v9_site.sh --viewer --no-push  # also rebuild viewer/ via Docker node:22-slim
#   scripts/publish_v9_site.sh                     # export + sync site/ + commit + push + Render deploy
set -euo pipefail
cd "$(dirname "$0")/.."

REBUILD_VIEWER=0
DO_PUSH=1
for arg in "$@"; do
  case "$arg" in
    --viewer) REBUILD_VIEWER=1 ;;
    --no-push) DO_PUSH=0 ;;
    *) echo "Unknown arg: $arg" >&2; exit 2 ;;
  esac
done

python3 scripts/netbench_v9_export.py

if [[ "$REBUILD_VIEWER" == 1 || ! -d site-build ]]; then
  echo "Rebuilding viewer/ inside node:22-slim (domestic npmmirror, 0 bytes JMS)..."
  docker run --rm --name sql-trajectory-viewer-build \
    -u "$(id -u):$(id -g)" \
    -e HOME=/tmp \
    -e npm_config_cache=/tmp/.npm \
    -e npm_config_registry=https://registry.npmmirror.com \
    -v "$PWD":/repo \
    -w /repo/viewer \
    node:22-slim \
    bash -lc 'if [[ ! -d node_modules ]]; then npm ci --no-audit --no-fund; fi && npm run typecheck && npx vitest run --passWithNoTests && npm run build'
fi

# Sync fresh viewer bundle into site/ while preserving existing site/data/{sessions,search,s,stats,benchmark-120,netbench-final*}
cp site-build/index.html site/index.html
mkdir -p site/assets
cp -a site-build/assets/. site/assets/

# Copy v9 catalog and per-task public JSON files
mkdir -p site/data
cp netbench-site/netbench-v9-tasks.json site/data/netbench-v9-tasks.json
rm -rf site/data/netbench-v9
cp -R netbench-site/netbench-v9 site/data/netbench-v9

# Refresh every static deep-link index.html so all routes point to the latest viewer bundle
for route in public public/mswea public/benchmark public/benchmark-120 public/tasks public/tasks/v9 public/statistics public/search; do
  mkdir -p "site/$route"
  cp site/index.html "site/$route/index.html"
done

python3 - <<'PY'
import json, pathlib, shutil

site = pathlib.Path("site")
index_html = site / "index.html"
updated = 0

sessions = site / "data/sessions.json"
if sessions.is_file():
    for s in json.loads(sessions.read_text(encoding="utf-8")).get("items", []):
        d = site / "public/s" / s["id"]
        d.mkdir(parents=True, exist_ok=True)
        shutil.copy(index_html, d / "index.html")
        updated += 1

for catalog in ("netbench-tasks-site.json", "netbench-final-tasks.json", "netbench-v9-tasks.json"):
    p = site / "data" / catalog
    if p.is_file():
        for t in json.loads(p.read_text(encoding="utf-8")).get("tasks", []):
            d = site / "public/tasks" / t["id"]
            d.mkdir(parents=True, exist_ok=True)
            shutil.copy(index_html, d / "index.html")
            updated += 1

print(f"Refreshed {updated} static deep-link index.html files.")
PY

if [[ "$DO_PUSH" == 0 ]]; then
  echo "Local site assembly complete (--no-push)."
  exit 0
fi

# Security guard: ensure no secrets staged or untracked in repo
git add netbench-site/netbench-v9-tasks.json netbench-site/netbench-v9 \
  site/index.html site/assets site/data/netbench-v9-tasks.json site/data/netbench-v9 site/public \
  scripts/netbench_v9_export.py scripts/publish_v9_site.sh scripts/build_site.sh \
  viewer/src/App.tsx viewer/src/pages/FinalNetbenchTasks.tsx viewer/src/pages/NetbenchTasks.tsx

if git diff --cached | grep -qE 'github_pat_|-----BEGIN .*PRIVATE KEY|api\.render\.com/deploy'; then
  echo "ABORT: secret pattern detected in staged diff!" >&2
  exit 1
fi

V9_COUNT="$(python3 -c 'import json; print(len(json.load(open("netbench-site/netbench-v9-tasks.json"))["tasks"]))')"
if ! git diff --cached --quiet; then
  git -c user.name="trajectory-bot" -c user.email="trajectory-bot@users.noreply.github.com" \
    commit -m "Publish ${V9_COUNT} NetBench v9 Semantic Tree-Merge tasks"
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
