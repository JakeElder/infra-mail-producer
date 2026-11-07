FROM oven/bun:1.4.3
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    --mount=type=secret,id=npm_gitea_read_token \
    NPM_GITEA_READ_TOKEN="$(cat /run/secrets/npm_gitea_read_token)" bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
USER nobody
EXPOSE 8080
ENV NODE_ENV=production PORT=8080
# run from source: otel instrumentation patches modules at load time and a
# --compile binary would silently drop them (oven-sh/bun#30669)
CMD ["bun", "--preload", "./src/instrument.ts", "src/index.ts"]
