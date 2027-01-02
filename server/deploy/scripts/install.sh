#!/usr/bin/env bash
# Prepares the settings and starts Patolink on this server (Ubuntu or Debian), as services of systemd.
#
#   sudo ./scripts/install.sh                     the API and HTTPS
#   sudo ./scripts/install.sh --with-runner       also the GitHub Actions runner
#   sudo ./scripts/install.sh --with-teams        also the bot of Microsoft Teams
#
# Run it again after changing the settings: it only creates what is missing and loses nothing.
source "$(dirname "$0")/common.sh"

with_runner=false
with_teams=false
for arg in "$@"; do
    case $arg in
        --with-runner) with_runner=true ;;
        --with-teams) with_teams=true ;;
        -h | --help) sed -n '2,8p' "scripts/install.sh"; exit 0 ;;
        *) die "Unknown option: $arg" ;;
    esac
done
# What was installed another time goes on.
if installed patolink-runner; then with_runner=true; fi
if installed patolink-teams; then with_teams=true; fi

programs=/opt/patolink-server
runner_home=/var/lib/patolink-runner
runner=$runner_home/actions-runner

# --- What has to be there ---------------------------------------------------------------------
[[ $EUID -eq 0 ]] || die "Run it with sudo: it creates users and services, and reads the settings with secrets."
[[ -d /run/systemd/system ]] || die "This server does not use systemd."
command -v apt-get > /dev/null || die "Only for Ubuntu and Debian: apt-get is missing."
[[ -x /usr/bin/caddy ]] && id caddy > /dev/null 2>&1 \
    || die "Caddy is missing. Install its package: https://caddyserver.com/docs/install#debian-ubuntu-raspbian"
[[ $PWD =~ ^[A-Za-z0-9_./-]+$ ]] || die "The path of this folder can only have letters, numbers and . _ - : $PWD"

step "Programs"
missing=()
for package in python3-venv fonts-dejavu-core openssl curl git; do
    dpkg-query -W -f '${Status}' "$package" 2> /dev/null | grep -q "ok installed" || missing+=("$package")
