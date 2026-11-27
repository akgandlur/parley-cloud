#!/bin/bash
# start.sh main: the cloud, a relay and Caddy, on the machine with the volume.
# start.sh edge: a relay and Caddy; the website's requests go on to main.
set -euo pipefail
role=${1:?say which role this machine has: main or edge}
: "${PARLEY_RELAY_ISSUERS:?set the PARLEY_RELAY_ISSUERS secret to the issuer key of the cloud}"
export PARLEY_RELAY_PEER_SELF=$FLY_PRIVATE_IP

if [ "$role" = main ]; then
  mkdir -p /data
  /app/parley-cloud &
  for _ in $(seq 50); do [ -s /data/issuer.json ] && break; sleep 0.2; done
  key=$(tr -d '\n ' < /data/issuer.json | sed -n 's/.*"publicKey":"\([^"]*\)".*/\1/p')
  # Every relay admits names by this key, and the edge machines cannot read the volume.
  if [ "$key" != "$PARLEY_RELAY_ISSUERS" ]; then
    echo "the cloud's issuer key is $key, but PARLEY_RELAY_ISSUERS is set to another: fly secrets set PARLEY_RELAY_ISSUERS=$key" >&2
    exit 1
  fi
  export PARLEY_RELAY_TALKS=/data/talks.json
fi

/app/parley relay --port 8787 --host 127.0.0.1 &
caddy run --config "/app/Caddyfile.$role" --adapter caddyfile &
wait -n
echo "a process exited, so the machine stops" >&2
exit 1
