# Functions shared by the scripts (loaded with "source").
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

# get_var FILE KEY: the value of KEY=... (empty if it is not there).
get_var() {
    { grep -E "^$2=" "$1" 2>/dev/null || true; } | tail -n 1 | cut -d= -f2-
}

# set_var FILE KEY VALUE: changes the line KEY=... or adds it. Keeps the file's permissions.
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

# add_compose_file FILE: uses it as well, whatever others there are.
add_compose_file() {
    local files
    files=$(get_var .env COMPOSE_FILE)
    files=${files:-compose.yaml}
    [[ :$files: == *:$1:* ]] || files="$files:$1"
    set_var .env COMPOSE_FILE "$files"
}

# drop_compose_file FILE: no longer uses it. Compose does not start if one of them is missing.
drop_compose_file() {
    local files
    files=:$(get_var .env COMPOSE_FILE):
    [[ $files == *:$1:* ]] || return 0
    files=${files/:$1:/:}
    files=${files#:}
    set_var .env COMPOSE_FILE "${files%:}"
}

data_dir() {
    local dir
    dir=$(get_var .env PATOLINK_DATA)
    echo "${dir:-/var/lib/patolink}"
}
