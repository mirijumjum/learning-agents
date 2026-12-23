#!/usr/bin/env bash
# Estado de los servicios y comprobaciones rapidas.
source "$(dirname "$0")/common.sh"

step "Servicios"
docker compose ps

step "API (red interna)"
docker compose exec -T devfactory python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=5).read().decode())" \
    || echo "La API no responde: docker compose logs devfactory"

domain=$(get_var .env DEVFACTORY_DOMAIN)
step "HTTPS (https://$domain)"
if command -v curl > /dev/null; then
    curl -fsS --insecure --resolve "$domain:443:127.0.0.1" "https://$domain/v1/info" && echo \
        || echo "Caddy no responde: docker compose logs caddy"
fi

if docker compose ps --services | grep -qx runner; then
    step "Runner (ultimas lineas)"
    docker compose logs --tail 5 runner
fi
