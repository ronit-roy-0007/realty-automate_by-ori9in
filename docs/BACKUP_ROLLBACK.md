# Backup and rollback

## Local Docker

PostgreSQL data lives in the Compose volume `aether_pg`. Stopping containers does not delete it.

```powershell
.\stop.ps1
```

Wipe local demo data only:

```powershell
.\reset-dev.ps1
```

That script asks you to type `RESET`. Do not run it on a VPS.

## VPS

Nightly dump:

```bash
sudo bash /opt/aether-realty/deploy/backup.sh
```

Files land in `deploy/backups/` as `real_estate_ai-YYYYMMDDTHHMMSSZ.sql.gz`. `latest.sql.gz` is a symlink. The script keeps 14 archives.

Restore:

```bash
docker compose -f docker-compose.prod.yml stop api
sudo bash /opt/aether-realty/deploy/restore.sh /opt/aether-realty/deploy/backups/latest.sql.gz
docker compose -f docker-compose.prod.yml start api
```

## Application rollback

1. Keep the previous release directory or git tag.
2. Stop API.
3. Restore the matching database dump.
4. Check out the previous files.
5. `docker compose -f docker-compose.prod.yml up -d --build`

Never restore a dump from a newer schema onto an older application without reading the migration files.
