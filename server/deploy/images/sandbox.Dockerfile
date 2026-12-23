# Imagen donde se ejecutan los tests generados. Sin red, sin secretos.
#   docker build -t devfactory-sandbox:latest -f sandbox.Dockerfile .
FROM python:3.11-slim
RUN pip install --no-cache-dir "pytest>=8,<10"
USER 10001:10001
