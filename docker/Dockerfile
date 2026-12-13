# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

FROM docker.io/library/node:26-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM docker.io/oven/bun:canary AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The server reads the compiled stylesheet and browser scripts from disk; it
# never compiles them itself, and the runtime root filesystem is read-only.
RUN bun run ui:assets
# One self-contained executable with the runtime and the server's bytecode
RUN bun run build
# The favicons are symlinks into assets/; dereference them so the copy stands alone
RUN mkdir -p /out && cp -rL src/http/ui/static /out/static \
	&& cp -r src/db/drizzle/migrations /out/migrations

# Distroless with glibc, which the executable links against; no shell
FROM gcr.io/distroless/cc-debian12
WORKDIR /app
COPY --from=build /app/dist/shuriken /app/shuriken
COPY --from=build /out/static /app/static
COPY --from=build /out/migrations /app/migrations

# A compiled executable has no source tree to resolve these against
ENV UI_ASSET_ROOT=/app/static
ENV MIGRATIONS_DIR=/app/migrations

USER 1000:1000
EXPOSE 3000

# With no command the server applies pending migrations, then serves
ENTRYPOINT ["/app/shuriken"]
