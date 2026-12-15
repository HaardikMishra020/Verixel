#!/usr/bin/env bash
# Restore a backup made by deploy/backup.sh. Try it once before testers arrive (build plan).
#
#   deploy/restore.sh --check <db-STAMP.dump>   restore into a scratch database, count rows, drop it
#   deploy/restore.sh <STAMP>                   replace the live database and bucket (asks first)
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_DIR="${BACKUP_DIR:-/var/backups/verixel}"
COMPOSE=(docker compose -f docker-compose.yml -f deploy/compose.preview.yml --profile preview)
[ -f ./.env ] && { set -a; . ./.env; set +a; }
U="${POSTGRES_USER:-verixel}"; DB="${POSTGRES_DB:-verixel}"
psql() { "${COMPOSE[@]}" exec -T postgres psql -U "$U" -v ON_ERROR_STOP=1 "$@"; }

if [ "${1:-}" = "--check" ]; then
  DUMP="${2:?usage: deploy/restore.sh --check <dump file>}"
  psql -d postgres -c "drop database if exists verixel_restore_check" -c "create database verixel_restore_check" >/dev/null
  "${COMPOSE[@]}" exec -T postgres pg_restore -U "$U" -d verixel_restore_check --no-owner < "$DUMP"
  psql -d verixel_restore_check -At -c "select 'documents ' || count(*) from documents" -c "select 'values ' || count(*) from extracted_values" \
       -c "select 'migrations ' || count(*) from schema_migrations"
  psql -d postgres -c "drop database verixel_restore_check" >/dev/null
  echo "restore check passed: $DUMP"
  exit 0
fi

STAMP="${1:?usage: deploy/restore.sh <STAMP> | --check <dump file>}"
DUMP="$BACKUP_DIR/db-$STAMP.dump"; BUCKET="$BACKUP_DIR/bucket-$STAMP.tar.gz"
[ -f "$DUMP" ] && [ -f "$BUCKET" ] || { echo "no backup $STAMP in $BACKUP_DIR"; exit 1; }
read -r -p "Replace the live database and bucket with backup $STAMP? Everything since then is lost. Type yes: " ok
[ "$ok" = "yes" ] || { echo "nothing changed"; exit 1; }
"${COMPOSE[@]}" stop api worker web
"${COMPOSE[@]}" exec -T postgres pg_restore -U "$U" -d "$DB" --clean --if-exists --no-owner < "$DUMP"
"${COMPOSE[@]}" stop s3
"${COMPOSE[@]}" run --rm -T --no-deps --entrypoint sh s3 -c "rm -rf /data/* && tar xzf - -C /data" < "$BUCKET"
"${COMPOSE[@]}" up -d
echo "restored $STAMP"
