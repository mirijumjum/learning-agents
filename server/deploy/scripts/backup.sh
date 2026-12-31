#!/usr/bin/env bash
# Backup: tasks, settings and Caddy's certificate authority (without it, the PCs would need a new
# certificate). It contains secrets: it is saved with permissions 600.
#   sudo ./scripts/backup.sh [folder]     (by default /var/backups/devfactory; keeps the last 14)
source "$(dirname "$0")/common.sh"

target=${1:-/var/backups/devfactory}
keep=14
stamp=$(date +%Y%m%d-%H%M%S)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077
mkdir -p "$target"

step "Tasks"
tar -czf "$work/data.tgz" -C "$(data_dir)" .

step "Settings"
tar -czf "$work/config.tgz" .env config/devfactory.env config/runner.env $([[ ! -f config/teams.pem ]] || echo config/teams.pem)

step "Caddy certificates"
if docker compose ps --status running --services | grep -qx caddy; then
    docker compose exec -T caddy tar -czf - -C /data . > "$work/caddy-data.tgz"
else
    echo "Caddy is not running: skipped."
fi

archive="$target/devfactory-$stamp.tar"
tar -cf "$archive" -C "$work" .
chmod 600 "$archive"
echo "Backup: $archive ($(du -h "$archive" | cut -f1))"

# shellcheck disable=SC2012 # names with a date and no spaces
ls -1t "$target"/devfactory-*.tar | tail -n +$((keep + 1)) | xargs -r rm -f
