#!/usr/bin/env bash
# Registers the runner the first time (with RUNNER_TOKEN) and starts it.
# The registration is kept in the /runner-state volume: a new container needs no other token.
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
    : "${RUNNER_URL:?RUNNER_URL is missing in config/runner.env}"
    if [[ -z "${RUNNER_TOKEN:-}" ]]; then
        echo "RUNNER_TOKEN is missing in config/runner.env: GitHub -> Settings -> Actions -> Runners -> New self-hosted runner." >&2
        exit 1
    fi
    ./config.sh --unattended --replace \
        --url "$RUNNER_URL" \
        --token "$RUNNER_TOKEN" \
        --name "${RUNNER_NAME:-devfactory-server}" \
        --labels "${RUNNER_LABELS:-devfactory}" \
        --runnergroup "${RUNNER_GROUP:-Default}" \
        --work _work
    for file in "${files[@]}"; do
        if [[ -f "$file" ]]; then
            cp "$file" "$state/$file"
            chmod 600 "$state/$file"
        fi
    done
    echo "Runner registered. You can delete RUNNER_TOKEN from config/runner.env now."
fi

# What the workflows see: only the address and the token of DevFactory's API.
umask 077
printf 'DEVFACTORY_URL=%s\nDEVFACTORY_API_TOKEN=%s\n' "${DEVFACTORY_URL:-http://devfactory:8080}" "${DEVFACTORY_API_TOKEN:-}" > .env
unset RUNNER_TOKEN

exec ./run.sh
