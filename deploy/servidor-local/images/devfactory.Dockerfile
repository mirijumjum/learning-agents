# La API de DevFactory (src/devfactory). Se construye desde la raiz del repositorio:
#   docker compose build devfactory
FROM docker:27-cli AS docker-cli

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    # El sistema de ficheros es de solo lectura (compose.yaml): cualquier cache va a /tmp.
    HOME=/tmp

# Solo el cliente de Docker, para lanzar los contenedores del sandbox (compose.sandbox.yaml).
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

WORKDIR /opt/devfactory
COPY pyproject.toml README.md ./
COPY src ./src
# [anthropic]: para los modelos Claude de Foundry (DEVFACTORY_FOUNDRY_API=anthropic).
RUN pip install ".[anthropic]" && devfactory --help > /dev/null

# Mismo uid que el sandbox: los ficheros de las tareas son legibles en los dos lados.
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin devfactory
USER 10001:10001

EXPOSE 8080
ENTRYPOINT ["devfactory"]
CMD ["serve"]
