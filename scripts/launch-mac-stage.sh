#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-3030}"

echo "Starting Prolink Stage Engine on port ${PORT}..."
node src/server/index.js &
SERVER_PID=$!

trap 'kill ${SERVER_PID} 2>/dev/null || true' EXIT
sleep 1

if [[ "$(uname -s)" == "Darwin" ]]; then
  if [[ -d "/Applications/Google Chrome.app" ]]; then
    open -na "Google Chrome" --args --app="http://localhost:${PORT}/"
    open -na "Google Chrome" --args --app="http://localhost:${PORT}/projector"
  else
    open "http://localhost:${PORT}/"
    open "http://localhost:${PORT}/projector"
  fi
fi

wait ${SERVER_PID}
