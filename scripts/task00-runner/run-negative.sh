#!/usr/bin/env bash
# TASK-00: corrupt synthetic inputs must fail without a published result.
set -euo pipefail

image='localhost/task00-runner:probe'
run_bad() (
  local direction=$1 extension=$2
  attempt=$(mktemp -d)
  trap 'rm -rf -- "$attempt"' EXIT
  mkdir "$attempt/input" "$attempt/output"
  printf 'not a valid file\n' > "$attempt/input/source.$extension"
  set +e
  podman run --rm --pull=never --network=none --read-only \
    --tmpfs /tmp:rw,size=64m,mode=1777 \
    --userns=keep-id --user "$(id -u):$(id -g)" \
    --cap-drop=all --security-opt=no-new-privileges \
    --memory=512m --pids-limit=64 --cpus=1 \
    -v "$attempt/input:/input:ro" -v "$attempt/output:/output:rw" \
    "$image" "$direction" > "$attempt/log" 2>&1
  status=$?
  set -e
  if test "$status" -eq 0 || test -n "$(ls -A "$attempt/output")"; then
    echo "$direction FAIL: corrupt input accepted or output published" >&2
    exit 1
  fi
  echo "$direction PASS: corrupt input rejected without output"
)

for specification in 'jpeg-to-png jpg' 'png-to-jpeg png' 'docx-to-pdf docx'; do
  read -r direction extension <<< "$specification"
  run_bad "$direction" "$extension"
done
