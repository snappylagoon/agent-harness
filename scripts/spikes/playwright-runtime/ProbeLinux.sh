#!/bin/sh
# Disposable prerequisite/negative-control probe. This does not launch a runner.
set -eu
start=$(date +%s)
progress() { printf '[%ss] %s\n' "$(($(date +%s)-start))" "$1"; }
owned=$(mktemp -d /tmp/agent-harness-playwright-probe-XXXXXXXX)
trap 'rm -f -- "$owned/canary"; rmdir -- "$owned"' EXIT HUP INT TERM
printf 'synthetic-only-host-canary\n' > "$owned/canary"
progress 'Linux distribution/kernel and containment prerequisites'
cat /etc/os-release
uname -sr
progress 'mounted cgroup controllers (read only inspection)'
findmnt -rn -t cgroup,cgroup2 -o TARGET,OPTIONS
if test -w /sys/fs/cgroup/cgroup.procs; then
  progress 'root cgroup control appears writable; resource delegation still requires proof'
else
  progress 'no writable root unified cgroup control; no resource containment proof'
fi
progress 'negative control: namespace creation alone must not count as filesystem isolation'
if timeout 15 unshare --user --map-root-user --mount --pid --fork --net env -i PATH=/usr/bin:/bin /bin/sh -c 'test "$(cat "$1")" = synthetic-only-host-canary' sh "$owned/canary"; then
  progress 'OUTSIDE_CANARY_READ=ALLOWED inside fresh user/mount/pid/network namespaces'
else
  progress 'namespace command denied or canary unavailable; isolation remains unproven'
fi
progress 'S0_UNAVAILABLE: no verified filesystem root, resource controller, browser sandbox or origin egress broker'
exit 2
