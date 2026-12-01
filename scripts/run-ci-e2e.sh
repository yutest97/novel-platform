#!/usr/bin/env bash
set -euo pipefail

require_env() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    echo "::error::缺少 E2E 环境变量 $name" >&2
    exit 1
  fi
}

require_env BASE_URL
require_env DATABASE_URL
require_env E2E_CONTAINER_DATABASE_URL
require_env ADMIN_EMAIL
require_env ADMIN_INITIAL_PASSWORD

COMPOSE=(docker compose -f infra/docker-compose.yml)

restart_worker() {
  local coordinator_mode="$1"
  local chapter_mode="$2"
  local label="$3"

  echo "[e2e] worker -> $label (coordinator=${coordinator_mode:-default}, chapter=${chapter_mode:-default})"
  DATABASE_URL="$E2E_CONTAINER_DATABASE_URL" \
    NOVEL_COORDINATOR_MODE="$coordinator_mode" \
    CHAPTER_MOCK_MODE="$chapter_mode" \
    "${COMPOSE[@]}" up -d --force-recreate --no-deps \
      --wait --wait-timeout 180 worker

  local worker_modes
  worker_modes="$("${COMPOSE[@]}" exec -T worker sh -lc \
    'printf "%s/%s" "${NOVEL_COORDINATOR_MODE:-default}" "${CHAPTER_MOCK_MODE:-default}"')"
  echo "[e2e] worker env -> coordinator/chapter=$worker_modes"
}

run_playwright() {
  pnpm --filter @novel/web exec playwright test "$@"
}

restart_worker mock-questions a1-legacy pass-a
run_playwright --grep-invert \
  '@concept|@world|@characters|@plot|@outlines|@story-bible-structure|@binding|@c1-writing'

restart_worker mock-concept a1-legacy pass-b
run_playwright --grep '@concept'

restart_worker mock-world a1-legacy pass-c
run_playwright --grep '@world'

restart_worker mock-characters a1-legacy pass-d
run_playwright --grep '@characters'

restart_worker mock-plot a1-legacy pass-e
run_playwright --grep '@plot'

restart_worker mock-outlines a1-legacy pass-f
run_playwright --grep '@outlines'

echo '[e2e] stop worker for structural Story Bible pass-g'
"${COMPOSE[@]}" stop worker
run_playwright --grep '@story-bible-structure'

echo '[e2e] keep worker stopped for binding pass-h'
run_playwright --grep '@binding'

restart_worker '' mock-c1-chapters pass-i
run_playwright --grep '@c1-writing'

echo '[e2e] segmented Playwright suite passed'
