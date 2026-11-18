FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
  && apt-get install --yes --no-install-recommends build-essential curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace

COPY src/scripts/python/embedding-service/pyproject.toml /workspace/src/scripts/python/embedding-service/pyproject.toml
COPY src/scripts/python/embedding-service/README.md /workspace/src/scripts/python/embedding-service/README.md

RUN pip install --upgrade pip \
  && pip install \
    "fastapi>=0.115.0,<1.0.0" \
    "uvicorn[standard]>=0.30.0,<1.0.0" \
    "sentence-transformers>=3.0.0,<4.0.0"

COPY config/parameter-registry.json /workspace/config/parameter-registry.json
COPY src/scripts/python/embedding-service/app /workspace/src/scripts/python/embedding-service/app
COPY src/scripts/python/embedding-service/run.py /workspace/src/scripts/python/embedding-service/run.py

WORKDIR /workspace/src/scripts/python/embedding-service

CMD ["python", "run.py"]
