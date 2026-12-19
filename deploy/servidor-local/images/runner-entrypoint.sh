#!/usr/bin/env bash
# Registra el runner la primera vez (con RUNNER_TOKEN) y lo arranca.
# El registro se guarda en el volumen /runner-state: al recrear el contenedor no hace falta otro token.
set -euo pipefail

state=/runner-state
files=(.runner .credentials .credentials_rsaparams)
cd /home/runner

for file in "${files[@]}"; do
    if [[ -f "$state/$file" ]]; then
        cp "$state/$file" "./$file"
    fi
done

if [[ ! -f .runner ]]; then
    : "${RUNNER_URL:?Falta RUNNER_URL en config/runner.env}"
    if [[ -z "${RUNNER_TOKEN:-}" ]]; then
        echo "Falta RUNNER_TOKEN en config/runner.env: GitHub -> Settings -> Actions -> Runners -> New self-hosted runner." >&2
        exit 1
    fi
    ./config.sh --unattended --replace \
        --url "$RUNNER_URL" \
        --token "$RUNNER_TOKEN" \
        --name "${RUNNER_NAME:-devfactory-servidor}" \
        --labels "${RUNNER_LABELS:-devfactory}" \
        --runnergroup "${RUNNER_GROUP:-Default}" \
        --work _work
    for file in "${files[@]}"; do
        if [[ -f "$file" ]]; then
            cp "$file" "$state/$file"
            chmod 600 "$state/$file"
        fi
    done
    echo "Runner registrado. Ya puedes borrar RUNNER_TOKEN de config/runner.env."
fi

# Lo que ven los workflows: solo la direccion y el token de la API de DevFactory.
umask 077
printf 'DEVFACTORY_URL=%s\nDEVFACTORY_API_TOKEN=%s\n' "${DEVFACTORY_URL:-http://devfactory:8080}" "${DEVFACTORY_API_TOKEN:-}" > .env
unset RUNNER_TOKEN

exec ./run.sh
