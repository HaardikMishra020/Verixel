#!/usr/bin/env bash
# Deploy one commit to the preview server (milestone 0.8). Run on the server from the checkout,
# by CI over SSH or by hand:   deploy/deploy.sh <commit-sha>
# Pulls the images CI built for that commit, starts them, and waits for the health checks. If they
# do not pass within HEALTH_TIMEOUT seconds, the previous images are started again and it exits 1.
set -euo pipefail
cd "$(dirname "$0")/.."

TAG="${1:?usage: deploy/deploy.sh <commit-sha>}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-180}"
STATE=deploy/.current-tag          # the tag that last passed its health checks
COMPOSE=(docker compose -f docker-compose.yml -f deploy/compose.preview.yml --profile preview)
[ -f .env ] || { echo "no .env on the server (copy .env.example and fill it in)"; exit 1; }
PREVIOUS="$(cat "$STATE" 2>/dev/null || true)"

healthy() {
  # api: database reachable; parser: up; web: serves a page; worker: still running.
  "${COMPOSE[@]}" exec -T api node -e "fetch('http://localhost:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" &&
  "${COMPOSE[@]}" exec -T api node -e "fetch('http://parser:8000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" &&
  "${COMPOSE[@]}" exec -T api node -e "fetch('http://web:3000/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))" &&
  [ "$("${COMPOSE[@]}" ps --status running --services | grep -cx worker)" = 1 ]
}

start() {
  VERIXEL_TAG="$1" "${COMPOSE[@]}" pull --quiet parser api worker web
  VERIXEL_TAG="$1" "${COMPOSE[@]}" up -d --remove-orphans
}

wait_healthy() {
  local until=$((SECONDS + HEALTH_TIMEOUT))
  while [ $SECONDS -lt $until ]; do
    if healthy 2>/dev/null; then return 0; fi
    sleep 5
  done
  return 1
}

echo "deploying $TAG (previous: ${PREVIOUS:-none})"
start "$TAG"
if wait_healthy; then
  echo "$TAG" > "$STATE"
  sed -i "s/^VERIXEL_TAG=.*/VERIXEL_TAG=$TAG/" .env   # so a plain `docker compose up` keeps this version
  docker image prune -f --filter "until=168h" >/dev/null || true
  echo "deployed $TAG"
  exit 0
fi

echo "health checks failed for $TAG" >&2
"${COMPOSE[@]}" logs --tail 40 api worker parser web >&2 || true
if [ -n "$PREVIOUS" ]; then
  echo "rolling back to $PREVIOUS" >&2
  start "$PREVIOUS"
  wait_healthy && echo "back on $PREVIOUS" >&2 || echo "the previous version is not healthy either: look now" >&2
fi
exit 1
