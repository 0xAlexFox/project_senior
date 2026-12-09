#!/usr/bin/env bash
# Synthetic rejection cases in the same rootless OCI profile as normal work.
set -euo pipefail

project=${TASK03_PROJECT:-"$HOME/task03/project"}
image='localhost/converter-runner:task03'
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
python3 "$project/scripts/conversion-runner/make-negative-fixtures.py" \
  "$project/tests/fixtures/task-00" "$tmp/fixtures"

reject_attempt() (
  local direction=$1 source=$2 expected=$3
  local attempt="$tmp/$direction-${source%.*}"
  mkdir -p "$attempt/input" "$attempt/output"
  cp "$tmp/fixtures/$source" "$attempt/input/source.${source##*.}"
  set +e
  podman run --rm --pull=never \
    --network=none --read-only --tmpfs /tmp:rw,size=1g,mode=1777 \
    --userns=keep-id --user "$(id -u):$(id -g)" \
    --cap-drop=all --security-opt=no-new-privileges \
    --memory=1g --pids-limit=128 --cpus=1 \
    -v "$attempt/input:/input:ro" -v "$attempt/output:/output:rw" \
    "$image" "$direction" >/dev/null 2>&1
  code=$?
  set -e
  test "$code" -eq "$expected"
  test -z "$(ls -A "$attempt/output")"
  echo "$source rejected PASS ($code)"
)

reject_attempt jpeg-to-png broken.jpg 20
reject_attempt png-to-jpeg animated.png 20
reject_attempt docx-to-pdf external.docx 23
reject_attempt docx-to-pdf dtd.docx 23
