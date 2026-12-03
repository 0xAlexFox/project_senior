#!/usr/bin/env bash
# TASK-00: three artificial conversions in separate constrained OCI attempts.
set -euo pipefail

work_dir=${TASK00_WORK_DIR:-"$HOME/task00"}
fixtures="$work_dir/tests/fixtures/task-00"
results="$work_dir/prototype-results"
image='localhost/task00-runner:probe'
mkdir -p "$results"

run_attempt() (
  local direction=$1 source=$2 output=$3
  local attempt
  attempt=$(mktemp -d)
  trap 'rm -rf -- "$attempt"' EXIT
  mkdir "$attempt/input" "$attempt/output"
  cp "$fixtures/$source" "$attempt/input/source.${source##*.}"
  podman run --rm --pull=never \
    --network=none --read-only --tmpfs /tmp:rw,size=64m,mode=1777 \
    --userns=keep-id --user "$(id -u):$(id -g)" \
    --cap-drop=all --security-opt=no-new-privileges \
    --memory=512m --pids-limit=64 --cpus=1 \
    -v "$attempt/input:/input:ro" -v "$attempt/output:/output:rw" \
    "$image" "$direction"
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
pdffonts "$pdf" | awk 'NR > 2 && $4 == "yes" && $5 == "yes" && $6 == "yes" {found=1} END {exit !found}'
echo 'three directions PASS: formats, one PDF page, Cyrillic/table text and embedded font'
