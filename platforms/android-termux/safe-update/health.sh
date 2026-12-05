#!/usr/bin/env bash
# Healthy = API (3001) and UI (3000) both answer HTTP. Any HTTP status counts as an answer.
api="${UMBREL_API_PORT:-3001}"; ui="${UMBREL_UI_PORT:-3000}"
for _ in $(seq 1 "${UA_HEALTH_TRIES:-30}"); do
  if curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$api/" && curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$ui/"; then
    echo "saudável"; exit 0
  fi
  sleep 2
done
echo "não respondeu nas portas $api/$ui"; exit 1
