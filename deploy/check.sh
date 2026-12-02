#!/usr/bin/env bash
# Go-live and day-to-day checks on the Pi: sudo /opt/sutom/check.sh
# Open the site once from a phone on mobile data before running it, so the client IP check has a request to look at.
set -uo pipefail
cd /opt/sutom || exit 1

ok() { echo "  OK    $*"; }
ko() { echo "  FAIL  $*"; failures=$((failures + 1)); }
failures=0

echo "Containers"
for service in sutom tailscale; do
  id=$(docker compose ps -q "$service")
  if [ -z "$id" ]; then ko "$service is not running"; continue; fi
  health=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}running{{end}}' "$id")
  case "$health" in
    healthy | running) ok "$service: $health" ;;
    *) ko "$service: $health" ;;
  esac
done

echo "Public address (Tailscale Funnel)"
funnel=$(docker compose exec -T tailscale tailscale funnel status 2>&1)
if echo "$funnel" | grep -q "Funnel on"; then
  ok "$(echo "$funnel" | grep -o 'https://[^ ]*' | head -1)"
else
  ko "Funnel is not on:"; echo "$funnel" | sed 's/^/        /'
fi

echo "Client IP behind Funnel"
ip_log=$(docker compose logs sutom 2>&1 | grep "Client IP check" | tail -1)
case "$ip_log" in
  *"Client IP check: OK"*) ok "${ip_log#*Client IP check: }" ;;
  *missing*) ko "${ip_log#*Client IP check: } -> change SUTOM_CLIENT_IP_HEADER in docker-compose.yml" ;;
  *) echo "  ??    no API request yet: open the site from a phone on mobile data, then run this again" ;;
esac

echo "Words"
today=$(TZ=Europe/Brussels date +%F)
count=$(docker compose exec -T sutom node -e "
  const D = require('better-sqlite3'); const d = new D('/data/sutom.db', { readonly: true });
  const r = d.prepare('SELECT COUNT(*) n, MAX(date) last, SUM(date = ?) today FROM mots_du_jour').get('$today');
  console.log(r.n, r.last, r.today);" 2>&1)
read -r total last has_today <<< "$count"
if [ "${has_today:-0}" = 1 ]; then ok "today's word stored ($total words, last $last)"; else ko "no word for $today ($count)"; fi

echo "Timers"
for timer in sutom-update.timer sutom-backup.timer; do
  if systemctl is-active --quiet "$timer"; then ok "$timer active"; else ko "$timer not active"; fi
done

echo "Backups"
latest=$(find /opt/sutom/backups -name 'sutom-*.db.gz' -printf '%T@ %f\n' 2>/dev/null | sort -n | tail -1 | cut -d' ' -f2)
if [ -n "$latest" ]; then ok "latest local backup: $latest"; else echo "  --    no local backup yet (first one tonight at 03:00)"; fi
if [ -f /opt/sutom/rclone/rclone.conf ]; then ok "OneDrive configured"; else ko "OneDrive not configured (docs/HOSTING.md > Going live)"; fi

echo
if [ "$failures" -eq 0 ]; then echo "All checks passed."; else echo "$failures check(s) failed."; fi
exit "$failures"
