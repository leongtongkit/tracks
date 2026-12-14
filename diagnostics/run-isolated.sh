#!/usr/bin/env bash
set -euo pipefail
# Do not run outside the disposable PID namespace or as root.
if [ "$$" -ne 1 ] || [ "$(id -u)" -eq 0 ]; then
  printf '%s\n' 'Refusing: tests require unprivileged PID 1 in the disposable namespace.' >&2
  exit 125
fi
printf '%s\n' 'test_identity=unprivileged pid_namespace_init=yes'
python3 "$BUNDLE_DIR/preflight.py"
prove_teardown() {
  if ! [[ "${PROBE_MARKER:-}" =~ ^anchor_cleanup_[0-9]+$ ]]; then exit 125; fi
  bash -c 'exec -a "$1" /bin/sleep 180' _ "$PROBE_MARKER" &
  printf '%s\n' ready > "$RESULT_DIR/${RUN_MODE}.ready"
  for _ in {1..100}; do
    if [ -f "$RESULT_DIR/${RUN_MODE}.ack" ]; then return; fi
    sleep 0.2
  done
  exit 125
}
test "$RUN_MODE" = proof
(
  cd "$BUNDLE_DIR/tools"
  test "$(./node --version)" = v22.23.5
  test "$(./node -p 'process.platform + "-" + process.arch')" = linux-x64
  test "$(./node node_modules/playwright/cli.js --version)" = 'Version 1.65.1'
  test "$(./node -p 'require("./node_modules/@playwright/test/package.json").version')" = 1.65.1
  shell=browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell
  test -x "$shell"
  version=$("$shell" --version)
  test "${version##* }" = 159.0.8154.6
)
prove_teardown
