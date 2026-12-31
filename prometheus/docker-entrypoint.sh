#!/bin/sh
sed \
  -e "s|\${CF_ACCESS_CLIENT_ID}|${CF_ACCESS_CLIENT_ID}|g" \
  -e "s|\${CF_ACCESS_CLIENT_SECRET}|${CF_ACCESS_CLIENT_SECRET}|g" \
  -e "s|\${APP_METRICS_TOKEN}|${APP_METRICS_TOKEN}|g" \
  /etc/prometheus/prometheus.yml.tmpl > /tmp/prometheus.yml

exec /bin/prometheus \
  --config.file=/tmp/prometheus.yml \
  --storage.tsdb.retention.time=90d \
  --storage.tsdb.retention.size=8GB \
  --web.enable-lifecycle
