# The LTA planner map: the built lta-web plus the Python backend, one Cloud Run service.
# Built from the repo root: docker build -f deploy/map/Dockerfile .
FROM node:22-slim AS web
WORKDIR /web
COPY lta-web/package.json lta-web/package-lock.json ./
RUN npm ci
COPY lta-web/ ./
RUN npm run build

FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 DATABASE_PATH=/tmp/rushhour4.duckdb
WORKDIR /srv
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
    && python -c "import duckdb; duckdb.connect().execute('INSTALL spatial')"
COPY backend/app ./app
COPY backend/traffic_math ./traffic_math
COPY deploy/map/serve.py ./serve.py
COPY --from=web /web/dist ./static
CMD exec uvicorn serve:app --host 0.0.0.0 --port ${PORT:-8080}
