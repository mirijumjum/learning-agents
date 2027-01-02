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

# env_var KEY DEFAULT: a value of .env.
env_var() {
    local value
    value=$(get_var .env "$1")
    echo "${value:-$2}"
}

data_dir() {
    env_var PATOLINK_DATA /var/lib/patolink
}

# installed NAME: whether that service was installed, now or another time.
installed() {
    [[ -f /etc/systemd/system/$1.service ]]
}

# wait_api PORT: until the API answers, for a minute.
wait_api() {
    local i
    for ((i = 0; i < 60; i++)); do
        curl -fsS --noproxy '*' --max-time 5 "http://127.0.0.1:$1/healthz" > /dev/null 2>&1 && return 0
        sleep 1
    done
    return 1
}
