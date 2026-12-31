# DevFactory's API (server/src/devfactory). Built from server/deploy:
#   docker compose build devfactory
FROM docker:27-cli AS docker-cli

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    # The file system is read-only (compose.yaml): any cache goes to /tmp.
    HOME=/tmp

# Only the Docker client, to start the sandbox's containers (compose.sandbox.yaml).
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

# The letters of the PDF documents, for any European language.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/devfactory
COPY pyproject.toml README.md ./
COPY src ./src
# [anthropic]: for Claude models on Palantir (DEVFACTORY_PALANTIR_API=anthropic).
RUN pip install ".[anthropic]" && devfactory --help > /dev/null

# Same uid as the sandbox: the tasks' files can be read on both sides.
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin devfactory
USER 10001:10001

EXPOSE 8080
ENTRYPOINT ["devfactory"]
CMD ["serve"]
