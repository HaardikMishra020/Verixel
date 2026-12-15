#!/usr/bin/env bash
# Nightly backup of the preview server: a database dump and a copy of the bucket's files.
# Cron on the server:   30 2 * * *  /opt/verixel/deploy/backup.sh >> /var/log/verixel-backup.log 2>&1
# Keeps BACKUP_KEEP_DAYS (14) days in BACKUP_DIR (/var/backups/verixel). Copy that folder off the
# server too (another machine or a bucket): a backup on the same disk does not survive the disk.
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_DIR="${BACKUP_DIR:-/var/backups/verixel}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
COMPOSE=(docker compose -f docker-compose.yml -f deploy/compose.preview.yml --profile preview)
STAMP="$(date -u +%Y%m%d-%H%M%S)"
set -a; . ./.env; set +a
mkdir -p "$BACKUP_DIR"

# Database: a consistent dump (pg_dump runs in one transaction), custom format for pg_restore.
"${COMPOSE[@]}" exec -T postgres pg_dump -U "${POSTGRES_USER:-verixel}" -d "${POSTGRES_DB:-verixel}" -Fc > "$BACKUP_DIR/db-$STAMP.dump.part"
mv "$BACKUP_DIR/db-$STAMP.dump.part" "$BACKUP_DIR/db-$STAMP.dump"

# Bucket: the store's data folder, read from inside its container (originals are never changed,
# only added and deleted, so a copy taken while it runs is usable).
"${COMPOSE[@]}" exec -T s3 tar czf - -C /data . > "$BACKUP_DIR/bucket-$STAMP.tar.gz.part"
mv "$BACKUP_DIR/bucket-$STAMP.tar.gz.part" "$BACKUP_DIR/bucket-$STAMP.tar.gz"

find "$BACKUP_DIR" -name 'db-*.dump' -mtime +"$KEEP" -delete
find "$BACKUP_DIR" -name 'bucket-*.tar.gz' -mtime +"$KEEP" -delete
echo "$(date -u +%FT%TZ) backup $STAMP: db $(du -h "$BACKUP_DIR/db-$STAMP.dump" | cut -f1), bucket $(du -h "$BACKUP_DIR/bucket-$STAMP.tar.gz" | cut -f1)"
