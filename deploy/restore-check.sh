#!/usr/bin/env bash
# Proves a backup restores: loads it into a throwaway Postgres and prints row counts. Touches nothing live.
#   ./restore-check.sh /var/backups/restrodine/db-20261205-031500.dump
set -euo pipefail
DUMP=${1:?usage: restore-check.sh <db-*.dump>}
NAME=restrodine-restore-check-$$
docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=check -e POSTGRES_USER=restrodine -e POSTGRES_DB=restrodine postgres:17-alpine > /dev/null
trap 'docker stop "$NAME" > /dev/null' EXIT
until docker exec "$NAME" pg_isready -U restrodine -d restrodine > /dev/null 2>&1; do sleep 1; done
sleep 2
docker exec -i "$NAME" pg_restore -U restrodine -d restrodine --no-owner --exit-on-error < "$DUMP"
docker exec "$NAME" psql -U restrodine -d restrodine -c "
  SELECT 'restaurants' t, count(*) FROM restaurants UNION ALL
  SELECT 'users', count(*) FROM users UNION ALL
  SELECT 'orders', count(*) FROM orders UNION ALL
  SELECT 'migrations', count(*) FROM schema_migrations;"
echo "restore OK: $DUMP"
