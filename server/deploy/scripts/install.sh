#!/usr/bin/env bash
# Prepares the settings and starts DevFactory on this server (Ubuntu or Debian with Docker).
#
#   sudo ./scripts/install.sh                     the API and HTTPS
#   sudo ./scripts/install.sh --with-runner       also the GitHub Actions runner
#   sudo ./scripts/install.sh --with-sandbox      also run the tests of full tasks
#   sudo ./scripts/install.sh --with-teams        also the bot of Microsoft Teams
#
# Run it again after changing the settings: it only creates what is missing and loses nothing.
source "$(dirname "$0")/common.sh"

with_runner=false
with_sandbox=false
with_teams=false
for arg in "$@"; do
    case $arg in
        --with-runner) with_runner=true ;;
        --with-sandbox) with_sandbox=true ;;
        --with-teams) with_teams=true ;;
        -h | --help) sed -n '2,9p' "$0"; exit 0 ;;
        *) die "Unknown option: $arg" ;;
    esac
done

[[ $EUID -eq 0 ]] || die "Run it with sudo: it creates the data folder and reads the settings with secrets."
command -v docker > /dev/null || die "Docker Engine is missing: https://docs.docker.com/engine/install/"
docker compose version > /dev/null 2>&1 || die "The docker compose plugin is missing (package docker-compose-plugin)."
command -v openssl > /dev/null || die "openssl is missing."

step "Settings"
[[ -f .env ]] || { cp .env.example .env; echo "Created .env"; }
for name in devfactory runner; do
    if [[ ! -f config/$name.env ]]; then
        install -m 600 "config/$name.env.example" "config/$name.env"
        echo "Created config/$name.env"
    fi
    chmod 600 "config/$name.env"
done

if [[ $(get_var config/devfactory.env DEVFACTORY_API_TOKEN | tr -d '[:space:]' | wc -c) -lt 24 ]]; then
    set_var config/devfactory.env DEVFACTORY_API_TOKEN "$(openssl rand -hex 32)"
    echo "Generated DEVFACTORY_API_TOKEN"
fi
# The runner gets only the API token, never the rest of config/devfactory.env.
set_var config/runner.env DEVFACTORY_API_TOKEN "$(get_var config/devfactory.env DEVFACTORY_API_TOKEN)"

step "Data folder"
data=$(data_dir)
mkdir -p "$data"
chown 10001:10001 "$data"
chmod 750 "$data"
echo "$data (owner uid 10001, the user of the API and the sandbox)"

if $with_runner; then
    step "GitHub Actions runner"
    url=$(get_var config/runner.env RUNNER_URL)
    [[ $url == https://github.com/* && $url != *"<"* ]] || die "Set RUNNER_URL in config/runner.env (https://github.com/<org>/<repo>)."
    if [[ -z $(get_var config/runner.env RUNNER_TOKEN) ]] && ! docker volume inspect devfactory_runner-state > /dev/null 2>&1; then
        die "Set RUNNER_TOKEN in config/runner.env (GitHub -> Settings -> Actions -> Runners -> New self-hosted runner)."
    fi
    profiles=$(get_var .env COMPOSE_PROFILES)
    [[ ,$profiles, == *,runner,* ]] || set_var .env COMPOSE_PROFILES "${profiles:+$profiles,}runner"
fi

if $with_sandbox; then
    step "Docker sandbox"
    echo "WARNING: the API will have access to the Docker socket (the same as root). See compose.sandbox.yaml."
    set_var .env DOCKER_GID "$(getent group docker | cut -d: -f3)"
    add_compose_file compose.sandbox.yaml
    docker compose --profile build build sandbox-image
fi

if $with_teams; then
    step "Microsoft Teams"
    [[ -n $(get_var .env DEVFACTORY_TEAMS_DOMAIN) ]] || die "Set DEVFACTORY_TEAMS_DOMAIN in .env (the public name of the bot)."
    [[ -n $(get_var config/devfactory.env DEVFACTORY_TEAMS_APP_ID) ]] || die "Set DEVFACTORY_TEAMS_APP_ID and DEVFACTORY_TEAMS_TENANT_ID in config/devfactory.env."
    # A file that is missing would be mounted as a folder.
    [[ -f config/teams.pem ]] || die "config/teams.pem is missing: \"devfactory teams certificate\" makes it."
    add_compose_file compose.teams.yaml
fi
# Only for the user of the API.
[[ ! -f config/teams.pem ]] || { chown 10001:10001 config/teams.pem; chmod 400 config/teams.pem; }

step "Build"
docker compose build

step "Check the settings"
docker compose run --rm --no-deps devfactory check || die "Fix config/devfactory.env and run this script again."

step "Start"
docker compose up -d --wait

"$(dirname "$0")/status.sh"

mode=$(get_var config/devfactory.env DEVFACTORY_MODE)
domain=$(get_var .env DEVFACTORY_DOMAIN)
cat <<MSG

Done, in ${mode:-demo} mode. Next steps:
  1. To use real models: fill in config/devfactory.env, set DEVFACTORY_MODE=palantir or local, and run this again.
  2. Internal DNS: ${domain} -> the IP address of this server.
  3. Certificate of Caddy's authority for the PCs (with "tls internal"):
       docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./devfactory-ca.crt
  4. In VS Code: Patogramer panel -> https://${domain} -> Connect -> sign in with the company account.
  5. Daily backup: sudo ./scripts/backup.sh (in cron, for example).
MSG
