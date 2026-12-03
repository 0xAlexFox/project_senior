#!/usr/bin/env bash
# TASK-00: run only against the dedicated local task00_probe PostgreSQL database.
set -euo pipefail

if ! pg_isready -q; then
  echo 'PostgreSQL is stopped; start it before the TASK-00 transaction probe.' >&2
  exit 1
fi
work_dir=${TASK00_WORK_DIR:-"$HOME/task00"}
podman run --rm --pull=never --network=none --memory=512m --pids-limit=64 \
  -v "$work_dir:/work" -v /var/run/postgresql:/var/run/postgresql:ro \
  -w /work docker.io/library/node:24-bookworm-slim node scripts/task00-transaction-probe.mjs
