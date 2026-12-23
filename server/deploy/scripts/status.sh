#!/usr/bin/env bash
# State of the services and quick checks.
source "$(dirname "$0")/common.sh"

step "Services"
docker compose ps

step "API (internal network)"
docker compose exec -T devfactory python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=5).read().decode())" \
    || echo "The API does not answer: docker compose logs devfactory"

domain=$(get_var .env DEVFACTORY_DOMAIN)
step "HTTPS (https://$domain)"
if command -v curl > /dev/null; then
    curl -fsS --insecure --resolve "$domain:443:127.0.0.1" "https://$domain/v1/info" && echo \
        || echo "Caddy does not answer: docker compose logs caddy"
fi

if docker compose ps --services | grep -qx runner; then
    step "Runner (last lines)"
    docker compose logs --tail 5 runner
fi
