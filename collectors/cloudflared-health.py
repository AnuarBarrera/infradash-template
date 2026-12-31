"""
Cloudflared tunnel health → PostgreSQL
Ejecuta cada 30 segundos via cron.
Consulta el endpoint de métricas local de cloudflared y registra el estado.
"""
import os
import re
import time
import requests
import psycopg2
from datetime import datetime, timezone

DATABASE_URL = os.environ["DATABASE_URL"]

# cloudflared expone métricas en localhost:20241/metrics por defecto
METRICS_URL = os.environ.get("CLOUDFLARED_METRICS_URL", "http://localhost:20241/metrics")

TUNNELS = [
    {"name": "monitor", "domain": "monitor.example.com"},
    {"name": "blog", "domain": "example.com"},
    {"name": "home-server", "domain": "home-server.example.com"},
]


def fetch_cloudflared_metrics() -> dict:
    resp = requests.get(METRICS_URL, timeout=5)
    resp.raise_for_status()
    metrics = {}
    for line in resp.text.splitlines():
        if line.startswith("#"):
            continue
        match = re.match(r'^(\w+)(?:\{([^}]*)\})?\s+([\d.e+\-]+)', line)
        if match:
            name = match.group(1)
            labels_str = match.group(2) or ""
            value = float(match.group(3))
            metrics[name] = metrics.get(name, [])
            metrics[name].append({"labels": labels_str, "value": value})
    return metrics


def determine_status(metrics: dict) -> str:
    # cloudflared 2026.x reports HA connections instead of active_streams.
    # Keep the older metric as a fallback for older installations.
    tunnel_active = metrics.get("cloudflared_tunnel_ha_connections")
    if tunnel_active is None:
        tunnel_active = metrics.get("cloudflared_tunnel_active_streams", [])
    if not tunnel_active:
        return "down"
    total = sum(m["value"] for m in tunnel_active)
    if total > 0:
        return "healthy"
    return "degraded"


def measure_latency(domain: str) -> int | None:
    try:
        start = time.time()
        requests.get(f"https://{domain}", timeout=5)
        return int((time.time() - start) * 1000)
    except Exception:
        return None


def save_to_db(conn, tunnel_name: str, domain: str, status: str, latency_ms: int | None):
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO cloudflared_status (tunnel_name, domain, status, latency_ms)
            VALUES (%s, %s, %s, %s)
            """,
            (tunnel_name, domain, status, latency_ms),
        )
    conn.commit()


def main():
    conn = psycopg2.connect(DATABASE_URL)
    try:
        try:
            metrics = fetch_cloudflared_metrics()
            overall_status = determine_status(metrics)
        except Exception as e:
            print(f"[WARN] No se pudo leer métricas de cloudflared: {e}")
            overall_status = "down"

        for tunnel in TUNNELS:
            latency = measure_latency(tunnel["domain"])
            status = overall_status if latency is not None else "down"
            save_to_db(conn, tunnel["name"], tunnel["domain"], status, latency)
            print(f"[OK] {tunnel['name']}: {status} ({latency}ms)")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
