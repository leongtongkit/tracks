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
prove_teardown
