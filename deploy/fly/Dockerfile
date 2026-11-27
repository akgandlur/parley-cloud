# Built from source: ./parley is the open repo, ./parley-cloud the cloud app.
FROM oven/bun:1.4.4 AS build
WORKDIR /build
COPY parley/package.json parley/bun.lock parley/
RUN cd parley && bun install --frozen-lockfile
COPY parley-cloud/package.json parley-cloud/bun.lock parley-cloud/
RUN cd parley-cloud && bun install --frozen-lockfile
COPY parley parley
COPY parley-cloud parley-cloud
RUN cd parley && bun build src/cli.ts --compile --outfile /out/parley
RUN cd parley-cloud && bun build src/server.ts --compile --production --outfile /out/parley-cloud

FROM caddy:2.8.4 AS caddy
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY --from=build /out/parley /out/parley-cloud /app/
COPY start.sh Caddyfile.main Caddyfile.edge /app/
