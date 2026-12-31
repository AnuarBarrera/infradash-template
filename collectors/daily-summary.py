"""
Resumen diario de analítica → Telegram
Ejecuta cada día a las 09:00 hora México (15:00 UTC).
"""
import os
import json
import requests
import psycopg2
from datetime import date, timedelta

TELEGRAM_BOT_TOKEN = os.environ["TELEGRAM_BOT_TOKEN"]
TELEGRAM_CHAT_ID = os.environ["TELEGRAM_CHAT_ID"]
DATABASE_URL = os.environ["DATABASE_URL"]
UMAMI_DATABASE_URL = os.environ["UMAMI_DATABASE_URL"]


def send_telegram(text: str):
    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    resp = requests.post(url, json={
        "chat_id": TELEGRAM_CHAT_ID,
        "text": text,
        "parse_mode": "HTML",
    }, timeout=15)
    resp.raise_for_status()


def fmt_num(n: int) -> str:
    return f"{n:,}".replace(",", ".")


def fmt_pct(f: float) -> str:
    return f"{f * 100:.1f}%"


def build_message(conn, umami_conn) -> str:
    yesterday = date.today() - timedelta(days=1)
    gsc_date = date.today() - timedelta(days=3)
    cur = conn.cursor()
    lines = [f"📊 <b>Resumen diario — {yesterday.strftime('%d %b %Y')}</b>\n"]

    # ── Cloudflare ──────────────────────────────────────────────
    # Últimas 24h: los datos son horarios, no por día calendario
    cur.execute("""
        SELECT zone_name,
               SUM(requests), SUM(page_views), SUM(unique_visitors),
               SUM(threats), SUM(bandwidth_bytes)
        FROM cloudflare_analytics
        WHERE timestamp >= NOW() - INTERVAL '24 hours'
        GROUP BY zone_name
        ORDER BY SUM(requests) DESC
    """)
    cf_rows = cur.fetchall()

    # AI scrapers agregados de todas las zonas
    ai_total: dict[str, int] = {}
    cur.execute("""
        SELECT ai_crawler_hits FROM cloudflare_analytics
        WHERE timestamp >= NOW() - INTERVAL '24 hours'
          AND ai_crawler_hits != '{}'::jsonb
    """)
    for (hits,) in cur.fetchall():
        if isinstance(hits, dict):
            for bot, count in hits.items():
                ai_total[bot] = ai_total.get(bot, 0) + int(count)

    if cf_rows:
        lines.append("☁️ <b>Cloudflare</b> <i>(últimas 24h)</i>")
        for zone, reqs, pvs, uniq, threats, bw in cf_rows:
            bw_mb = round((bw or 0) / 1_048_576, 1)
            threat_str = f" | ⚠️ {fmt_num(threats)} amenazas" if threats else ""
            lines.append(
                f"  <b>{zone}</b>: {fmt_num(reqs)} req · {fmt_num(uniq)} únicos · {bw_mb} MB{threat_str}"
            )
        if ai_total:
            sorted_bots = sorted(ai_total.items(), key=lambda x: x[1], reverse=True)
            bot_str = " · ".join(f"{bot} ({cnt})" for bot, cnt in sorted_bots[:5])
            lines.append(f"  🤖 <b>AI scrapers</b>: {bot_str}")
        else:
            lines.append("  🤖 <b>AI scrapers</b>: ninguno detectado")
    else:
        lines.append("☁️ <b>Cloudflare</b>: sin datos en las últimas 24h")

    lines.append("")

    # ── Umami ───────────────────────────────────────────────────
    umami_cur = umami_conn.cursor()
    umami_cur.execute("""
        SELECT w.name,
               COUNT(e.event_id) FILTER (WHERE e.event_type = 1) AS visitas,
               COUNT(DISTINCT e.session_id) AS visitantes
        FROM website w
        LEFT JOIN website_event e
            ON e.website_id = w.website_id
            AND e.created_at >= %s AND e.created_at < %s
        GROUP BY w.name
        ORDER BY visitas DESC
    """, (yesterday, yesterday + timedelta(days=1)))
    umami_rows = umami_cur.fetchall()

    if umami_rows:
        lines.append("🌐 <b>Umami</b>")
        for name, visitas, visitantes in umami_rows:
            lines.append(f"  <b>{name}</b>: {fmt_num(visitas)} visitas · {fmt_num(visitantes)} visitantes")
    else:
        lines.append("🌐 <b>Umami</b>: sin datos")

    lines.append("")

    # ── Search Console ───────────────────────────────────────────
    cur.execute("""
        SELECT site_url, clicks, impressions, ctr, position, top_queries
        FROM gsc_metrics
        WHERE date = %s
        ORDER BY clicks DESC
    """, (gsc_date,))
    gsc_rows = cur.fetchall()

    if gsc_rows:
        lines.append(f"🔍 <b>Search Console</b> <i>({gsc_date.strftime('%d %b')})</i>")
        for site, clicks, impressions, ctr, position, queries_json in gsc_rows:
            site_label = site.replace("sc-domain:", "")
            lines.append(
                f"  <b>{site_label}</b>: {fmt_num(clicks)} clicks · {fmt_num(impressions)} impresiones · CTR {fmt_pct(ctr)} · pos. {position:.1f}"
            )
            if queries_json:
                queries = json.loads(queries_json) if isinstance(queries_json, str) else queries_json
                top = [q for q in queries[:3] if q.get("clicks", 0) > 0]
                if top:
                    q_str = " / ".join(f"{q['query']} ({q['clicks']})" for q in top)
                    lines.append(f"    Top: {q_str}")
    else:
        lines.append(f"🔍 <b>Search Console</b>: sin datos ({gsc_date})")

    return "\n".join(lines)


def main():
    conn = psycopg2.connect(DATABASE_URL)
    umami_conn = psycopg2.connect(UMAMI_DATABASE_URL)
    try:
        message = build_message(conn, umami_conn)
        send_telegram(message)
        print(f"[OK] Resumen enviado a Telegram")
    except Exception as e:
        print(f"[ERROR] {e}")
        raise
    finally:
        conn.close()
        umami_conn.close()


if __name__ == "__main__":
    main()
