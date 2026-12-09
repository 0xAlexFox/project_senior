#!/usr/bin/env bash
# Synthetic end-to-end runner check on a Linux host with rootless Podman.
set -euo pipefail

project=${TASK03_PROJECT:-"$HOME/task03/project"}
results=${TASK03_RESULTS:-"$HOME/task03/results"}
fixtures="$project/tests/fixtures/task-00"
image='localhost/converter-runner:task03'
mkdir -p "$results"

run_attempt() (
  local direction=$1 source=$2 output=$3
  local attempt
  attempt=$(mktemp -d)
  trap 'rm -rf -- "$attempt"' EXIT
  mkdir "$attempt/input" "$attempt/output"
  cp "$fixtures/$source" "$attempt/input/source.${source##*.}"
  local started=$SECONDS
  podman run --rm --pull=never \
    --network=none --read-only --tmpfs /tmp:rw,size=1g,mode=1777 \
    --userns=keep-id --user "$(id -u):$(id -g)" \
    --cap-drop=all --security-opt=no-new-privileges \
    --memory=1g --pids-limit=128 --cpus=1 \
    -v "$attempt/input:/input:ro" -v "$attempt/output:/output:rw" \
    "$image" "$direction"
  echo "$direction runtime $((SECONDS-started))s"
  test -s "$attempt/output/$output"
  cp "$attempt/output/$output" "$results/$direction.${output##*.}"
  file "$results/$direction.${output##*.}"
)

run_attempt jpeg-to-png gradient.jpg result.png
run_attempt png-to-jpeg gradient.png result.jpg
run_attempt docx-to-pdf cyrillic-table.docx source.pdf
pdf="$results/docx-to-pdf.pdf"
test "$(pdfinfo "$pdf" | awk '/^Pages:/ {print $2}')" = 1
pdftotext -layout "$pdf" - | grep -Fq 'Проверка кириллицы: Ёж и таблица'
pdftotext -layout "$pdf" - | grep -Fq 'Значение'
pdftotext -layout "$pdf" - | grep -Fq '123'
echo 'production runner fixtures PASS'
