#!/bin/bash
# Backup diario de PostgreSQL analytics
# Agregar a crontab del host: 0 2 * * * /opt/infradash/scripts/backup-postgres.sh

set -euo pipefail

BACKUP_DIR="/opt/infradash/backups"
DATE=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE="${BACKUP_DIR}/infradash_${DATE}.sql.gz"
RETENTION_DAYS=7

mkdir -p "${BACKUP_DIR}"

docker exec infradash-postgres-analytics-1 \
    pg_dump -U monitor infradash | gzip > "${BACKUP_FILE}"

echo "[OK] Backup creado: ${BACKUP_FILE} ($(du -sh "${BACKUP_FILE}" | cut -f1))"

# Eliminar backups con más de RETENTION_DAYS días
find "${BACKUP_DIR}" -name "infradash_*.sql.gz" -mtime "+${RETENTION_DAYS}" -delete
echo "[OK] Backups antiguos eliminados (retención: ${RETENTION_DAYS} días)"
