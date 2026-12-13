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
  # Keep primary GID as $DG (matching Docker socket GID and upgrade probes)
  # while retaining supplemental group 1000 (for /data/update-control): passing
  # username `node:$DG` makes su-exec call initgroups("node", $DG).
  if [ "$DG" != "1000" ] && id -u node >/dev/null 2>&1; then
    addgroup node node 2>/dev/null || true
    exec su-exec "node:$DG" "$@"
  fi
  RUN_AS="1000:$DG"
fi

exec su-exec "$RUN_AS" "$@"
