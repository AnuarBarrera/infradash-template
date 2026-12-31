"""
Cloudflare GraphQL Analytics → PostgreSQL
Ejecuta cada 15 minutos via cron.
"""
import os
import json
import requests
import psycopg2
from datetime import datetime, timezone, timedelta

CF_API_TOKEN = os.environ["CF_API_TOKEN"]
CF_ZONE_IDS = os.environ["CF_ZONE_IDS"].split(",")
DATABASE_URL = os.environ["DATABASE_URL"]

GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql"

QUERY = """
query ZoneAnalytics($zoneTag: string, $since: string, $until: string) {
  viewer {
    zones(filter: {zoneTag: $zoneTag}) {
      httpRequests1hGroups(
        limit: 1
        filter: {datetime_geq: $since, datetime_lt: $until}
      ) {
        sum {
          requests
          pageViews
          threats
          bytes
          countryMap {
            clientCountryName
            requests
          }
          responseStatusMap {
            edgeResponseStatus
            requests
          }
          browserMap {
            uaBrowserFamily
            pageViews
          }
          ipClassMap {
            ipType
            requests
          }
        }
        uniq {
          uniques
        }
      }
    }
  }
}
"""

AI_CRAWLERS = ["GPTBot", "ClaudeBot", "Bingbot", "Googlebot", "PerplexityBot", "anthropic-ai"]


def fetch_zone_analytics(zone_id: str, since: str, until: str) -> dict | None:
    headers = {
        "Authorization": f"Bearer {CF_API_TOKEN}",
        "Content-Type": "application/json",
    }
    payload = {
        "query": QUERY,
        "variables": {"zoneTag": zone_id, "since": since, "until": until},
    }
    resp = requests.post(GRAPHQL_URL, headers=headers, json=payload, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    result = data.get("data")
    if result is None:
        errors = data.get("errors", [])
        raise RuntimeError(errors[0]["message"] if errors else "CF API returned data: null")
    zones = result.get("viewer", {}).get("zones", [])
    if not zones:
        return None
    return zones[0]


def get_zone_name(zone_id: str) -> str:
    headers = {"Authorization": f"Bearer {CF_API_TOKEN}"}
    resp = requests.get(
        f"https://api.cloudflare.com/client/v4/zones/{zone_id}",
        headers=headers,
        timeout=10,
    )
    resp.raise_for_status()
    return resp.json()["result"]["name"]


def parse_response_codes(status_map: list) -> dict:
    codes = {200: 0, 301: 0, 404: 0, 500: 0}
    for entry in status_map or []:
        status = entry.get("edgeResponseStatus")
        reqs = entry.get("requests", 0)
        if status in codes:
            codes[status] = reqs
    return codes


def save_to_db(conn, zone_name: str, timestamp: datetime, groups: list):
    if not groups:
        return

    g = groups[0]
    s = g.get("sum", {})
    codes = parse_response_codes(s.get("responseStatusMap", []))

    country_breakdown = {
        c["clientCountryName"]: c["requests"]
        for c in s.get("countryMap", [])
    }

    ai_hits = {
        b["uaBrowserFamily"]: b["pageViews"]
        for b in s.get("browserMap", [])
        if any(crawler.lower() in b["uaBrowserFamily"].lower() for crawler in AI_CRAWLERS)
    }

    top_ip_data = s.get("ipClassMap", [])

    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO cloudflare_analytics (
                zone_name, timestamp, requests, page_views, unique_visitors,
                bandwidth_bytes, threats, response_200, response_301,
                response_404, response_500, top_ips, ai_crawler_hits,
                country_breakdown
            ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (zone_name, timestamp) DO UPDATE SET
                requests = EXCLUDED.requests,
                page_views = EXCLUDED.page_views,
                unique_visitors = EXCLUDED.unique_visitors,
                bandwidth_bytes = EXCLUDED.bandwidth_bytes,
                threats = EXCLUDED.threats,
                response_200 = EXCLUDED.response_200,
                response_301 = EXCLUDED.response_301,
                response_404 = EXCLUDED.response_404,
                response_500 = EXCLUDED.response_500,
                top_ips = EXCLUDED.top_ips,
                ai_crawler_hits = EXCLUDED.ai_crawler_hits,
                country_breakdown = EXCLUDED.country_breakdown,
                collected_at = NOW()
            """,
            (
                zone_name,
                timestamp,
                s.get("requests", 0),
                s.get("pageViews", 0),
                g.get("uniq", {}).get("uniques", 0),
                s.get("bytes", 0),
                s.get("threats", 0),
                codes[200],
                codes[301],
                codes[404],
                codes[500],
                json.dumps(top_ip_data),
                json.dumps(ai_hits),
                json.dumps(country_breakdown),
            ),
        )
    conn.commit()


def main():
    # Usar la hora anterior completa (httpRequests1hGroups requiere ventana horaria)
    now_hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    until = now_hour.isoformat()
    since = (now_hour - timedelta(hours=1)).isoformat()
    now = now_hour - timedelta(hours=1)  # timestamp representativo del intervalo

    conn = psycopg2.connect(DATABASE_URL)
    try:
        zone_names = {}
        for zone_id in CF_ZONE_IDS:
            zone_id = zone_id.strip()
            if not zone_id:
                continue
            try:
                zone_names[zone_id] = get_zone_name(zone_id)
            except Exception as e:
                print(f"[ERROR] No se pudo obtener nombre de zona {zone_id}: {e}")
                continue

            try:
                data = fetch_zone_analytics(zone_id, since, until)
                if data is None:
                    print(f"[WARN] Sin datos para {zone_names[zone_id]}")
                    continue
                save_to_db(
                    conn,
                    zone_names[zone_id],
                    now,
                    data.get("httpRequests1hGroups", []),
                )
                print(f"[OK] {zone_names[zone_id]} guardado ({since} → {until})")
            except Exception as e:
                print(f"[ERROR] Zona {zone_names.get(zone_id, zone_id)}: {e}")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
