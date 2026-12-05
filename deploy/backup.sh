#!/usr/bin/env bash
# Nightly backup: Postgres (custom format) + uploaded media, kept locally for BACKUP_KEEP_DAYS and copied
# offsite with rclone when BACKUP_REMOTE is set. Cron (as root, from this folder):
#   15 3 * * * cd /opt/restrodine/deploy && ./backup.sh >> /var/log/restrodine-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")"
set -a; . ./.env; set +a
DIR=${BACKUP_DIR:-/var/backups/restrodine}
KEEP=${BACKUP_KEEP_DAYS:-14}
STAMP=$(date -u +%Y%m%d-%H%M%S)
mkdir -p "$DIR" && chmod 700 "$DIR"

echo "[$(date -u +%FT%TZ)] backup $STAMP"
docker compose exec -T postgres pg_dump -U restrodine -d restrodine -Fc -Z 6 > "$DIR/db-$STAMP.dump.part"
# A dump that pg_restore can't list is not a backup.
docker compose exec -T postgres pg_restore -l < "$DIR/db-$STAMP.dump.part" > /dev/null
mv "$DIR/db-$STAMP.dump.part" "$DIR/db-$STAMP.dump"
docker run --rm -v restrodine_media:/data/media:ro -v "$DIR":/backup alpine tar -C /data -czf "/backup/media-$STAMP.tgz" media
sha256sum "$DIR/db-$STAMP.dump" "$DIR/media-$STAMP.tgz" > "$DIR/SHA256SUMS-$STAMP"
ls -lh "$DIR"/*-"$STAMP"*

if [ -n "${BACKUP_REMOTE:-}" ]; then
  rclone copy "$DIR" "$BACKUP_REMOTE" --include "*-$STAMP*" --transfers 2
  rclone delete "$BACKUP_REMOTE" --min-age "${KEEP}d"
  echo "copied offsite to $BACKUP_REMOTE"
else
  echo "WARNING: BACKUP_REMOTE is not set; this backup only exists on this server"
fi
find "$DIR" -type f -mtime +"$KEEP" -delete
echo "done"
