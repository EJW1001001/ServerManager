FROM python:3.13-slim

# Install system tools for CLI commands (iproute2 for ip/ss, procps for ps/kill)
RUN apt-get update && apt-get install -y --no-install-recommends \
    iproute2 \
    iputils-ping \
    procps \
    smartmontools \
    && rm -rf /var/lib/apt/lists/*

# Copy docker CLI tool from docker base image
COPY --from=docker:cli /usr/local/bin/docker /usr/local/bin/docker

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py cli_runner.py database.py ./
COPY frontend/ ./frontend/

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:80/config')" || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "80"]
