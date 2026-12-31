# InfraDash Template

Plantilla de monitoreo auto-hospedado para infraestructura personal o de equipos pequeños: métricas, logs, analítica web (Umami, Cloudflare y Search Console), alertas por Telegram y acceso de solo lectura para agentes de IA vía MCP. Todo se levanta con Docker Compose.

Es la versión genérica de un stack en uso real. Los dominios (`example.com`), las IPs y los nombres de servidores son de ejemplo: **tienes que adaptarlos antes de desplegar** (ver [Adaptar la plantilla](#adaptar-la-plantilla)).

## Arquitectura de ejemplo

| Host | Rol | Cómo lo alcanza Prometheus |
|------|-----|--------|
| **monitor** | Servidor de monitoreo (`docker-compose.monitoring.yml`) | Local |
| **app-server** | Servidor con tu aplicación (`docker-compose.exporters.yml`) | Red privada / VPC |
| **home-server** | Servidor casero sin IP pública (`docker-compose.agent.yml`) | Cloudflare Tunnel + Access |

Si no tienes alguno de los tres, borra sus jobs en `prometheus/prometheus.yml.tmpl`, sus reglas en `prometheus/alerts.yml` y sus paneles en `overview-ejecutivo.json`; si no, la alerta `TargetDown` se disparará siempre.

## Adaptar la plantilla

1. Cambia el dominio en todos los archivos:
   ```bash
   grep -rl 'example\.com' --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=tests . \
     | xargs sed -i 's/example\.com/tu-dominio.com/g'
   ```
2. En `prometheus/prometheus.yml.tmpl`, cambia `10.0.0.10` por la IP privada de tu `app-server`.
3. En `collectors/cloudflared-health.py`, ajusta la lista `TUNNELS` con tus túneles.
4. Copia `.env.example` a `.env` y complétalo (ver [Variables de entorno](#variables-de-entorno)).

## Stack

- **Grafana** — dashboards en `monitor.example.com`
- **Prometheus** — scrape cada 15s, retención 90 días / 8 GB
- **Loki + Promtail** — logs de contenedores
- **Alertmanager** — alertas → Telegram
- **Portainer** — gestión Docker (monitor local + Edge Agent en home-server)
- **PostgreSQL** — almacén de analítica web (Cloudflare, GSC) y base separada para Umami
- **Umami** — analytics web self-hosted y open source (https://umami.is), en `umami.example.com`
- **Collectors** — scripts Python en cron que extraen datos de APIs externas
- **MCP Grafana + MCP Postgres + MCP Umami** — acceso de solo lectura vía Model Context Protocol para agentes externos (ver [Acceso MCP](#acceso-mcp-para-agentes))

## Acceso a métricas (Zero Trust)

El `home-server` no publica puertos: cAdvisor escucha solo en `127.0.0.1` y Prometheus llega a las métricas por **Cloudflare Tunnel + Service Token**:

```
Prometheus → CF Access (Service Token) → Tunnel → node_exporter / cAdvisor
```

El Service Token viaja en los headers `CF-Access-Client-Id` / `CF-Access-Client-Secret`, definidos con `http_headers` en `prometheus/prometheus.yml.tmpl` (requiere Prometheus 2.55 o posterior). El entrypoint sustituye los valores de `.env` al arrancar.

El `app-server` está en la misma red privada que `monitor`, así que se consulta por IP interna. El endpoint `/metrics` de la aplicación (puerto 9091) lleva autenticación Bearer con `APP_METRICS_TOKEN`; node-exporter y cAdvisor no llevan autenticación, así que limita los puertos 9100 y 8080 a la red privada con tu firewall y define `PRIVATE_IP` al levantar `docker-compose.exporters.yml`.

Promtail del `home-server` envía logs a `loki.example.com`. Loki no tiene autenticación propia: protege ese hostname con Cloudflare Access o equivalente antes de exponerlo.

## Acceso MCP para agentes

Los servidores [MCP](https://modelcontextprotocol.io) existentes son de solo lectura y se exponen mediante Cloudflare Tunnel con **CF Access Service Token**:

| Servidor | URL (SSE) | Cubre |
|----------|-----------|-------|
| `mcp-grafana` | `https://mcp-grafana.example.com/sse` | Prometheus, Loki, dashboards (vía datasources de Grafana) |
| `mcp-postgres` | `https://mcp-pg.example.com/sse` | Tablas de analítica en la DB `infradash` (GSC, Cloudflare) |

Umami ofrece su propio MCP de solo lectura para analítica general en `https://umami.example.com/mcp`. El servicio adicional `mcp-umami` expone solo selección de sitios accesibles y heatmaps de clics/scroll (con vista interactiva MCP Apps). Se mantiene exclusivamente en la red Docker interna `umami_mcp_internal`, con la IP fija `172.30.0.3`; no publica un puerto en el host. El host `cloudflared` enruta a `http://172.30.0.3:8000`. El hostname propuesto para clientes autorizados es `https://mcp-umami.example.com/mcp`.

Los resultados de clic identifican explícitamente el tamaño de muestra como suma de conteos por página (no como sesiones únicas) y muestran una advertencia cuando el valor es menor de 20; los resultados de scroll usan las sesiones reportadas por Umami.

La key del MCP custom se crea desde Umami con una cuenta `View Only` limitada a los sitios necesarios. Guárdala en un archivo local sin seguimiento por Git, por ejemplo:

```bash
mkdir -p secrets
umask 077
read -rsp 'Umami API key: ' UMAMI_KEY
printf '%s\n' "$UMAMI_KEY" > secrets/umami-api-key
unset UMAMI_KEY
chmod 600 secrets/umami-api-key
```

Configura `UMAMI_API_KEY_FILE=./secrets/umami-api-key` en `.env` y asigna `MCP_UMAMI_UID`/`MCP_UMAMI_GID` a los valores de `id -u`/`id -g` del propietario del archivo. El proceso sigue siendo no-root y puede leer el secreto montado en solo lectura en `/run/secrets/umami_api_key`; la clave no se incluye en la imagen. Si la clave se expone, revócala en Umami y crea otra.

Para el desarrollo local, ejecuta `cd mcp-umami && npm ci && npm test && npm run typecheck && npm run build:server && npm run build:ui`. Con `.env` configurado, valida e inicia el servicio con `docker compose -f docker-compose.monitoring.yml config --quiet`, `docker compose -f docker-compose.monitoring.yml build mcp-umami` y `docker compose -f docker-compose.monitoring.yml up -d mcp-umami`; desde el host, health check: `curl http://172.30.0.3:8000/healthz`.

La publicación para clientes requiere una política Cloudflare Access de tipo Service Auth que autorice únicamente el token de tus clientes. Después se añade al Tunnel del host el ingress `mcp-umami.example.com` → `http://172.30.0.3:8000`; el MCP no obtiene salida externa ni publica un puerto del host. La configuración del Tunnel y las políticas de Access se administran fuera de este checkout y deben verificarse antes de habilitar el ingress. También se debe confirmar que `umami.example.com/mcp` ya esté protegido por Access.

El rol `mcp_reader` que usa `mcp-postgres` no se crea solo. Créalo una vez, con la misma contraseña que `MCP_PG_PASSWORD`:

```sql
CREATE ROLE mcp_reader LOGIN PASSWORD '...';
GRANT CONNECT ON DATABASE infradash TO mcp_reader;
GRANT USAGE ON SCHEMA public TO mcp_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO mcp_reader;
```

`mcp-grafana` corre con un catálogo recortado (24 de las 72 herramientas que trae por default — se deshabilitaron categorías no usadas en este stack como incident/oncall/pyroscope/sift/asserts/plugin/provisioning) y exige, además del Service Token de CF Access, un bearer token adicional (`MCP_GRAFANA_SERVER_TOKEN`) en el header `Authorization` — variable de entorno, ver más abajo.

## Colectores de analítica

| Script | Fuente | Frecuencia | Datos |
|--------|--------|-----------|-------|
| `cf-collector.py` | Cloudflare GraphQL API | Cada hora | Requests, unique visitors, amenazas, AI scrapers por zona |
| `gsc-collector.py` | Search Console API | Cada 6h | Clicks, impresiones, CTR, posición (delay ~3 días) |
| `daily-summary.py` | PostgreSQL (agregado) | 09:00 AM MX | Resumen diario → Telegram |

Los colectores corren en el contenedor `collectors` vía cron. El crontab está en `collectors/crontab`.

Las zonas de Cloudflare se definen en `CF_ZONE_IDS` y los sitios de Search Console en `GSC_SITE_URLS`.

## Alertas Telegram

Configuradas en `alertmanager/config.yml`. Reglas en `prometheus/alerts.yml`.

| Alerta | Condición | Severidad |
|--------|-----------|-----------|
| `DiskSpaceWarning` | Disco < 20% libre | warning |
| `DiskSpaceCritical` | Disco < 10% libre | critical |
| `MemoryHighUsage` | RAM > 90% por 5m | warning |
| `ContainerDown` | Contenedor sin respuesta 1m | critical |
| `ContainerHighCPU` | CPU contenedor > 90% por 10m | warning |
| `TargetDown` | Cualquier target Prometheus caído 1m | warning |
| `HomeServerOffline` | home-server sin respuesta 2m | critical |
| `HomeServerHighTemp` | CPU temp > 75°C por 3m | warning |
| `HomeServerHighLoad` | Load15 > 3.5 por 10m | warning |
| `HomeServerHighMemory` | RAM home-server > 90% por 5m | warning |

## Variables de entorno

Copiar `.env.example` a `.env` y completar:

```bash
cp .env.example .env
chmod 600 .env
```

| Variable | Descripción |
|----------|-------------|
| `GRAFANA_PASSWORD` | Contraseña admin Grafana |
| `PG_PASSWORD` | Password PostgreSQL analytics |
| `CF_API_TOKEN` | Token API Cloudflare (Zone:Read + Analytics:Read) |
| `CF_ZONE_IDS` | IDs de zonas CF separados por coma |
| `CF_ACCESS_CLIENT_ID` | Service Token para Prometheus → CF Tunnel |
| `CF_ACCESS_CLIENT_SECRET` | Service Token secret |
| `CLOUDFLARED_METRICS_URL` | Métricas de `cloudflared` vistas desde el contenedor `collectors` |
| `GSC_SITE_URLS` | URLs de sitios en Search Console separados por coma (ej: `sc-domain:example.com`) |
| `GSC_CLIENT_ID` | OAuth Client ID de GCP |
| `GSC_CLIENT_SECRET` | OAuth Client Secret |
| `GSC_REFRESH_TOKEN` | Refresh token para GSC |
| `TELEGRAM_BOT_TOKEN` | Token del bot de Telegram |
| `TELEGRAM_CHAT_ID` | Chat ID para recibir alertas |
| `APP_METRICS_TOKEN` | Bearer token para leer `/metrics` de tu aplicación |
| `UMAMI_APP_SECRET` | Firma de sesiones de Umami (`openssl rand -hex 32`) |
| `UMAMI_API_KEY_FILE` | Ruta local al archivo con la API key Umami `View Only` para `mcp-umami` (no guardar el valor de la key en `.env`) |
| `MCP_UMAMI_UID` / `MCP_UMAMI_GID` | UID/GID propietario del archivo secreto montado; usa la salida de `id -u` y `id -g` |
| `MCP_PG_PASSWORD` | Password del rol Postgres `mcp_reader` (solo lectura, DB `infradash`), usado por `mcp-postgres` |
| `MCP_GRAFANA_TOKEN` | Token de service account Grafana (rol Viewer), usado por `mcp-grafana` |
| `MCP_GRAFANA_SERVER_TOKEN` | Bearer token adicional que deben mandar los clientes MCP a `mcp-grafana` (`openssl rand -hex 24`) |
| `PORTAINER_EDGE_ID` / `PORTAINER_EDGE_KEY` | Edge Agent de Portainer (solo en `home-server`) |

## Despliegue

### monitor (stack completo)

`scripts/setup-monitor.sh` instala Docker, copia el proyecto a `/opt/infradash` y programa los respaldos. Es opcional; revísalo antes de ejecutarlo como root.

Crea primero el archivo de la API key de Umami, porque Compose lo exige para arrancar. Puede ir vacío hasta que Umami esté funcionando y generes la clave:

```bash
mkdir -p secrets && touch secrets/umami-api-key && chmod 600 secrets/umami-api-key
docker compose -f docker-compose.monitoring.yml up -d postgres-analytics
./scripts/create-umami-db.sh
docker compose -f docker-compose.monitoring.yml up -d
```

Los puertos se publican solo en `127.0.0.1`, salvo el `8000` de Portainer, que usan los Edge Agents para abrir túneles. Si no usas Edge Agents, elimínalo.

### app-server (exporters)

```bash
PRIVATE_IP=10.0.0.10 docker compose -f docker-compose.exporters.yml up -d
```

### home-server (exporters, logs y Edge Agent de Portainer)

```bash
docker compose -f docker-compose.agent.yml up -d
```

### Rebuild collectors (tras cambios en scripts o crontab)

```bash
docker compose -f docker-compose.monitoring.yml build collectors
docker compose -f docker-compose.monitoring.yml up -d collectors
```

## Estructura

```
infradash-template/
├── alertmanager/
│   └── config.yml              # Rutas y receivers (Telegram)
├── collectors/
│   ├── Dockerfile
│   ├── crontab                 # Schedule de colectores
│   ├── cf-collector.py
│   ├── gsc-collector.py
│   ├── daily-summary.py        # Resumen diario → Telegram
│   ├── cloudflared-health.py
│   ├── entrypoint.sh
│   ├── requirements.txt
│   └── test_cloudflared_health.py
├── grafana/
│   └── provisioning/
│       ├── dashboards/         # JSONs de dashboards Grafana
│       └── datasources/        # Prometheus, Loki, PostgreSQL
├── loki/
│   └── config.yml
├── mcp-umami/                  # Servidor MCP de heatmaps de Umami
├── postgres/
│   └── init.sql                # Schema de analytics
├── prometheus/
│   ├── prometheus.yml.tmpl     # Scrape targets
│   └── alerts.yml              # Reglas de alerta
├── promtail/
│   ├── config.yml              # home-server
│   └── config-local.yml        # Local (monitor)
├── scripts/
│   ├── backup-postgres.sh
│   ├── cleanup.sh
│   ├── create-umami-db.sh
│   └── setup-monitor.sh
├── docker-compose.monitoring.yml
├── docker-compose.agent.yml        # home-server
├── docker-compose.exporters.yml    # app-server
└── .env.example
```

## Dashboards

| Archivo | Contenido |
|---|---|
| `overview-ejecutivo.json` | Resumen de los tres hosts, contenedores y sitios |
| `cloudflare-analytics.json`, `gsc-analytics.json`, `umami-analytics.json` | Analítica web |
| `node-exporter.json` | [Node Exporter Full](https://grafana.com/grafana/dashboards/1860), de rfmoz (ver `NOTICE`) |

Para ver el detalle por contenedor, importa desde Grafana el dashboard de la comunidad [14282 (Cadvisor exporter)](https://grafana.com/grafana/dashboards/14282).

## Pruebas

```bash
cd mcp-umami && npm ci && npm test && npm run typecheck
cd ../collectors && pip install -r requirements.txt pytest && pytest
```

## Notas

- Las imágenes usan `latest`. Para producción, fija versiones.
- Es una plantilla sin soporte garantizado; úsala como punto de partida.

## Licencia

[Apache 2.0](LICENSE).
