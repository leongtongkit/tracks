#!/usr/bin/env bash
set -euo pipefail
# Refuse before any network operation unless unshare placed this process at PID 1.
if [ "$$" -ne 1 ]; then printf '%s\n' 'Refusing: not PID 1 in the disposable namespace.' >&2; exit 125; fi
if [ "$(id -u)" -ne 0 ]; then printf '%s\n' 'Refusing: namespace setup requires root.' >&2; exit 125; fi
if ! [[ "${RUN_UID:-}" =~ ^[1-9][0-9]*$ && "${RUN_GID:-}" =~ ^[1-9][0-9]*$ ]]; then
  printf '%s\n' 'Refusing: invalid unprivileged identity.' >&2; exit 125
fi
if ! [[ "${RUN_MODE:-}" =~ ^proof$ && "${PROBE_MARKER:-}" =~ ^anchor_cleanup_[0-9]+$ && "${HOST_NET_NS:-}" =~ ^net:\[[0-9]+\]$ && "${HOST_PID_NS:-}" =~ ^pid:\[[0-9]+\]$ ]]; then
  printf '%s\n' 'Refusing: missing namespace probe context.' >&2; exit 125
fi
current_net=$(readlink /proc/self/ns/net) || exit 125
current_pid=$(readlink /proc/self/ns/pid) || exit 125
if ! [[ "$current_net" =~ ^net:\[[0-9]+\]$ && "$current_pid" =~ ^pid:\[[0-9]+\]$ ]] || [ "$current_net" = "$HOST_NET_NS" ] || [ "$current_pid" = "$HOST_PID_NS" ]; then
  printf '%s\n' 'Refusing: namespaces are not distinct.' >&2; exit 125
fi
ip link set lo up
# PID 1 becomes the unprivileged test process. Namespace teardown kills remaining children.
exec setpriv --reuid "$RUN_UID" --regid "$RUN_GID" --clear-groups --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs \
  bash "$BUNDLE_DIR/run-isolated.sh" "$RUN_MODE" "$PROBE_MARKER"
