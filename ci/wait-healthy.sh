#!/usr/bin/env bash
# Waits until a container's Docker healthcheck reports "healthy" (the first check runs after 30 s).
#   ci/wait-healthy.sh <container>
set -euo pipefail
container=$1

for _ in $(seq 1 60); do
  status=$(docker inspect -f '{{.State.Health.Status}}' "$container")
  if [ "$status" = healthy ]; then
    echo "$container is healthy"
    exit 0
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$container")" != true ]; then
    echo "$container stopped" >&2
    docker logs "$container" >&2
    exit 1
  fi
  sleep 2
done

echo "$container is not healthy after 2 minutes (status: $status)" >&2
docker logs "$container" >&2
exit 1