done
if ((${#missing[@]})); then
    apt-get update
    apt-get install -y --no-install-recommends "${missing[@]}"
fi
python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))' || die "Python 3.10 or later is needed: Ubuntu 22.04 or Debian 12."
python3 --version

# --- Settings ---------------------------------------------------------------------------------
step "Settings"
[[ -f .env ]] || { cp .env.example .env; echo "Created .env"; }
for name in patolink runner; do
    if [[ ! -f config/$name.env ]]; then
        install -m 600 "config/$name.env.example" "config/$name.env"
        echo "Created config/$name.env"
    fi
    chmod 600 "config/$name.env"
done

if [[ $(get_var config/patolink.env PATOLINK_API_TOKEN | tr -d '[:space:]' | wc -c) -lt 24 ]]; then
    set_var config/patolink.env PATOLINK_API_TOKEN "$(openssl rand -hex 32)"
    echo "Generated PATOLINK_API_TOKEN"
fi

data=$(data_dir)
domain=$(env_var PATOLINK_DOMAIN "")
port=$(env_var PATOLINK_PORT 8080)
teams_domain=$(env_var PATOLINK_TEAMS_DOMAIN "")
teams_port=$(env_var PATOLINK_TEAMS_PORT 8443)
[[ -n $domain ]] || die "Set PATOLINK_DOMAIN in .env"
[[ $port =~ ^[0-9]+$ && $teams_port =~ ^[0-9]+$ ]] || die "PATOLINK_PORT and PATOLINK_TEAMS_PORT of .env have to be numbers."
[[ $data =~ ^/[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+$ && $data != *..* ]] || die "PATOLINK_DATA of .env has to be a folder of its own, such as /var/lib/patolink"
[[ $data != /home/* && $data != /root/* ]] || die "PATOLINK_DATA of .env cannot be inside /home nor /root: the service cannot see them."

if $with_runner && [[ ! -f $runner/.runner ]]; then
    url=$(get_var config/runner.env RUNNER_URL)
    [[ $url == https://github.com/* && $url != *"<"* ]] || die "Set RUNNER_URL in config/runner.env (https://github.com/<org>/<repo>)."
    [[ -n $(get_var config/runner.env RUNNER_TOKEN) ]] \
        || die "Set RUNNER_TOKEN in config/runner.env (GitHub -> Settings -> Actions -> Runners -> New self-hosted runner)."
fi
if $with_teams; then
    [[ -n $teams_domain ]] || die "Set PATOLINK_TEAMS_DOMAIN in .env (the public name of the bot)."
    [[ -n $(get_var config/patolink.env PATOLINK_TEAMS_APP_ID) ]] || die "Set PATOLINK_TEAMS_APP_ID and PATOLINK_TEAMS_TENANT_ID in config/patolink.env."
    [[ -f config/teams.pem ]] || die "config/teams.pem is missing: \"patolink teams certificate\" makes it."
fi

# --- Users and folders ------------------------------------------------------------------------
step "Users and folders"
id patolink > /dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin patolink
mkdir -p "$data"
chown -R patolink:patolink "$data"
chmod 750 "$data"
install -d -m 755 /etc/patolink
echo "$data (owner patolink, the user of the API)"
if $with_teams; then
    install -o root -g patolink -m 640 config/teams.pem /etc/patolink/teams.pem
fi

# What is not up to config/patolink.env. It has no secrets. The one in use is not touched until the check passes.
new_env=$(mktemp)
building=
trap 'rm -rf "$new_env" ${building:+"$building"}' EXIT
{
    echo "# Made by install.sh from server/deploy/.env: change that one."
    echo "PATOLINK_HOST=127.0.0.1"
    echo "PATOLINK_PORT=$port"
    # Without this, the server would take the whole network for somebody of this machine, and would ask for no sign-in.
    echo "PATOLINK_BEHIND_PROXY=true"
    echo "PATOLINK_DATA_DIR=$data"
    echo "PATOLINK_DOMAIN=$domain"
    if $with_teams; then
        echo "PATOLINK_TEAMS_DOMAIN=$teams_domain"
        echo "PATOLINK_TEAMS_PORT=$teams_port"
        echo "PATOLINK_TEAMS_CERTIFICATE=/etc/patolink/teams.pem"
        echo "PATOLINK_TEAMS_LINK_URL=https://$domain"
    fi
} > "$new_env"

# --- The program ------------------------------------------------------------------------------
# Each version goes in a folder of its own, so the one that is running is not touched until the new one is checked.
step "Program"
version=$(cd .. && find src pyproject.toml README.md -type f ! -path '*/__pycache__/*' ! -path '*.egg-info/*' -print0 \
    | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)
release=$programs/releases/$version
if [[ -f $release/.complete ]]; then
    echo "Already built: $release"
else
    building=$release
    rm -rf "$release"
    (
        umask 022
        mkdir -p "$release/source"
        # A copy: building leaves files in the folder.
        cp -r ../src ../pyproject.toml ../README.md "$release/source/"
        python3 -m venv "$release"
        # [anthropic]: for Claude models on Palantir (PATOLINK_PALANTIR_API=anthropic).
        "$release/bin/pip" install --quiet --no-cache-dir --disable-pip-version-check "$release/source[anthropic]"
        "$release/bin/patolink" --help > /dev/null
        rm -rf "$release/source"
        touch "$release/.complete"
    )
    building=
    echo "$release"
fi

step "Check the settings"
# As the service will run: with its user and its settings.
systemd-run --quiet --pipe --wait --collect \
    -p User=patolink -p Group=patolink -p PrivateTmp=yes -p NoNewPrivileges=yes -p ProtectSystem=strict -p "ReadWritePaths=$data" \
    -p "EnvironmentFile=$PWD/config/patolink.env" -p "EnvironmentFile=$new_env" -p "Environment=HOME=/tmp PYTHONDONTWRITEBYTECODE=1" \
    "$release/bin/patolink" check \
    || die "Nothing was restarted: if a version was running, it goes on. Fix config/patolink.env and run this script again."

# --- The runner -------------------------------------------------------------------------------
if $with_runner; then
    step "GitHub Actions runner"
    id patolink-runner > /dev/null 2>&1 \
        || useradd --system --user-group --create-home --home-dir "$runner_home" --shell /usr/sbin/nologin patolink-runner
    install -d -o patolink-runner -g patolink-runner -m 700 "$runner_home"
    if [[ ! -f $runner/.complete ]]; then
        case $(uname -m) in
            x86_64) arch=x64 ;;
            aarch64) arch=arm64 ;;
            *) die "There is no runner for $(uname -m)." ;;
        esac
        releases=https://github.com/actions/runner/releases
        wanted=$(get_var config/runner.env RUNNER_VERSION)
        if [[ -z $wanted ]]; then
            wanted=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$releases/latest")
            wanted=${wanted##*/v}
        fi
        [[ $wanted =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "RUNNER_VERSION is not a version such as 2.330.0: $wanted"
        rm -rf "$runner"
        mkdir -p "$runner"
        curl -fsSL "$releases/download/v$wanted/actions-runner-linux-$arch-$wanted.tar.gz" | tar -xz -C "$runner" --no-same-owner
        # While the folder is still of root: afterwards the runner can change what is in it.
        "$runner/bin/installdependencies.sh"
        touch "$runner/.complete"
        chown -R patolink-runner:patolink-runner "$runner"
        echo "Runner $wanted"
    fi
    install -m 755 github/patolink_action.py /usr/local/bin/patolink-action
    if [[ ! -f $runner/.runner ]]; then
        # The token goes in the environment: the arguments of a program can be seen by any user.
        ACTIONS_RUNNER_INPUT_TOKEN=$(get_var config/runner.env RUNNER_TOKEN)
        export ACTIONS_RUNNER_INPUT_TOKEN
        name=$(get_var config/runner.env RUNNER_NAME)
        labels=$(get_var config/runner.env RUNNER_LABELS)
        group=$(get_var config/runner.env RUNNER_GROUP)
        (
            cd "$runner"
            HOME=$runner_home runuser -u patolink-runner -- ./config.sh --unattended --replace --url "$url" \
                --name "${name:-patolink-server}" --labels "${labels:-patolink}" --runnergroup "${group:-Default}" --work _work
        )
        unset ACTIONS_RUNNER_INPUT_TOKEN
        echo "Runner registered. You can delete RUNNER_TOKEN from config/runner.env now."
    fi
    # What the workflows see: only the address and the token of Patolink's API.
    runner_env=$(printf 'PATOLINK_URL=%s\nPATOLINK_API_TOKEN=%s' "http://127.0.0.1:$port" "$(get_var config/patolink.env PATOLINK_API_TOKEN)")
    runner_changed=false
    if [[ $(runuser -u patolink-runner -- cat "$runner/.env" 2> /dev/null) != "$runner_env" ]]; then
        # As its user: in a folder that the workflows can change, root could be led to write somewhere else.
        printf '%s\n' "$runner_env" | runuser -u patolink-runner -- sh -c 'umask 077; rm -f "$1"; cat > "$1"' sh "$runner/.env"
        runner_changed=true
    fi
fi

# --- The services -----------------------------------------------------------------------------
step "Start"
services=(patolink patolink-caddy)
if $with_teams; then services+=(patolink-teams); fi
if $with_runner; then services+=(patolink-runner); fi

# The package of Caddy starts one of its own, with a sample page, on the port that is needed here.
if systemctl is-active --quiet caddy || systemctl is-enabled --quiet caddy 2> /dev/null; then
    changed=$(dpkg --verify caddy 2> /dev/null || true)
    if [[ $changed == */etc/caddy/Caddyfile* ]]; then
        die "The service \"caddy\" of this server has settings of its own (/etc/caddy/Caddyfile). Patolink needs ports 80 and 443: move it, or stop it with: systemctl disable --now caddy"
    fi
    systemctl disable --now caddy
    echo "Stopped the sample page of Caddy."
fi

install -m 644 "$new_env" /etc/patolink/server.env
install -m 644 config/Caddyfile config/Caddyfile.teams /etc/patolink/
for service in "${services[@]}"; do
    sed -e "s|@DEPLOY@|$PWD|g" -e "s|@DATA@|$data|g" "systemd/$service.service" > "/etc/systemd/system/$service.service"
done
ln -sfn "$release" "$programs/current"
touch "$release"
systemctl daemon-reload
systemctl enable --quiet "${services[@]}"
systemctl restart patolink
wait_api "$port" || die "The API does not answer: journalctl -u patolink -n 50"
systemctl restart patolink-caddy
if $with_teams; then systemctl restart patolink-teams; fi
# A runner that is working is not interrupted without need.
if $with_runner; then
    if $runner_changed; then systemctl restart patolink-runner; else systemctl start patolink-runner; fi
fi

# The one in use and the one before it.
# shellcheck disable=SC2012 # names without spaces
ls -1dt "$programs"/releases/* | tail -n +3 | xargs -r rm -rf

scripts/status.sh

mode=$(get_var config/patolink.env PATOLINK_MODE)
cat <<MSG

Done, in ${mode:-demo} mode. Next steps:
  1. To use real models: fill in config/patolink.env, set PATOLINK_MODE=palantir or local, and run this again.
  2. Internal DNS: ${domain} -> the IP address of this server.
  3. Certificate of Caddy's authority for the PCs (with "tls internal"):
       /var/lib/patolink-caddy/caddy/pki/authorities/local/root.crt
  4. In VS Code: Patogramer panel -> https://${domain} -> Connect -> sign in with the company account.
  5. Daily backup: sudo ./scripts/backup.sh (in cron, for example).
MSG
