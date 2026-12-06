#!/usr/bin/env bash
# Database backup, then upload to OneDrive (nightly backup only).
#   backup.sh           nightly backup (sutom-backup timer, 03:00): local + OneDrive
#   backup.sh <reason>  local backup only (e.g. "update" before an update)
# Retention: 14 days locally; on OneDrive 30 daily + 12 monthly (the last one of each month).
set -euo pipefail
cd /opt/sutom

DIR=/opt/sutom/backups
RCLONE=(docker run --rm -v /opt/sutom/rclone:/config/rclone -v "$DIR:/backups:ro" rclone/rclone:1.69.1)
REMOTE=onedrive:SutomBackups

reason=${1:-nightly}
name="sutom-$(date +%Y-%m-%d_%H%M)-$reason.db"

# Consistent copy made by the container itself (SQLite online backup API), while the site runs
docker compose run --rm --no-deps -T -v "$DIR:/backups" sutom \
  node dist/serveur/backup.js /data/sutom.db "/backups/$name"
gzip -9 "$DIR/$name"
find "$DIR" -name 'sutom-*.db.gz' -mtime +14 -delete

if [ "$reason" = nightly ]; then
  "${RCLONE[@]}" copyto "/backups/$name.gz" "$REMOTE/daily/$name.gz"
  "${RCLONE[@]}" copyto "/backups/$name.gz" "$REMOTE/monthly/sutom-$(date +%Y-%m).db.gz"
  "${RCLONE[@]}" delete --min-age 31d "$REMOTE/daily"
  "${RCLONE[@]}" delete --min-age 366d "$REMOTE/monthly"
fi

echo "Backup OK: $DIR/$name.gz"
