#!/bin/bash
# Creación idempotente de la base de datos umami para analytics
# Autor: InfraDash

set -euo pipefail

CONTAINER_NAME="infradash-postgres-analytics-1"
DB_USER="monitor"
DB_NAME="umami"

echo "=== InfraDash: Crear Base de Datos Umami ==="

# Verificar si la base de datos ya existe
# psql -tAc devuelve solo el valor, y si no existe no devuelve nada (salida vacía)
echo "Verificando si la base de datos '${DB_NAME}' ya existe en ${CONTAINER_NAME}..."

# Usamos docker exec sin -t para evitar problemas de terminal en scripts desatendidos o pipelines
DB_EXISTS=$(docker exec "${CONTAINER_NAME}" psql -U "${DB_USER}" -d infradash -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'")

if [ "${DB_EXISTS}" = "1" ]; then
    echo "[OK] La base de datos '${DB_NAME}' ya existe. No se requiere ninguna acción."
else
    echo "La base de datos '${DB_NAME}' no existe. Creando..."
    docker exec "${CONTAINER_NAME}" psql -U "${DB_USER}" -d infradash -c "CREATE DATABASE ${DB_NAME};"
    echo "[OK] Base de datos '${DB_NAME}' creada con éxito."
fi
