#!/usr/bin/env bash
#
# Back up the production MongoDB database to a timestamped, gzipped archive.
#
# Usage:
#   ./scripts/backup-mongo.sh
#
# Environment:
#   COMPOSE_FILE      compose file to use        (default: ./compose.yml)
#   BACKUP_DIR        where archives are written (default: ./data/backups/mongo)
#   RETENTION_DAYS    days of archives to keep   (default: 14)
#   MONGO_SERVICE     compose service name       (default: database)
#   MONGO_DB          database to dump; empty dumps every database (default: empty)
#
# Run from the deployment directory (the one holding compose.yml). A cron entry
# such as `17 3 * * * cd /srv/syrnike13 && ./scripts/backup-mongo.sh >> /var/log/syrnike-mongo-backup.log 2>&1`
# is enough for a daily backup.
#
# Restore:
#   gunzip -c data/backups/mongo/syrnike-mongo-YYYYmmdd-HHMMSS.gz \
#     | docker compose -f compose.yml exec -T database \
#         mongorestore --archive --drop
#
# Restoring drops the collections in the archive before writing them back, so
# stop the API and events services first:
#   docker compose -f compose.yml stop api events autumn crond pushd
#
# Verify an archive without restoring:
#   gunzip -c data/backups/mongo/syrnike-mongo-YYYYmmdd-HHMMSS.gz \
#     | docker compose -f compose.yml exec -T database mongorestore --archive --dryRun

set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-./compose.yml}"
BACKUP_DIR="${BACKUP_DIR:-./data/backups/mongo}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
MONGO_SERVICE="${MONGO_SERVICE:-database}"
MONGO_DB="${MONGO_DB:-}"

log() { printf "%s %s\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

if ! command -v docker >/dev/null 2>&1; then
  log "ERROR: docker is not on PATH."
  exit 1
fi

if [ ! -f "$COMPOSE_FILE" ]; then
  log "ERROR: compose file $COMPOSE_FILE not found; run this from the deployment directory."
  exit 1
fi

if ! docker compose -f "$COMPOSE_FILE" ps --status running --services 2>/dev/null | grep -qx "$MONGO_SERVICE"; then
  log "ERROR: service $MONGO_SERVICE is not running."
  exit 1
fi

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
ARCHIVE="$BACKUP_DIR/syrnike-mongo-$TIMESTAMP.gz"
PARTIAL="$ARCHIVE.partial"

# Write to a partial file so an interrupted dump never looks like a backup.
trap 'rm -f "$PARTIAL"' EXIT

DUMP_ARGS=(--archive --gzip)
if [ -n "$MONGO_DB" ]; then
  DUMP_ARGS+=(--db="$MONGO_DB")
fi

log "Dumping $MONGO_SERVICE into $ARCHIVE"

# `exec -T` is required: without it docker compose refuses to run without a TTY.
if ! docker compose -f "$COMPOSE_FILE" exec -T "$MONGO_SERVICE" mongodump "${DUMP_ARGS[@]}" >"$PARTIAL"; then
  log "ERROR: mongodump failed; no archive was kept."
  exit 1
fi

# An empty or truncated archive is worse than no archive: fail loudly instead
# of letting retention keep deleting good backups while a broken one rotates in.
if [ ! -s "$PARTIAL" ]; then
  log "ERROR: mongodump produced an empty archive."
  exit 1
fi

if ! gzip -t "$PARTIAL"; then
  log "ERROR: archive is not a valid gzip stream."
  exit 1
fi

mv "$PARTIAL" "$ARCHIVE"
trap - EXIT

SIZE="$(du -h "$ARCHIVE" | cut -f1)"
log "Wrote $ARCHIVE ($SIZE)"

if [ "$RETENTION_DAYS" -gt 0 ]; then
  log "Removing archives older than $RETENTION_DAYS days"
  find "$BACKUP_DIR" -maxdepth 1 -type f -name "syrnike-mongo-*.gz" -mtime +"$RETENTION_DAYS" -print -delete
fi

log "Backup complete."
