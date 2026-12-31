-- InfraDash — Schema analítico
-- Se ejecuta automáticamente al crear el contenedor postgres-analytics

-- ── CLOUDFLARE ANALYTICS ────────────────────────────────────
-- Datos agregados cada 15 min por zona; ~288 filas/día; ~50 MB/año

CREATE TABLE cloudflare_analytics (
    id SERIAL PRIMARY KEY,
    zone_name VARCHAR(255) NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL,
    requests INTEGER DEFAULT 0,
    page_views INTEGER DEFAULT 0,
    unique_visitors INTEGER DEFAULT 0,
    bandwidth_bytes BIGINT DEFAULT 0,
    threats INTEGER DEFAULT 0,
    response_200 INTEGER DEFAULT 0,
    response_301 INTEGER DEFAULT 0,
    response_404 INTEGER DEFAULT 0,
    response_500 INTEGER DEFAULT 0,
    top_ips JSONB,
    ai_crawler_hits JSONB,
    country_breakdown JSONB,
    collected_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_cf_zone_time ON cloudflare_analytics(zone_name, timestamp);
CREATE UNIQUE INDEX idx_cf_unique ON cloudflare_analytics(zone_name, timestamp);

-- ── GOOGLE SEARCH CONSOLE ───────────────────────────────────
-- Resumen diario por sitio; ~365 filas/año; ~2 MB/año

CREATE TABLE gsc_metrics (
    id SERIAL PRIMARY KEY,
    site_url VARCHAR(500) NOT NULL,
    date DATE NOT NULL,
    clicks INTEGER DEFAULT 0,
    impressions INTEGER DEFAULT 0,
    ctr DECIMAL(5,4) DEFAULT 0,
    position DECIMAL(6,2) DEFAULT 0,
    top_queries JSONB,
    top_pages JSONB,
    countries JSONB,
    devices JSONB,
    collected_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(site_url, date)
);

CREATE INDEX idx_gsc_site_date ON gsc_metrics(site_url, date);

-- ── CLOUDFLARED TUNNEL STATUS ───────────────────────────────
-- Estado cada 30 seg; retención 90 días; ~30 MB

CREATE TABLE cloudflared_status (
    id SERIAL PRIMARY KEY,
    tunnel_name VARCHAR(255) NOT NULL,
    domain VARCHAR(255) NOT NULL,
    status VARCHAR(20) NOT NULL,  -- 'healthy', 'degraded', 'down'
    latency_ms INTEGER,
    checked_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_tunnel_time ON cloudflared_status(tunnel_name, checked_at);

-- ── LIMPIEZA AUTOMÁTICA ─────────────────────────────────────

CREATE OR REPLACE FUNCTION cleanup_old_data() RETURNS void AS $$
BEGIN
    DELETE FROM cloudflared_status WHERE checked_at < NOW() - INTERVAL '90 days';
    DELETE FROM cloudflare_analytics WHERE timestamp < NOW() - INTERVAL '365 days';
    DELETE FROM gsc_metrics WHERE date < CURRENT_DATE - INTERVAL '365 days';
END;
$$ LANGUAGE plpgsql;
