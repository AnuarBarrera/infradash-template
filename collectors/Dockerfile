FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY *.py .
COPY crontab /etc/cron.d/collectors
COPY entrypoint.sh /entrypoint.sh

RUN chmod 0644 /etc/cron.d/collectors && \
    chmod +x /entrypoint.sh && \
    apt-get update && \
    apt-get install -y --no-install-recommends cron && \
    rm -rf /var/lib/apt/lists/*

ENTRYPOINT ["/entrypoint.sh"]
