#!/usr/bin/env bash
# Actualiza DevFactory: trae el codigo, reconstruye las imagenes y reinicia sin perder datos.
#   sudo ./scripts/update.sh            (git pull --ff-only antes)
#   sudo ./scripts/update.sh --no-pull  (con el codigo que ya hay)
source "$(dirname "$0")/common.sh"

pull=true
[[ ${1:-} == --no-pull ]] && pull=false

if $pull; then
    step "Codigo"
    git -C ../.. pull --ff-only
fi

step "Copia de seguridad antes de actualizar"
"$(dirname "$0")/backup.sh"

step "Imagenes"
docker compose build --pull
if [[ $(get_var .env COMPOSE_FILE) == *compose.sandbox.yaml* ]]; then
    docker compose --profile build build --pull sandbox-image
fi

step "Reiniciar"
docker compose up -d --wait --remove-orphans
docker image prune -f > /dev/null

"$(dirname "$0")/status.sh"
