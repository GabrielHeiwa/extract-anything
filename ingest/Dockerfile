FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

# Bibliotecas de sistema usadas pelo Docling (OpenCV) e PyAV.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy HF_HOME=/models
COPY pyproject.toml uv.lock* ./
RUN uv sync --no-dev
COPY app ./app

EXPOSE 8001
CMD ["uv", "run", "--no-sync", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
