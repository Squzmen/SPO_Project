#!/usr/bin/env bash
# Consistent online backup of the SQLite database from the running container.
# VACUUM INTO writes a complete copy without stopping the app; copies older than KEEP_DAYS are removed.
set -euo pipefail
cd "$(dirname "$0")/.."
KEEP_DAYS=${KEEP_DAYS:-14}
TARGET_DIR=${TARGET_DIR:-./backups}
mkdir -p "$TARGET_DIR"
name="app-$(date -u +%Y%m%d-%H%M%S)-$$.db"
docker compose exec -T app mkdir -p /app/data/backups
temp=$(mktemp "$TARGET_DIR/.backup-XXXXXX")
trap 'rm -f "$temp"; docker compose exec -T app rm -f "/app/data/backups/$name"' EXIT
docker compose exec -T app node tools/database-backup.js backup /app/data/app.db "/app/data/backups/$name"
docker compose cp "app:/app/data/backups/$name" "$temp"
chmod 600 "$temp"
mv "$temp" "$TARGET_DIR/$name"
find "$TARGET_DIR" -name 'app-*.db' -mtime +"$KEEP_DAYS" -delete
echo "$(date -u +%FT%TZ) backup $TARGET_DIR/$name ($(du -h "$TARGET_DIR/$name" | cut -f1))"
