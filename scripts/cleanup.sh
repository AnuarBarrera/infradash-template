#!/bin/bash
# Limpieza semanal de Docker y datos viejos en PostgreSQL
# Agregar a crontab del host: 0 3 * * 0 /opt/infradash/scripts/cleanup.sh

set -euo pipefail

echo "[$(date)] Iniciando limpieza..."

# Limpiar imágenes y contenedores Docker no usados
docker system prune -f --filter "until=168h"
echo "[OK] Docker cleanup completado"

# Ejecutar limpieza de datos viejos en PostgreSQL
docker exec infradash-postgres-analytics-1 \
    psql -U monitor infradash -c "SELECT cleanup_old_data();"
echo "[OK] Datos viejos eliminados de PostgreSQL"

echo "[$(date)] Limpieza completada"
