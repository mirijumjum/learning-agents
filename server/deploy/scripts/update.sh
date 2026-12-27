#!/usr/bin/env bash
# Updates DevFactory: gets the code, rebuilds the images and restarts without losing data.
#   sudo ./scripts/update.sh            (runs git pull --ff-only first)
#   sudo ./scripts/update.sh --no-pull  (with the code already here)
source "$(dirname "$0")/common.sh"

pull=true
[[ ${1:-} == --no-pull ]] && pull=false

if $pull; then
    step "Code"
    git pull --ff-only
fi

step "Backup before updating"
"$(dirname "$0")/backup.sh"

step "Images"
docker compose build --pull
if [[ $(get_var .env COMPOSE_FILE) == *compose.sandbox.yaml* ]]; then
    docker compose --profile build build --pull sandbox-image
fi

step "Check the settings"
docker compose run --rm --no-deps devfactory check || die "Not restarted: the version that was running goes on. Fix config/devfactory.env and run it again."

step "Restart"
docker compose up -d --wait --remove-orphans
docker image prune -f > /dev/null

"$(dirname "$0")/status.sh"
