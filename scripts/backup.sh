#!/bin/sh
set -eu
dir=${1:-$HOME/.parley-backups}
mkdir -p "$dir"
chmod 700 "$dir"
out="$dir/parley-$(date +%Y%m%d-%H%M).tar.gz"
fly ssh console -a parley-relay --machine "$(fly machines list -a parley-relay --json | jq -r '.[] | select(.config.metadata.fly_process_group == "main") | .id')" -C "tar czf - -C /data ." > "$out"
chmod 600 "$out"
tar tzf "$out" > /dev/null
ls -t "$dir"/parley-*.tar.gz | tail -n +15 | xargs rm -f
echo "$out"
