#!/usr/bin/env bash
# Automatic update (sutom-update timer, every 15 minutes).
# Pulls new images; if the site's image changed, backs up the database before restarting the site.
# GitHub Actions only publishes an image when the tests pass.
set -euo pipefail
cd /opt/sutom

docker compose pull --quiet

container=$(docker compose ps -q sutom)
image=$(docker compose config --images sutom)
new=$(docker image inspect -f '{{.Id}}' "$image")
current=$([ -n "$container" ] && docker inspect -f '{{.Image}}' "$container" || echo none)

if [ "$new" != "$current" ]; then
  # Database migrations run at startup: keep the state from before
  if [ -n "$container" ]; then ./backup.sh update; fi
  echo "New site version: $image ($new)"
fi

# Only recreates the containers whose image or configuration changed (site or Tailscale)
docker compose up -d --remove-orphans
docker image prune -f > /dev/null
