# Funciones comunes de los scripts (se cargan con "source").
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

die() {
    echo "ERROR: $*" >&2
    exit 1
}

step() {
    echo
    echo "==> $*"
}

# get_var FICHERO CLAVE: el valor de CLAVE=... (vacio si no esta).
get_var() {
    { grep -E "^$2=" "$1" 2>/dev/null || true; } | tail -n 1 | cut -d= -f2-
}

# set_var FICHERO CLAVE VALOR: cambia la linea CLAVE=... o la anade. Conserva los permisos del fichero.
set_var() {
    local file=$1 key=$2 value=$3 tmp
    tmp=$(mktemp)
    awk -v key="$key" -v value="$value" '
        index($0, key "=") == 1 { print key "=" value; done = 1; next }
        { print }
        END { if (!done) print key "=" value }
    ' "$file" > "$tmp"
    cat "$tmp" > "$file"
    rm -f "$tmp"
}

data_dir() {
    local dir
    dir=$(get_var .env DEVFACTORY_DATA)
    echo "${dir:-/var/lib/devfactory}"
}
