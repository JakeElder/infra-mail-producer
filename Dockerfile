FROM oven/bun:1.4.3 AS build
WORKDIR /src
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN bun build src/index.ts --compile --target=bun-linux-x64 --minify --outfile=mailer

# Runtime carries only the compiled binary - no bun, no node_modules
FROM debian:trixie-slim
WORKDIR /app
COPY --from=build /src/mailer ./mailer
USER nobody
EXPOSE 8080
ENV NODE_ENV=production PORT=8080
CMD ["./mailer"]
