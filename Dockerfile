FROM node:22-bookworm-slim AS web-build
WORKDIR /app/web
ENV NEXT_TELEMETRY_DISABLED=1
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    TECHNOAI_API_PORT=8010 TECHNOAI_WEB_PORT=3000 TECHNOAI_INPUT_DIR=/inputs \
    TECHNOAI_REVIEW_DB=/app/runtime/reviews.sqlite3 PATH=/opt/venv/bin:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/* && python3 -m venv /opt/venv
COPY backend/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt \
    && mkdir -p /app/runtime /inputs && chown node:node /app/runtime
COPY backend/ ./backend/
COPY references/ ./references/
COPY --from=web-build /app/web/ ./web/
COPY docker-start.sh ./
USER node
EXPOSE 3000
CMD ["/bin/bash", "/app/docker-start.sh"]
