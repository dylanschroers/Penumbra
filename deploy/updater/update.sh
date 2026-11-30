#!/bin/sh
# Deploys each new GitHub release's server image to one compose stack: backs
# up the data volume, swaps the image, and rolls back if /health doesn't answer.
# No `set -e`: busybox sh applies it inside functions called from `if`, which
# would end the script before a rollback. Failures are handled where they occur.
set -u

: "${REPO:=dylanschroers/Penumbra}"
: "${IMAGE:=ghcr.io/dylanschroers/penumbra-server}"
: "${STACK_DIR:?the directory holding compose.rust.yaml and .env}"
: "${PROJECT:?the compose project name}"
: "${DATA_VOLUME:?the server data volume}"
: "${BACKUP_DIR:?}"
: "${HEALTH_URL:=http://server:3000/health}"
: "${INTERVAL:=300}"
: "${KEEP_BACKUPS:=10}"

RELEASE="$STACK_DIR/release.env"
FAILED="$STACK_DIR/release.failed"

log() { echo "$(date -u +%FT%TZ) $*"; }

compose() {
  touch "$RELEASE"
  docker compose -p "$PROJECT" --project-directory "$STACK_DIR" \
    -f "$STACK_DIR/compose.rust.yaml" \
    --env-file "$STACK_DIR/.env" --env-file "$RELEASE" "$@"
}

deployed() { sed -n 's/^PENUMBRA_SERVER_IMAGE=//p' "$RELEASE" 2>/dev/null || true; }

healthy() {
  want="$1"
  i=0
  while [ "$i" -lt 30 ]; do
    id=$(compose ps -q server 2>/dev/null || true)
    if [ -n "$id" ] &&
      [ "$(docker inspect -f '{{.Config.Image}}' "$id")" = "$want" ] &&
      curl -fsS -m 2 "$HEALTH_URL" >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 2
  done
  return 1
}

backup() {
  name="auto-$(date -u +%Y%m%d-%H%M%S)-$1.tar"
  docker run --rm -v "$DATA_VOLUME:/data:ro" -v "$BACKUP_DIR:/out" alpine \
    tar cf "/out/$name" -C /data . || return 1
  ls -1t "$BACKUP_DIR"/auto-*.tar 2>/dev/null | tail -n +"$((KEEP_BACKUPS + 1))" |
    while read -r old; do rm -f "$old"; done
  log "backed up to $name"
}

switch_to() {
  printf 'PENUMBRA_SERVER_IMAGE=%s\n' "$1" > "$RELEASE"
  compose up -d --no-deps --no-build server
}

check_once() {
  tag=$(curl -fsS -m 10 "https://api.github.com/repos/$REPO/releases/latest" | jq -er .tag_name) || {
    log "could not read the latest release"
    return 0
  }
  want="$IMAGE:$tag"
  [ "$want" = "$(deployed)" ] && return 0
  [ "$tag" = "$(cat "$FAILED" 2>/dev/null || true)" ] && return 0
  docker image inspect "$want" >/dev/null 2>&1 || docker pull -q "$want" >/dev/null 2>&1 || {
    log "$want is not pullable yet"
    return 0
  }
  previous=$(deployed)
  if [ -z "$previous" ]; then
    # The stack still runs a local build: keep it under the default name so
    # a failed first release has something to return to.
    previous=penumbra-server:local
    running=$(compose ps -q server)
    if [ -n "$running" ]; then
      docker tag "$(docker inspect -f '{{.Image}}' "$running")" "$previous"
    fi
  fi
  log "deploying $tag (was $previous)"
  backup "$tag" || {
    log "backup failed, not deploying $tag"
    return 0
  }
  if switch_to "$want" && healthy "$want"; then
    rm -f "$FAILED"
    log "$tag is live"
    return 0
  fi
  log "$tag failed its health check, rolling back"
  echo "$tag" > "$FAILED"
  if switch_to "$previous" && healthy "$previous"; then
    log "rolled back to $previous"
  else
    log "rollback to $previous is not healthy either"
  fi
}

if [ "${1:-}" = "--once" ]; then
  check_once
  exit 0
fi
while true; do
  check_once || log "check failed"
  sleep "$INTERVAL"
done
