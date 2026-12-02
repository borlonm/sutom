#!/usr/bin/env bash
# Puts the database back to the state of a backup.
#   sudo /opt/sutom/restore.sh /opt/sutom/backups/sutom-2026-12-02_0300-nightly.db.gz
# The current state is backed up first (reason "before-restore").
set -euo pipefail

if [ $# -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: $0 <sutom-….db.gz file>" >&2
  exit 2
fi
file=$(realpath "$1")
cd /opt/sutom

# No update or nightly backup while restoring
exec 9> /run/lock/sutom.lock
flock 9

if [ -n "$(docker compose ps -q sutom)" ]; then ./backup.sh before-restore; fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gunzip -c "$file" > "$tmp/sutom.db"
chown -R 1000:1000 "$tmp"

docker compose stop sutom
# The old database's WAL and -shm files must not be replayed onto the restored one
docker compose run --rm --no-deps -T -v "$tmp:/restore:ro" sutom \
  sh -c 'rm -f /data/sutom.db-wal /data/sutom.db-shm && cp /restore/sutom.db /data/sutom.db'
docker compose up -d sutom

echo "Database restored from $file"
