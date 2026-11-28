#!/bin/sh
# Assembles ./build from the two repos beside each other and runs fly deploy; --no-deploy only assembles.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cloud=$(cd "$here/../.." && pwd)
parley=$(cd "$cloud/../parley" && pwd)
out="$cloud/build"
rm -rf "$out"
mkdir -p "$out"
for repo in "$parley" "$cloud"; do
  name=$(basename "$repo")
  mkdir -p "$out/$name"
  (cd "$repo" && git ls-files -z | xargs -0 -I{} sh -c 'mkdir -p "$0/$(dirname "{}")" && cp "{}" "$0/{}"' "$out/$name")
done
cp "$here/Dockerfile" "$here/fly.toml" "$here/start.sh" "$here/Caddyfile.main" "$here/Caddyfile.edge" "$out/"
echo "assembled $out"
[ "${1:-}" = "--no-deploy" ] && exit 0
cd "$out" && fly deploy
