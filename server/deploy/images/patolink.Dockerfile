# Patolink's API (server/src/patolink). Built from server/deploy:
#   docker compose build patolink
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    # The file system is read-only (compose.yaml): any cache goes to /tmp.
    HOME=/tmp

# The letters of the PDF documents, for any European language.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/patolink
COPY pyproject.toml README.md ./
COPY src ./src
# [anthropic]: for Claude models on Palantir (PATOLINK_PALANTIR_API=anthropic).
RUN pip install ".[anthropic]" && patolink --help > /dev/null

# The owner of the data folder (scripts/install.sh).
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin patolink
USER 10001:10001

EXPOSE 8080
ENTRYPOINT ["patolink"]
CMD ["serve"]
