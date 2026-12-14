---

# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>

# SPDX-License-Identifier: AGPL-3.0-or-later

## sidebar_position: 2

# Deployment

## Docker Compose (quickest path)

A working example lives at
[`docker/docker-compose.example.yaml`](https://github.com/jthoward64/shuriken/blob/main/docker/docker-compose.example.yaml):

```yaml file=<rootDir>/docker/docker-compose.example.yaml#L4-
```

Copy it, pick an [auth mode](./authentication), set the relevant env vars,
and `docker compose -f docker/docker-compose.example.yaml up -d`.

The image (`docker/Dockerfile`) is a multi-stage build ending in
`gcr.io/distroless/cc-debian12` (no shell) that holds a single compiled
executable, `/app/shuriken`, plus the UI assets and the migrations. With no
arguments the executable applies pending migrations and then serves, so
migrations apply automatically on every container start and are idempotent.
`shuriken migrate` only migrates; `shuriken serve` only serves.

To build from source instead of pulling the published image, uncomment
the `build:` block in the compose file (context `..`, dockerfile
`docker/Dockerfile`).

## Kubernetes / Helm

The chart at `helm/shuriken/` is production-oriented. Quick start:

```sh
helm install shuriken ./helm/shuriken \
  --create-namespace --namespace shuriken \
  --set config.database.url='postgresql://shuriken:secret@db:5432/shuriken' \
  --set config.auth.adminEmail='admin@example.com' \
  --set config.auth.adminPassword='changeme'
```

What it renders:

- **Deployment** - single container; with no arguments the executable
  migrates and then serves. `migrations.enabled=true` by default (`false`
  passes `serve`, skipping migrations); with `replicaCount > 1`, several pods may race to migrate on
  rollout — set `migrations.enabled=false` and run migrations
  out-of-band (or keep 1 replica) if that matters for a given schema
  change.
- **ConfigMap + Secret** — every `config.*` value becomes an env var.
  Non-sensitive values render into a ConfigMap; sensitive ones
  (`database.url`, `auth.adminPassword`, `auth.oidcClientSecret`,
  `mail.defaultPassword`, `mail.credsKey`, `mail.profilesJson`) render
  into a Secret named `<release>-shuriken-secret`. Set
  `existingSecret.name` to source these from an externally-managed
  Secret instead (keys expected as `DATABASE_URL`, `ADMIN_PASSWORD`,
  `OIDC_CLIENT_SECRET`, `EMAIL_CREDS_KEY`, etc.).
- **Service** — `ClusterIP`, port 80 → targetPort 3000. An optional
  `service.lmtp` block (disabled by default) exposes port 2400 for
  inbound iMIP.
- **ServiceMonitor** (Prometheus Operator) — disabled by default;
  requires the CRD plus `config.metrics.enabled`; scrapes `/metrics`
  every 30s.
- **Ingress** or **Gateway API HTTPRoute** — mutually exclusive, both
  disabled by default. The default Ingress rewrite keeps
  `/.well-known/{cal,card}dav` redirects working.
- **HPA / PodDisruptionBudget / NetworkPolicy** — all optional, disabled
  by default. The NetworkPolicy template is deny-by-default with
  scoped egress to Postgres (5432) and configurable CIDRs for
  SMTP/external-calendar traffic.
- **Hardening** - non-root pod (`runAsUser: 1000`, the image's user),
  read-only root filesystem, dropped capabilities, RuntimeDefault
  seccomp. A `tmp` `emptyDir` volume gives the pod a writable `/tmp`.
- **Probes** — liveness/readiness/startup all hit `/healthz`, a public,
  dependency-free 200 handled before auth/metrics/tracing.
  **Do not** point probes at `/.well-known/{cal,card}dav` — those
  301-redirect into an authenticated path, and kubelet following the
  redirect will see a 401.
- **Resources** — default requests 100m CPU / 256Mi memory, limits
  1000m CPU / 1Gi memory. On large instances (80+ users) however,
  startup can spike memory use to 1.5+GB before settling to a more
  reasonable number. Keep this in mind when setting limits on instances
  that are expected to see a larger number of users.

Every key is documented inline in `helm/shuriken/values.yaml`; consult
it directly for the full list and current defaults. Postgres is **not**
bundled — point `config.database.url` at a managed instance, the
bitnami subchart, or an operator-managed cluster.

## Compression

The server does not compress its responses; put that on the reverse proxy.
The web UI's stylesheet and scripts are the exception: they are
precompressed at build time (brotli, zstd, gzip) and served according to the
request's `Accept-Encoding`, each encoding under its own ETag.

The proxy must leave a strong `ETag` intact on anything a DAV client may
send back in `If-Match`. With Envoy's `envoy.filters.http.compressor`, set
`disable_on_etag_header: true` (with it `false`, Envoy drops the `ETag`
header from what it compresses), and list `application/xml` in
`content_type`, which Envoy's default list omits. That compresses
`PROPFIND`/`REPORT` multistatus responses, where most DAV bytes are, and
passes `GET`s that carry an ETag through uncompressed:

```yaml
- name: envoy.filters.http.compressor
  typed_config:
    "@type": type.googleapis.com/envoy.extensions.filters.http.compressor.v3.Compressor
    response_direction_config:
      common_config:
        content_type: [application/xml, text/xml, text/html, application/json]
      disable_on_etag_header: true
    compressor_library:
      name: gzip
      typed_config:
        "@type": type.googleapis.com/envoy.extensions.compression.gzip.compressor.v3.Gzip
```

If you're upgrading from an older deployment that used proxy-header auth
(`PROXY_HEADER`/`X-Remote-User`/`PROXY_AUTO_PROVISION`/`PROXY_ROLE_HEADER`),
that mode has been removed — switch to [OIDC](./authentication#oidc-web-ui-single-sign-on);
see the migration notes in `helm/shuriken/README.md`.
