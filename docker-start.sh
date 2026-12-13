#!/usr/bin/env bash
set -eu

api=""
web=""
cleanup() {
  test -z "$api" || kill "$api" 2>/dev/null || true
  test -z "$web" || kill "$web" 2>/dev/null || true
  wait || true
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

python -m uvicorn backend.main:app --host 127.0.0.1 --port "$TECHNOAI_API_PORT" &
api=$!
node /app/web/node_modules/next/dist/bin/next start /app/web --hostname 0.0.0.0 --port "$TECHNOAI_WEB_PORT" &
web=$!
# Either service exiting unexpectedly makes Compose restart the container.
wait -n "$api" "$web" || exit $?
exit 1
