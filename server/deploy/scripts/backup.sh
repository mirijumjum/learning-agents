#!/usr/bin/env bash
# Copia de seguridad: tareas, configuracion y la CA de Caddy (sin ella, los PC necesitarian un
# certificado nuevo). Contiene secretos: se guarda con permisos 600.
#   sudo ./scripts/backup.sh [carpeta]     (por defecto /var/backups/devfactory; guarda las 14 ultimas)
source "$(dirname "$0")/common.sh"

target=${1:-/var/backups/devfactory}
keep=14
stamp=$(date +%Y%m%d-%H%M%S)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077
mkdir -p "$target"

step "Datos de las tareas"
tar -czf "$work/data.tgz" -C "$(data_dir)" .

step "Configuracion"
tar -czf "$work/config.tgz" .env config/devfactory.env config/runner.env

step "Certificados de Caddy"
if docker compose ps --status running --services | grep -qx caddy; then
    docker compose exec -T caddy tar -czf - -C /data . > "$work/caddy-data.tgz"
else
    echo "Caddy no esta en marcha: se omite."
fi

archive="$target/devfactory-$stamp.tar"
tar -cf "$archive" -C "$work" .
chmod 600 "$archive"
echo "Copia: $archive ($(du -h "$archive" | cut -f1))"

# shellcheck disable=SC2012 # nombres con fecha y sin espacios
ls -1t "$target"/devfactory-*.tar | tail -n +$((keep + 1)) | xargs -r rm -f
