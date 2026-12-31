#!/bin/bash
# Setup inicial de monitor
# Ejecutar como root o con sudo en la VM recién creada

set -euo pipefail

echo "=== InfraDash: Setup monitor ==="

# Docker Engine
curl -fsSL https://get.docker.com | sh
usermod -aG docker "$SUDO_USER"

# docker-compose-plugin ya viene incluido con Docker Engine moderno
docker compose version

# Estructura del proyecto
mkdir -p /opt/infradash
cp -r . /opt/infradash/
chmod 700 /opt/infradash
cd /opt/infradash

# Crear .env desde ejemplo si no existe
if [ ! -f .env ]; then
    cp .env.example .env
    chmod 600 .env
    echo "[!] Edita /opt/infradash/.env con tus credenciales antes de continuar"
fi

# Google Cloud Ops Agent es redundante con el stack Prometheus+Loki y genera
# un loop infinito de errores IAM que llena el disco
if systemctl is-enabled google-cloud-ops-agent &>/dev/null; then
    systemctl stop google-cloud-ops-agent
    systemctl disable google-cloud-ops-agent
    echo "[OK] google-cloud-ops-agent deshabilitado"
fi

# Límite del journal de systemd (evita crecimiento sin límite por servicios verbosos)
JOURNALD_CONF=/etc/systemd/journald.conf
if ! grep -q "^SystemMaxUse=" "$JOURNALD_CONF"; then
    printf '\n[Journal]\nSystemMaxUse=500M\nRuntimeMaxUse=100M\n' >> "$JOURNALD_CONF"
    systemctl restart systemd-journald
    echo "[OK] journald configurado con SystemMaxUse=500M"
fi

# Permisos de scripts
chmod +x scripts/*.sh

# Cron para backups y limpieza
(crontab -l 2>/dev/null; echo "0 2 * * * /opt/infradash/scripts/backup-postgres.sh >> /var/log/infradash-backup.log 2>&1") | crontab -
(crontab -l 2>/dev/null; echo "0 3 * * 0 /opt/infradash/scripts/cleanup.sh >> /var/log/infradash-cleanup.log 2>&1") | crontab -

echo ""
echo "=== Setup completado ==="
echo "Próximos pasos:"
echo "1. Editar /opt/infradash/.env con tus credenciales"
echo "2. Actualizar prometheus/prometheus.yml.tmpl con la IP interna de app-server"
echo "3. cd /opt/infradash && docker compose -f docker-compose.monitoring.yml up -d grafana prometheus node-exporter cadvisor"
echo "4. Verificar en http://localhost:3000 (o via tunnel)"
