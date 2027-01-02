#!/usr/bin/env bash
# Updates Patolink: gets the code, builds the new version and restarts without losing data.
#   sudo ./scripts/update.sh            (runs git pull --ff-only first)
#   sudo ./scripts/update.sh --no-pull  (with the code already here)
source "$(dirname "$0")/common.sh"

pull=true
[[ ${1:-} == --no-pull ]] && pull=false

step "Backup before updating"
scripts/backup.sh

if $pull; then
    step "Code"
    git pull --ff-only
fi

# It builds, checks and restarts, with the runner and the bot of Teams if they were installed.
exec scripts/install.sh
