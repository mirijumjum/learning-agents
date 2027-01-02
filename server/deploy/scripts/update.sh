#!/usr/bin/env bash
# Updates Patolink: gets the code, rebuilds the images and restarts without losing data.
#   sudo ./scripts/update.sh            (runs git pull --ff-only first)
#   sudo ./scripts/update.sh --no-pull  (with the code already here)
source "$(dirname "$0")/common.sh"

pull=true
[[ ${1:-} == --no-pull ]] && pull=false

if $pull; then
    step "Code"
    git pull --ff-only
fi

drop_compose_file compose.sandbox.yaml # of earlier versions

step "Backup before updating"
"$(dirname "$0")/backup.sh"

step "Images"
docker compose build --pull

step "Check the settings"
docker compose run --rm --no-deps patolink check || die "Not restarted: the version that was running goes on. Fix config/patolink.env and run it again."

step "Restart"
docker compose up -d --wait --remove-orphans
docker image prune -f > /dev/null

"$(dirname "$0")/status.sh"
