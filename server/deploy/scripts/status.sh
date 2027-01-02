#!/usr/bin/env bash
# State of the services and quick checks.
source "$(dirname "$0")/common.sh"

step "Services"
systemctl list-units --all --no-pager --no-legend --plain 'patolink*.service'

port=$(env_var PATOLINK_PORT 8080)
step "API (only from this machine)"
curl -fsS --noproxy '*' --max-time 5 "http://127.0.0.1:$port/healthz" && echo \
    || echo "The API does not answer: journalctl -u patolink -n 50"

domain=$(get_var .env PATOLINK_DOMAIN)
step "HTTPS (https://$domain)"
# It has just started: the first time it makes its certificates.
curl -fsS --noproxy '*' --insecure --retry 5 --retry-connrefused --retry-delay 2 --resolve "$domain:443:127.0.0.1" "https://$domain/v1/info" && echo \
    || echo "Caddy does not answer: journalctl -u patolink-caddy -n 50"

if installed patolink-runner; then
    step "Runner (last lines)"
    journalctl -u patolink-runner -n 5 --no-pager
fi
