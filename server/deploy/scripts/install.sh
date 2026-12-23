#!/usr/bin/env bash
# Prepara la configuracion y arranca DevFactory en este servidor (Ubuntu o Debian con Docker).
#
#   sudo ./scripts/install.sh                     la API y HTTPS
#   sudo ./scripts/install.sh --with-runner       ademas, el runner de GitHub Actions
#   sudo ./scripts/install.sh --with-sandbox      ademas, ejecutar las pruebas de las tareas completas
#
# Se puede ejecutar otra vez sin perder nada: solo crea lo que falta.
source "$(dirname "$0")/common.sh"

with_runner=false
with_sandbox=false
for arg in "$@"; do
    case $arg in
        --with-runner) with_runner=true ;;
        --with-sandbox) with_sandbox=true ;;
        -h | --help) sed -n '2,9p' "$0"; exit 0 ;;
        *) die "Opcion desconocida: $arg" ;;
    esac
done

[[ $EUID -eq 0 ]] || die "Ejecutalo con sudo: crea la carpeta de datos y lee la configuracion con secretos."
command -v docker > /dev/null || die "Falta Docker Engine: https://docs.docker.com/engine/install/"
docker compose version > /dev/null 2>&1 || die "Falta el plugin docker compose (paquete docker-compose-plugin)."
command -v openssl > /dev/null || die "Falta openssl."

step "Configuracion"
[[ -f .env ]] || { cp .env.example .env; echo "Creado .env"; }
for name in devfactory runner; do
    if [[ ! -f config/$name.env ]]; then
        install -m 600 "config/$name.env.example" "config/$name.env"
        echo "Creado config/$name.env"
    fi
    chmod 600 "config/$name.env"
done

if [[ $(get_var config/devfactory.env DEVFACTORY_API_TOKEN | tr -d '[:space:]' | wc -c) -lt 24 ]]; then
    set_var config/devfactory.env DEVFACTORY_API_TOKEN "$(openssl rand -hex 32)"
    echo "Generado DEVFACTORY_API_TOKEN"
fi
# El runner recibe solo el token de la API, nunca el resto de config/devfactory.env.
set_var config/runner.env DEVFACTORY_API_TOKEN "$(get_var config/devfactory.env DEVFACTORY_API_TOKEN)"

if grep -qE '<empresa>|<modelo' config/devfactory.env; then
    die "Rellena config/devfactory.env (direccion de Foundry y RID de los modelos) y vuelve a ejecutar."
fi
auth=$(get_var config/devfactory.env DEVFACTORY_FOUNDRY_AUTH)
if [[ ${auth:-service} != user && -z $(get_var config/devfactory.env FOUNDRY_CLIENT_ID) && -z $(get_var config/devfactory.env FOUNDRY_TOKEN) ]]; then
    die "Con DEVFACTORY_FOUNDRY_AUTH=${auth:-service} el servidor necesita FOUNDRY_CLIENT_ID y FOUNDRY_CLIENT_SECRET en config/devfactory.env (o usa user)."
fi
if [[ ${auth:-service} != service && -z $(get_var config/devfactory.env DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID) ]]; then
    echo "AVISO: falta DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID: los desarrolladores no podran iniciar sesion en Foundry desde el IDE."
fi

step "Carpeta de datos"
data=$(data_dir)
mkdir -p "$data"
chown 10001:10001 "$data"
chmod 750 "$data"
echo "$data (propietario uid 10001, el usuario de la API y del sandbox)"

profiles=$(get_var .env COMPOSE_PROFILES)
if $with_runner; then
    step "Runner de GitHub Actions"
    [[ ${auth:-service} != user ]] || die "El runner no puede iniciar sesion en Foundry: pon DEVFACTORY_FOUNDRY_AUTH=mixed, FOUNDRY_CLIENT_ID y FOUNDRY_CLIENT_SECRET en config/devfactory.env."
    url=$(get_var config/runner.env RUNNER_URL)
    [[ $url == https://github.com/* && $url != *"<"* ]] || die "Pon RUNNER_URL en config/runner.env (https://github.com/<org>/<repo>)."
    if [[ -z $(get_var config/runner.env RUNNER_TOKEN) ]] && ! docker volume inspect devfactory_runner-state > /dev/null 2>&1; then
        die "Pon RUNNER_TOKEN en config/runner.env (GitHub -> Settings -> Actions -> Runners -> New self-hosted runner)."
    fi
    [[ ,$profiles, == *,runner,* ]] || set_var .env COMPOSE_PROFILES "${profiles:+$profiles,}runner"
fi

if $with_sandbox; then
    step "Sandbox de Docker"
    echo "AVISO: la API tendra acceso al socket de Docker (equivale a root). Ver compose.sandbox.yaml."
    set_var .env DOCKER_GID "$(getent group docker | cut -d: -f3)"
    set_var .env COMPOSE_FILE compose.yaml:compose.sandbox.yaml
    docker compose --profile build build sandbox-image
fi

step "Construir y arrancar"
docker compose build
docker compose up -d --wait

"$(dirname "$0")/status.sh"

domain=$(get_var .env DEVFACTORY_DOMAIN)
cat <<MSG

Listo. Siguientes pasos:
  1. DNS interno: ${domain} -> la IP de este servidor.
  2. Certificado de la CA de Caddy para los PC (si usas "tls internal"):
       docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./devfactory-ca.crt
  3. En VS Code o Visual Studio: panel de DevFactory -> https://${domain} -> Conectar.
  4. Copia de seguridad diaria: sudo ./scripts/backup.sh (por ejemplo, en cron).
MSG
