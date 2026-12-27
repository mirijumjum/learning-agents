#!/usr/bin/env bash
# Prepara la configuracion y arranca DevFactory en este servidor (Ubuntu o Debian con Docker).
#
#   sudo ./scripts/install.sh                     la API y HTTPS, con modelos de Palantir Foundry
#   sudo ./scripts/install.sh --vllm              lo mismo, con modelos propios en vLLM (solo la primera vez)
#   sudo ./scripts/install.sh --with-runner       ademas, el runner de GitHub Actions
#   sudo ./scripts/install.sh --with-sandbox      ademas, ejecutar las pruebas de las tareas completas
#
# Se puede ejecutar otra vez sin perder nada: solo crea lo que falta.
source "$(dirname "$0")/common.sh"

template=devfactory
with_runner=false
with_sandbox=false
for arg in "$@"; do
    case $arg in
        --vllm) template=devfactory-vllm ;;
        --with-runner) with_runner=true ;;
        --with-sandbox) with_sandbox=true ;;
        -h | --help) sed -n '2,10p' "$0"; exit 0 ;;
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
        example=$name
        [[ $name != devfactory ]] || example=$template
        install -m 600 "config/$example.env.example" "config/$name.env"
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

provider=$(get_var config/devfactory.env DEVFACTORY_PROVIDER)
if [[ $template == devfactory-vllm && $provider != vllm ]]; then
    die "config/devfactory.env ya existe y no es para vLLM: borralo (guarda antes lo que necesites) o pon DEVFACTORY_PROVIDER=vllm."
fi
if grep -qE '^[^#]*(<empresa>|<modelo|<servidor-vllm>)' config/devfactory.env; then
    die "Rellena config/devfactory.env (direccion de Foundry o de vLLM y los modelos) y vuelve a ejecutar."
fi
if [[ $provider == vllm && $(get_var config/devfactory.env DEVFACTORY_VLLM_URL) =~ //(localhost|127\.) ]]; then
    die "Dentro de Docker, localhost no es esta maquina: pon DEVFACTORY_VLLM_URL=http://host.docker.internal:8000/v1."
fi
auth=$(get_var config/devfactory.env DEVFACTORY_FOUNDRY_AUTH)
if [[ $provider == foundry && ${auth:-service} != user && -z $(get_var config/devfactory.env FOUNDRY_CLIENT_ID) && -z $(get_var config/devfactory.env FOUNDRY_TOKEN) ]]; then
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
  4. Sin Foundry (DEVFACTORY_FOUNDRY_AUTH=service), cada desarrollador guarda en la extension el
     DEVFACTORY_API_TOKEN de config/devfactory.env.
  5. Copia de seguridad diaria: sudo ./scripts/backup.sh (por ejemplo, en cron).
MSG
