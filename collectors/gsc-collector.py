"""
Google Search Console API → PostgreSQL
Ejecuta cada 6 horas via cron. Guarda resumen diario de 3 días atrás
(GSC tiene ~3 días de delay en los datos).
"""
import os
import json
import psycopg2
from google.oauth2.credentials import Credentials
from datetime import date, timedelta
from googleapiclient.discovery import build

GSC_SITE_URLS = [s.strip() for s in os.environ["GSC_SITE_URLS"].split(",")]
DATABASE_URL = os.environ["DATABASE_URL"]
GSC_CLIENT_ID = os.environ["GSC_CLIENT_ID"]
GSC_CLIENT_SECRET = os.environ["GSC_CLIENT_SECRET"]
GSC_REFRESH_TOKEN = os.environ["GSC_REFRESH_TOKEN"]


def get_gsc_service():
    creds = Credentials(
        token=None,
        refresh_token=GSC_REFRESH_TOKEN,
        token_uri="https://oauth2.googleapis.com/token",
        client_id=GSC_CLIENT_ID,
        client_secret=GSC_CLIENT_SECRET,
    )
    return build("searchconsole", "v1", credentials=creds)


def fetch_summary(service, site_url: str, report_date: date) -> dict:
    date_str = report_date.strftime("%Y-%m-%d")
    response = service.searchanalytics().query(
        siteUrl=site_url,
        body={
            "startDate": date_str,
            "endDate": date_str,
            "dimensions": [],
        },
    ).execute()

    rows = response.get("rows", [{}])
    row = rows[0] if rows else {}
    return {
        "clicks": int(row.get("clicks", 0)),
        "impressions": int(row.get("impressions", 0)),
        "ctr": round(row.get("ctr", 0.0), 4),
        "position": round(row.get("position", 0.0), 2),
    }


def fetch_top_queries(service, site_url: str, report_date: date) -> list:
    date_str = report_date.strftime("%Y-%m-%d")
    response = service.searchanalytics().query(
        siteUrl=site_url,
        body={
            "startDate": date_str,
            "endDate": date_str,
            "dimensions": ["query"],
            "rowLimit": 20,
        },
    ).execute()

    return [
        {
            "query": row["keys"][0],
            "clicks": int(row.get("clicks", 0)),
            "impressions": int(row.get("impressions", 0)),
            "ctr": round(row.get("ctr", 0.0), 4),
            "position": round(row.get("position", 0.0), 2),
        }
        for row in response.get("rows", [])
    ]


def fetch_top_pages(service, site_url: str, report_date: date) -> list:
    date_str = report_date.strftime("%Y-%m-%d")
    response = service.searchanalytics().query(
        siteUrl=site_url,
        body={
            "startDate": date_str,
            "endDate": date_str,
            "dimensions": ["page"],
            "rowLimit": 20,
        },
    ).execute()

    return [
        {
            "page": row["keys"][0],
            "clicks": int(row.get("clicks", 0)),
            "impressions": int(row.get("impressions", 0)),
            "ctr": round(row.get("ctr", 0.0), 4),
            "position": round(row.get("position", 0.0), 2),
        }
        for row in response.get("rows", [])
    ]


def fetch_countries(service, site_url: str, report_date: date) -> list:
    date_str = report_date.strftime("%Y-%m-%d")
    response = service.searchanalytics().query(
        siteUrl=site_url,
        body={
            "startDate": date_str,
            "endDate": date_str,
            "dimensions": ["country"],
            "rowLimit": 10,
        },
    ).execute()

    return [
        {
            "country": row["keys"][0],
            "clicks": int(row.get("clicks", 0)),
            "impressions": int(row.get("impressions", 0)),
        }
        for row in response.get("rows", [])
    ]


def fetch_devices(service, site_url: str, report_date: date) -> list:
    date_str = report_date.strftime("%Y-%m-%d")
    response = service.searchanalytics().query(
        siteUrl=site_url,
        body={
            "startDate": date_str,
            "endDate": date_str,
            "dimensions": ["device"],
            "rowLimit": 5,
        },
    ).execute()

    return [
        {
            "device": row["keys"][0],
            "clicks": int(row.get("clicks", 0)),
            "impressions": int(row.get("impressions", 0)),
        }
        for row in response.get("rows", [])
    ]


def save_to_db(conn, site_url: str, report_date: date, summary: dict,
               top_queries: list, top_pages: list, countries: list, devices: list):
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO gsc_metrics (
                site_url, date, clicks, impressions, ctr, position,
                top_queries, top_pages, countries, devices
            ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (site_url, date) DO UPDATE SET
                clicks = EXCLUDED.clicks,
                impressions = EXCLUDED.impressions,
                ctr = EXCLUDED.ctr,
                position = EXCLUDED.position,
                top_queries = EXCLUDED.top_queries,
                top_pages = EXCLUDED.top_pages,
                countries = EXCLUDED.countries,
                devices = EXCLUDED.devices,
                collected_at = NOW()
            """,
            (
                site_url,
                report_date,
                summary["clicks"],
                summary["impressions"],
                summary["ctr"],
                summary["position"],
                json.dumps(top_queries),
                json.dumps(top_pages),
                json.dumps(countries),
                json.dumps(devices),
            ),
        )
    conn.commit()


def main():
    # GSC tiene ~3 días de latencia en los datos
    report_date = date.today() - timedelta(days=3)
    service = get_gsc_service()
    conn = psycopg2.connect(DATABASE_URL)
    try:
        for site_url in GSC_SITE_URLS:
            try:
                summary = fetch_summary(service, site_url, report_date)
                top_queries = fetch_top_queries(service, site_url, report_date)
                top_pages = fetch_top_pages(service, site_url, report_date)
                countries = fetch_countries(service, site_url, report_date)
                devices = fetch_devices(service, site_url, report_date)
                save_to_db(conn, site_url, report_date, summary, top_queries, top_pages, countries, devices)
                print(f"[OK] GSC {site_url} — {report_date}: {summary['clicks']} clicks, {summary['impressions']} impresiones")
            except Exception as e:
                print(f"[ERROR] GSC {site_url}: {e}")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
