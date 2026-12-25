FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY server/ ./server/
COPY gas/ ./gas/
COPY api/ ./api/

EXPOSE 8080

CMD ["sh", "-c", "uvicorn main:app --app-dir server --host 0.0.0.0 --port ${PORT:-8080}"]
