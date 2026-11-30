FROM oven/bun:1 AS base
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# gen:all regenerates public/ from the generators in scripts/ and src/copy/,
# which still carry upstream's Google Analytics tag and nutrition-mcp.com
# domain -- depersonalize only rewrites the OUTPUT. Running it locally is
# therefore not enough: this build step would put the tracking straight back.
# Chained here so the image can never serve upstream's analytics.
ARG SITE_DOMAIN=""
ARG CONTACT_EMAIL=""
RUN export SITE_DOMAIN="$SITE_DOMAIN" CONTACT_EMAIL="$CONTACT_EMAIL" \
    && bun run gen:all && bun run depersonalize
USER bun
EXPOSE 8080
# --smol runs Bun's GC more aggressively and grows the heap more slowly,
# keeping RSS low on the 512MB instance. The memory "climb" is GC sawtooth,
# not a leak (the heap is reclaimed without a restart); --smol lowers the
# sawtooth peaks to reduce OOM risk under bursts. CPU sits at ~2-5%, so the
# extra GC work is effectively free for this workload.
CMD ["bun", "--smol", "src/index.ts"]
