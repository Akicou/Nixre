#!/bin/sh
# Bind-mounted ./data/repos hides the image's chown and is often root-owned
# on the host. Core and ssh share the volume as uid 1000. Fix ownership
# before dropping privileges, otherwise mkdir of a new space (e.g.
# /data/repos/<space>) fails with EACCES.
set -eu

ROOT="${REPOS_ROOT:-/data/repos}"
mkdir -p "$ROOT"

if ! su-exec 1000:1000 test -w "$ROOT" 2>/dev/null; then
  chown -R 1000:1000 "$ROOT" || true
  chmod u+rwx,g+rwxs "$ROOT" || true
fi

if ! su-exec 1000:1000 test -w "$ROOT"; then
  echo "nixre-core: $ROOT is not writable by uid 1000. On the host: chown -R 1000:1000 data/repos" >&2
  exit 1
fi

# Docker socket access for agent sandboxes (run_command).
RUN_AS="1000:1000"
if [ -S /var/run/docker.sock ]; then
  DG="${DOCKER_GID:-$(stat -c '%g' /var/run/docker.sock 2>/dev/null || echo '')}"
  case "$DG" in
    ''|*[!0-9]*)
      echo "nixre-core: Docker socket group must be a numeric GID" >&2
      exit 1
      ;;
  esac
  # Preserve supplemental group 1000 (for /data/update-control) alongside the
  # Docker socket GID ($DG). su-exec 1000:$DG drops supplemental groups, so
  # prefer setpriv when available; otherwise fall back to su-exec.
  if [ "$DG" != "1000" ] && command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid=1000 --regid=1000 --groups="1000,$DG" "$@"
  fi
  RUN_AS="1000:$DG"
fi

exec su-exec "$RUN_AS" "$@"
