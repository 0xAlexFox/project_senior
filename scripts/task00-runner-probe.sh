#!/usr/bin/env bash
# TASK-00: rootless OCI isolation probe with synthetic data only.
set -euo pipefail

image='localhost/task00-runner:probe'
tmp=$(mktemp -d)
isolation_name="task00-isolation-$$"
timeout_name="task00-timeout-$$"
cleanup() {
  podman rm -f "$isolation_name" "$timeout_name" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT

mkdir -p "$tmp/attempt/input" "$tmp/attempt/output" "$tmp/sibling" "$tmp/secrets"
printf 'synthetic input\n' > "$tmp/attempt/input/marker"
printf 'private sibling\n' > "$tmp/sibling/marker"
printf 'synthetic secret\n' > "$tmp/secrets/marker"

TASK00_SECRET=synthetic podman run --rm --pull=never --name "$isolation_name" \
  --network=none --read-only --cap-drop=all --security-opt=no-new-privileges \
  --tmpfs /tmp:rw,size=64m,mode=1777 --userns=keep-id --user "$(id -u):$(id -g)" \
  --memory=256m --pids-limit=64 --cpus=1 \
  -v "$tmp/attempt/input:/input:ro" -v "$tmp/attempt/output:/output:rw" \
  --entrypoint node "$image" -e '
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const os = require("node:os");
    assert.equal(fs.readFileSync("/input/marker", "utf8"), "synthetic input\n");
    fs.writeFileSync("/output/marker", "written by isolated process\n");
    assert.equal(fs.existsSync("/sibling/marker"), false);
    assert.equal(fs.existsSync("/secrets/marker"), false);
    assert.equal(fs.existsSync("/var/run/postgresql/.s.PGSQL.5432"), false);
    assert.equal(process.env.TASK00_SECRET, undefined);
    assert.equal(process.env.DATABASE_URL, undefined);
    assert.deepEqual(Object.keys(os.networkInterfaces()), ["lo"]);
    assert.throws(() => fs.writeFileSync("/root/task00-write", "x"));
    assert.ok(Number(fs.readFileSync("/sys/fs/cgroup/memory.max", "utf8")) <= 268435456);
    assert.ok(Number(fs.readFileSync("/sys/fs/cgroup/pids.max", "utf8")) <= 64);
    console.log("isolation PASS: input/output only, no network/DB/secret/sibling, read-only root, memory/pids limits");
  '
test "$(cat "$tmp/attempt/output/marker")" = 'written by isolated process'

podman run -d --pull=never --name "$timeout_name" \
  --network=none --read-only --pids-limit=64 --memory=256m \
  --tmpfs /tmp:rw,size=64m,mode=1777 --userns=keep-id --user "$(id -u):$(id -g)" \
  --env "TASK00_CHILD_TOKEN=$timeout_name" \
  --entrypoint node "$image" -e '
    const {spawn}=require("node:child_process");
    spawn(process.execPath,["-e","setInterval(()=>{},1000)",process.env.TASK00_CHILD_TOKEN]);
    setInterval(()=>{},1000);
  ' >/dev/null
set +e
timeout --signal=TERM 3s podman wait "$timeout_name" >/dev/null
exit_code=$?
set -e
if test "$exit_code" -ne 124; then
  echo "timeout FAIL: expected deadline exit 124, got $exit_code" >&2
  exit 1
fi
podman stop -t 1 "$timeout_name" >/dev/null
podman rm "$timeout_name" >/dev/null
if podman ps -a --format '{{.Names}}' | grep -Fxq "$timeout_name"; then
  echo 'timeout FAIL: container survived supervisor stop' >&2
  exit 1
fi
if pgrep -f "$timeout_name" >/dev/null; then
  echo 'timeout FAIL: child process survived supervisor stop' >&2
  exit 1
fi
echo 'timeout PASS: supervisor stopped the container and its child process after deadline'
