#!/bin/sh

set -eu

ssh_target=${LUYPAGE_SUBSCRIPTION_SSH_TARGET:-main-vps}

ssh -T "$ssh_target" 'sh -s' -- \
    "${LUYPAGE_SUB_STORE_API:-http://127.0.0.1:3000/api}" \
    "${LUYPAGE_SUB_STORE_CONTAINER:-sub-store}" <<'EOF'
set -eu

api=$1
container=$2

request() {
    docker exec "$container" curl -fs --max-time 20 "$api/$1"
}

request subs |
    jq -r '.data[] | [.name, (.name | @uri)] | @tsv' |
    while IFS="$(printf '\t')" read -r name encoded; do
        data=$(request "sub/flow/$encoded") || {
            printf '%s | 无法获取流量\n' "$name"
            continue
        }

        if ! printf '%s' "$data" | jq -e '.data.total > 0' >/dev/null 2>&1; then
            printf '%s | 无法获取流量\n' "$name"
            continue
        fi

        printf '%s' "$data" |
            jq -r '.data | [.total, (.usage.upload + .usage.download)] | @tsv' |
            awk -v name="$name" '{
                total = $1 / 1073741824
                used = $2 / 1073741824
                left = total - used
                if (left < 0) left = 0
                printf "%s | 剩余 %.2f / %.2f GiB (%.1f%%)\n",
                    name, left, total, left / total * 100
            }'
    done
EOF
