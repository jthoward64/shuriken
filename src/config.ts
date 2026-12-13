// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Config,
	ConfigProvider,
	Context,
	Effect,
	Layer,
	LogLevel,
	Option,
	Redacted,
	References,
	Schema,
} from "effect";

// ---------------------------------------------------------------------------
// Application configuration — all env vars read through Effect's Config API.
// `bun run` loads .env into the environment before the program starts; under
// Node, `start:node` passes it with `--env-file-if-exists`.
//
// AppConfigService is the single source of truth for runtime configuration.
// All services that need configuration must depend on this service rather
// than reading env vars directly. No code outside this file should call
// Config.string/integer/etc. for application config.
//
// Config keys are written in camelCase here; ConfigProvider.constantCase
// maps them to SCREAMING_SNAKE_CASE env vars automatically (e.g. "databaseUrl"
// resolves DATABASE_URL). The constantCase provider is baked into
// AppConfigService so it applies in all contexts including tests.
// ---------------------------------------------------------------------------

// JSON-valued env vars: malformed text decodes to None so boot never fails on it
const decodeJsonValue = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Unknown),
);

const DEFAULT_PORT = 3000;

const ServerConfig = Config.all({
	port: Config.Int("port").pipe(Config.withDefault(DEFAULT_PORT)),
	host: Config.String("host").pipe(Config.withDefault("::")),
});

const DEFAULT_METRICS_PORT = 9464;

const MetricsConfig = Config.all({
	/**
	 * Exposes the Prometheus `/metrics` endpoint on a dedicated listener
	 * (`metricsPort`). Kept off the main HTTP port so the endpoint is never
	 * reachable through a public ingress; scrape it in-cluster instead.
	 * Defaults to enabled.
	 */
	enabled: Config.Boolean("metricsEnabled").pipe(Config.withDefault(true)),
	/**
	 * Port for the metrics listener. 9464 is the OpenTelemetry/Prometheus
	 * exporter convention. Bound to the same host as the main server.
	 */
	port: Config.Int("metricsPort").pipe(
		Config.withDefault(DEFAULT_METRICS_PORT),
	),
});

const DatabaseConfig = Config.all({
	url: Config.Redacted("databaseUrl"),
	/** Gives every query a `db.*` span with its SQL and logs it at debug level */
	queryTracing: Config.Boolean("dbQueryTracing").pipe(
		Config.withDefault(false),
	),
	/** Directory of drizzle migrations; a compiled binary has no source tree to find them in */
	migrationsDir: Config.String("migrationsDir").pipe(Config.option),
});

const TracingConfig = Config.all({
	/** Opens a span and records a stack frame for every `traced` function call */
	spans: Config.Boolean("traceSpans").pipe(Config.withDefault(false)),
});

const DEFAULT_SESSION_TTL_DAYS = 7;
const DEFAULT_AUTH_RATE_LIMIT_MAX_ATTEMPTS = 10;
const DEFAULT_AUTH_RATE_LIMIT_WINDOW_S = 60;

/**
 * Parse OIDC_ROLE_MAP — a JSON object mapping IdP group/role names to app roles
 * (e.g. `{"shuriken-admins":"super_admin","staff":"admin"}`). Malformed input
 * yields an empty map (role sync stays off) rather than failing boot.
 */
const decodeOidcRoleMap = (raw: string): ReadonlyMap<string, string> =>
	new Map(
		Option.match(decodeJsonValue(raw), {
			onNone: () => [],
			onSome: roleMapEntries,
		}),
	);

// String-valued properties of a decoded JSON object; anything else maps to none
const roleMapEntries = (parsed: unknown): ReadonlyArray<[string, string]> =>
	typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
		? Object.entries(parsed).filter(
				(entry): entry is [string, string] => typeof entry[1] === "string",
			)
		: [];

const AuthConfig = Config.all({
	/**
	 * Auto-login email. When set, all requests are authenticated as this user
	 * without credential checks. Use for development or single-user self-hosted
	 * setups. Takes precedence over both proxy and basic auth.
	 *
	 * A present-but-blank value (`AUTO_LOGIN=`, as opposed to unset) normalizes
	 * to `None` here — the single place this env var is read — so every
	 * consumer sees a consistent "unset" state. Without this, `Option.some("")`
	 * would reach `resolveAutoLoginPrincipal` (auth/layers/single-user.ts),
	 * which looks up `email = ""`, finds nothing, and falls back to the first
	 * user in the database: a full auth bypass on any deployment that blanks
	 * rather than removes the variable.
	 */
	autoLogin: Config.String("autoLogin").pipe(
		Config.option,
		Config.map(
			Option.flatMap((v) => (v === "" ? Option.none() : Option.some(v))),
		),
	),

	/**
	 * Comma-separated list of trusted proxy IPs, or "*" to trust all.
	 * Requests from untrusted IPs have their `X-Forwarded-*` headers (public
	 * scheme/host reconstruction) and SMTP credential override headers ignored.
	 */
	trustedProxies: Config.String("trustedProxies").pipe(Config.withDefault("*")),

	/**
	 * Header a trusted reverse proxy names the authenticated user in (e.g.
	 * `X-Remote-User`, as OpenCloud's proxy sends to Radicale). Off when unset.
	 * Honoured only from TRUSTED_PROXIES, and never while that is "*": anyone
	 * could otherwise name any user.
	 */
	remoteUserHeader: Config.String("remoteUserHeader").pipe(
		Config.option,
		Config.map(
			Option.flatMap((v) =>
				v.trim() === "" ? Option.none() : Option.some(v.trim()),
			),
		),
	),

	/** Create a user the first time a trusted proxy names one that does not exist yet */
	remoteUserAutoProvision: Config.Boolean("remoteUserAutoProvision").pipe(
		Config.withDefault(false),
	),

	/** Domain of the email address given to an auto-provisioned remote user, whose proxy supplies no email */
	remoteUserEmailDomain: Config.String("remoteUserEmailDomain").pipe(
		Config.withDefault("remote-user.invalid"),
	),

	/**
	 * HTTP Basic Authentication toggle. Defaults to true; set BASIC_AUTH_ENABLED=false
	 * to disable. When enabled, the server validates Authorization: Basic headers
	 * against the auth_user table and emits WWW-Authenticate on 401.
	 */
	basicAuthEnabled: Config.Boolean("basicAuthEnabled").pipe(
		Config.withDefault(true),
	),

	/**
	 * Simple per-client-IP fixed-window rate limit on failed Basic-auth
	 * attempts (local password or app password). Once an IP hits
	 * `authRateLimitMaxAttempts` failures within `authRateLimitWindowS`
	 * seconds, further attempts from it are rejected without even checking
	 * the credential (also saves the argon2id cost) until the window rolls.
	 */
	authRateLimitMaxAttempts: Config.Int("authRateLimitMaxAttempts").pipe(
		Config.withDefault(DEFAULT_AUTH_RATE_LIMIT_MAX_ATTEMPTS),
	),
	authRateLimitWindowS: Config.Int("authRateLimitWindowS").pipe(
		Config.withDefault(DEFAULT_AUTH_RATE_LIMIT_WINDOW_S),
	),

	/**
	 * Email of the admin user provisioned for basic auth on first boot.
	 * Optional; only used when basic auth is enabled.
	 */
	adminEmail: Config.String("adminEmail").pipe(Config.option),

	/** Password for the default admin user. If absent a random password is generated and printed to stdout on first run. */
	adminPassword: Config.Redacted("adminPassword").pipe(Config.option),

	/** Slug for the default admin user. Defaults to the local part of ADMIN_EMAIL. */
	adminSlug: Config.String("adminSlug").pipe(Config.option),

	/**
	 * External account-management URL shown on the user's profile page.
	 *
	 * Typical use: when the server runs behind an SSO portal (Authelia,
	 * Authentik, Keycloak, ...), password changes and profile edits happen
	 * over there rather than in this app. Set this to a URL with optional
	 * `{email}`, `{slug}`, or `{userId}` placeholders and the profile page
	 * surfaces a link with the substitutions filled in.
	 *
	 * Example: `https://sso.example.com/account?username={email}`.
	 */
	authSettingsUrl: Config.String("authSettingsUrl").pipe(Config.option),

	/** Link text for the external auth-settings link. Defaults to "Manage account". */
	authSettingsLabel: Config.String("authSettingsLabel").pipe(Config.option),

	/**
	 * OpenID Connect login for the web UI. When enabled, the UI offers an
	 * authorization-code (PKCE) login against the configured provider and
	 * issues a server-side session cookie. DAV clients are unaffected — they
	 * keep using Basic auth (local password or an app password).
	 */
	oidcEnabled: Config.Boolean("oidcEnabled").pipe(Config.withDefault(false)),

	/** Issuer URL used for OIDC discovery (`<issuer>/.well-known/openid-configuration`). */
	oidcIssuer: Config.String("oidcIssuer").pipe(Config.option),

	/** OIDC client id registered with the provider. */
	oidcClientId: Config.String("oidcClientId").pipe(Config.option),

	/** OIDC client secret. Omit for a public client using PKCE only. */
	oidcClientSecret: Config.Redacted("oidcClientSecret").pipe(Config.option),

	/**
	 * Full callback URL registered with the provider. When unset it is derived
	 * from the request's public origin plus `/ui/auth/callback`.
	 */
	oidcRedirectUri: Config.String("oidcRedirectUri").pipe(Config.option),

	/** Space-separated OIDC scopes. Defaults to "openid profile email". */
	oidcScopes: Config.String("oidcScopes").pipe(
		Config.withDefault("openid profile email"),
	),

	/**
	 * When true (default), a successful OIDC login for an unknown identity
	 * provisions a new user from the token's email/name claims. Set false to
	 * require an admin to pre-create the user first.
	 */
	oidcAutoProvision: Config.Boolean("oidcAutoProvision").pipe(
		Config.withDefault(true),
	),

	/**
	 * When true (default), linking an OIDC identity to an existing local user
	 * by email requires the token's `email_verified` claim to be true. Set
	 * false only if your IdP is known-trustworthy but never sets the claim —
	 * disabling this lets an attacker who can get the IdP to assert an
	 * unverified email matching a victim's account take it over.
	 */
	oidcRequireEmailVerified: Config.Boolean("oidcRequireEmailVerified").pipe(
		Config.withDefault(true),
	),

	/** Browser session lifetime in days (absolute, from login). Defaults to 7. */
	sessionTtlDays: Config.Int("sessionTtlDays").pipe(
		Config.withDefault(DEFAULT_SESSION_TTL_DAYS),
	),

	/**
	 * Name of the ID-token claim carrying the user's groups/roles (an array of
	 * strings, e.g. "groups" or "roles"). Unset disables OIDC role syncing.
	 */
	oidcGroupsClaim: Config.String("oidcGroupsClaim").pipe(Config.option),

	/**
	 * JSON object mapping values from `oidcGroupsClaim` to app roles (see
	 * services/role/policy.ts). When both this and `oidcGroupsClaim` are set,
	 * the user's role is re-synced from the IdP on every login: the
	 * highest-privilege matching role wins, and a user matching no mapped group
	 * is set to the default role.
	 */
	oidcRoleMap: Config.String("oidcRoleMap").pipe(
		Config.withDefault(""),
		Config.map(decodeOidcRoleMap),
	),
});

// ---------------------------------------------------------------------------
// SharingConfig — controls user-discovery visibility for the ACL "share with"
// picker (collections and events). Does not affect the Feeds share-link
// mechanism, which is unauthenticated and token-scoped by design.
// ---------------------------------------------------------------------------

const SharingConfig = Config.all({
	/**
	 * Who can search the user directory when granting access:
	 *   - "admin_only"  — only admin/super_admin can search at all; everyone
	 *     else sees no picker (server returns zero results).
	 *   - "exact_email" — non-admins may look up a candidate only by typing
	 *     their full, exact email address (no substring/display-name search);
	 *     admins keep full substring search regardless of this setting.
	 *   - "open"        — any authenticated user gets full substring search
	 *     over display name and email, same as admins.
	 * Defaults to "admin_only": the most restrictive option, so a fresh
	 * deployment doesn't silently expose the user directory (email addresses)
	 * to every authenticated user before an operator has made a deliberate
	 * choice. Single-user / trusted-team deployments can opt into "open".
	 */
	userSearchMode: Config.Literals(
		["admin_only", "exact_email", "open"],
		"sharingUserSearchMode",
	).pipe(Config.withDefault("admin_only")),
});

// Accept log-level names case-insensitively. Effect's Config.logLevel only
// matches its canonical capitalized labels ("Info"), but the Helm chart and the
// wider ecosystem use lowercase ("info"); normalize before matching so either
// works. An unrecognized value resolves to no override — the logger keeps its
// default minimum level rather than crashing config loading.
const logLevel = Config.String("logLevel").pipe(
	Config.map((raw) =>
		LogLevel.values.find(
			(level) => level.toLowerCase() === raw.trim().toLowerCase(),
		),
	),
);

const LogConfig = Config.all({
	level: logLevel.pipe(Config.withDefault(undefined)),
});

const DEFAULT_RRULE_MAX_OCCURRENCES = 200_000;
const DEFAULT_RRULE_TIME_BUDGET_MS = 250;

// ---------------------------------------------------------------------------
// RecurrenceConfig — bounds on RRULE expansion (RFC 5545 recurrence rules).
// Without a cap, a rule like `FREQ=SECONDLY` with no COUNT/UNTIL over a wide
// calendar-query/free-busy-query time-range enumerates enough occurrences to
// hang the process. Both caps are generous by default and independent of the
// requested range width; either one tripping just truncates the occurrence
// list rather than failing the request.
// ---------------------------------------------------------------------------

const RecurrenceConfig = Config.all({
	/** Hard cap on occurrences enumerated per RRULE expansion call. */
	rruleMaxOccurrences: Config.Int("rruleMaxOccurrences").pipe(
		Config.withDefault(DEFAULT_RRULE_MAX_OCCURRENCES),
	),
	/** Wall-clock budget (ms) per RRULE expansion call, checked periodically. */
	rruleTimeBudgetMs: Config.Int("rruleTimeBudgetMs").pipe(
		Config.withDefault(DEFAULT_RRULE_TIME_BUDGET_MS),
	),
});

const DEFAULT_EXTERNAL_TICK_S = 60;
const DEFAULT_EXTERNAL_CONCURRENCY = 4;
const DEFAULT_EXTERNAL_CLAIM_CAP = 100;
const BYTES_PER_KIB = 1024;
const BYTES_PER_MIB = BYTES_PER_KIB * BYTES_PER_KIB;
const DEFAULT_EXTERNAL_MAX_RESPONSE_MIB = 25;
const DEFAULT_EXTERNAL_MAX_REDIRECTS = 5;
const DEFAULT_BIRTHDAY_TICK_S = 21_600; // 6 hours
const DEFAULT_BIRTHDAY_CONCURRENCY = 4;
const DEFAULT_BIRTHDAY_STARTUP_JITTER_MAX_S = 900; // up to 15 min
const DEFAULT_BIRTHDAY_SWEEP_SPREAD_S = 3600; // spread one sweep over up to 1 hour
const DEFAULT_TRASH_RETENTION_DAYS = 30;

const ExternalCalendarConfig = Config.all({
	/**
	 * How often the background scheduler wakes up to look for due external
	 * calendars. The actual sync cadence per URL is governed by each row's
	 * `sync_interval_s`; this just bounds how *quickly* a newly-due row gets
	 * picked up. 60s is a good default — small enough that adding a new
	 * subscription shows events within a minute, large enough not to thrash
	 * the DB when no work is pending.
	 */
	schedulerTickS: Config.Int("externalCalendarSchedulerTickS").pipe(
		Config.withDefault(DEFAULT_EXTERNAL_TICK_S),
	),
	/**
	 * Maximum number of URLs the scheduler will fetch in parallel per tick.
	 * Each one is an outbound HTTP call + DB transaction per claim, so 4
	 * gives reasonable throughput without overloading slow upstreams.
	 */
	fetchConcurrency: Config.Int("externalCalendarFetchConcurrency").pipe(
		Config.withDefault(DEFAULT_EXTERNAL_CONCURRENCY),
	),
	/**
	 * Soft DoS guard on claims-per-URL. New claim requests beyond this cap
	 * are rejected by the create endpoint. Per-tenant deployments can leave
	 * this generous; public-facing multi-tenant deployments may want it
	 * lower.
	 */
	claimCap: Config.Int("externalCalendarClaimCap").pipe(
		Config.withDefault(DEFAULT_EXTERNAL_CLAIM_CAP),
	),
	/**
	 * Response body size cap for external calendar fetches, in bytes. Guards
	 * against a malicious or misbehaving feed exhausting memory; 25 MiB is
	 * generous for any real iCalendar feed.
	 */
	maxResponseBytes: Config.Int("externalCalendarMaxResponseMib").pipe(
		Config.withDefault(DEFAULT_EXTERNAL_MAX_RESPONSE_MIB),
		Config.map((mib) => mib * BYTES_PER_MIB),
	),
	/** Max redirects manually followed per fetch, each re-validated against the SSRF blocklist. */
	maxRedirects: Config.Int("externalCalendarMaxRedirects").pipe(
		Config.withDefault(DEFAULT_EXTERNAL_MAX_REDIRECTS),
	),
});

// ---------------------------------------------------------------------------
// MailConfig — outbound SMTP credentials.
//
// Three layers, evaluated in priority order by EmailCredentialService:
//   1. Per-user credentials in the DB (encrypted at rest with EMAIL_CREDS_KEY)
//   2. Server-wide regex-scoped profiles (e.g. one SMTP relay for
//      `^.*@example\.com$`) — admins host email for their users and want
//      mail to be sent AS the user with no per-user setup.
//   3. Default fallback — single relay, mail goes out as `defaultFromAddress`
//      with `Reply-To: <user.email>` so replies still reach them.
//
// Profiles are configured via a JSON env var (`SMTP_PROFILES_JSON`) that
// decodes to an array of `MailProfile`. JSON keeps the schema flexible and
// avoids invented numbered-env-var conventions. Empty array = no profiles.
// ---------------------------------------------------------------------------

const SMTP_DEFAULT_PORT = 587;
const LMTP_DEFAULT_PORT = 2400;
const DEFAULT_LMTP_MAX_DATA_MIB = 25;
const DEFAULT_LMTP_MAX_RECIPIENTS = 100;

interface RawMailProfileJson {
	readonly pattern: string;
	readonly host: string;
	readonly port: number;
	readonly username: string;
	readonly password: string;
	readonly security?: "none" | "starttls" | "tls";
}

export interface MailProfileShape {
	readonly pattern: string;
	readonly host: string;
	readonly port: number;
	readonly username: string;
	readonly password: Redacted.Redacted<string>;
	readonly security?: "none" | "starttls" | "tls";
}

const decodeMailProfiles = (raw: string): ReadonlyArray<MailProfileShape> =>
	Option.match(decodeJsonValue(raw), {
		onNone: () => [],
		onSome: mailProfilesFrom,
	});

// Best-effort shape filter; ConfigValidationError is preferable but
// SMTP_PROFILES_JSON is admin-controlled, so we just drop malformed entries
// rather than failing boot
const mailProfilesFrom = (parsed: unknown): ReadonlyArray<MailProfileShape> =>
	Array.isArray(parsed)
		? parsed
				.filter(
					(p): p is RawMailProfileJson =>
						typeof p === "object" &&
						p !== null &&
						typeof (p as { pattern?: unknown }).pattern === "string" &&
						typeof (p as { host?: unknown }).host === "string",
				)
				.map((p) => ({ ...p, password: Redacted.make(p.password) }))
		: [];

const MailConfig = Config.all({
	/**
	 * Enables outbound mail. When false (the default), every send is a no-op;
	 * EmailCredentialService still resolves so callers can preview but the
	 * mailer transport will short-circuit. Useful for personal / single-user
	 * deployments that don't need scheduling invitations.
	 */
	enabled: Config.Boolean("mailEnabled").pipe(Config.withDefault(false)),
	/**
	 * Default sender address used when no per-user creds and no matching
	 * profile exist. Required when `mailEnabled` is true.
	 */
	defaultFromAddress: Config.String("smtpFromAddress").pipe(
		Config.withDefault(""),
	),
	defaultFromName: Config.String("smtpFromName").pipe(Config.withDefault("")),
	defaultHost: Config.String("smtpHost").pipe(Config.withDefault("")),
	defaultPort: Config.Int("smtpPort").pipe(
		Config.withDefault(SMTP_DEFAULT_PORT),
	),
	defaultUsername: Config.String("smtpUsername").pipe(Config.withDefault("")),
	defaultPassword: Config.Redacted("smtpPassword").pipe(
		Config.withDefault(Redacted.make("")),
	),
	defaultSecurity: Config.Literals(
		["none", "starttls", "tls"],
		"smtpSecurity",
	).pipe(Config.withDefault("starttls")),
	/**
	 * Symmetric key used to encrypt per-user SMTP passwords stored in the DB.
	 * Required to write or read user-level creds; if unset, that source is
	 * disabled and the resolver falls through to profiles + default.
	 */
	credsKey: Config.Redacted("emailCredsKey").pipe(
		Config.withDefault(Redacted.make("")),
	),
	/**
	 * iMIP LMTP listener. When `lmtpEnabled` is true a TCP listener is
	 * spawned on `lmtpPort` (default 2400) accepting LMTP delivery from a
	 * front-end MTA (postfix `lmtp:` transport, dovecot, etc). Disabled by
	 * default — incoming iMIP isn't useful without a configured upstream.
	 */
	lmtpEnabled: Config.Boolean("lmtpEnabled").pipe(Config.withDefault(false)),
	lmtpPort: Config.Int("lmtpPort").pipe(Config.withDefault(LMTP_DEFAULT_PORT)),
	lmtpHost: Config.String("lmtpHost").pipe(Config.withDefault("127.0.0.1")),
	/** DATA body size cap, in bytes — guards against unbounded memory growth from a malicious/misbehaving peer. */
	lmtpMaxDataBytes: Config.Int("lmtpMaxDataMib").pipe(
		Config.withDefault(DEFAULT_LMTP_MAX_DATA_MIB),
		Config.map((mib) => mib * BYTES_PER_MIB),
	),
	/** Max RCPT TO count per message. */
	lmtpMaxRecipients: Config.Int("lmtpMaxRecipients").pipe(
		Config.withDefault(DEFAULT_LMTP_MAX_RECIPIENTS),
	),
	/**
	 * Authentication-Results authserv-ids (RFC 8601 §2.5) whose results inbound
	 * iMIP trusts. When set, a message is applied only if one of them reports
	 * `dmarc=pass` for the originator's domain: the ATTENDEE of a REPLY, the
	 * ORGANIZER otherwise. Empty by default, which checks nothing (RFC 8601
	 * §7.1). The MTA in front of LMTP must strip forged copies of its own
	 * header field (§5).
	 */
	imipTrustedAuthservIds: Config.String("imipTrustedAuthservIds").pipe(
		Config.withDefault(""),
		Config.map(
			(value): ReadonlyArray<string> =>
				value
					.split(",")
					.map((id) => id.trim().toLowerCase())
					.filter((id) => id !== ""),
		),
	),
	/**
	 * Server-wide regex-scoped SMTP profiles. JSON-encoded array; each entry:
	 *   {
	 *     "pattern": "^.*@example\\.com$",
	 *     "host": "smtp.example.com",
	 *     "port": 587,
	 *     "username": "relay@example.com",
	 *     "password": "…",
	 *     "security": "starttls"   // optional, defaults to starttls
	 *   }
	 * The first profile whose `pattern` matches the user's email is used; the
	 * resolver still sets From: to the user's address (the relay is expected
	 * to permit it).
	 */
	profiles: Config.Redacted("smtpProfilesJson").pipe(
		Config.withDefault(Redacted.make("")),
		Config.map((r) => decodeMailProfiles(Redacted.value(r))),
	),
});

const BirthdayConfig = Config.all({
	/**
	 * Periodic-sweep cadence for BirthdayService. Idempotent + cheap (one
	 * addressbook scan + diff per principal), but a full sweep is still
	 * DB/CPU work we don't need to redo often — this is a safety net for
	 * missed write-side hooks (process restart, pre-feature vCards, manual DB
	 * edits), not the primary update path. Default 6h; the schedule is also
	 * jittered (see scheduler.live.ts) so replicas don't all sweep in lockstep.
	 */
	schedulerTickS: Config.Int("birthdaySchedulerTickS").pipe(
		Config.withDefault(DEFAULT_BIRTHDAY_TICK_S),
	),
	/** Max principals reconciled in parallel at any instant during a sweep. */
	concurrency: Config.Int("birthdayConcurrency").pipe(
		Config.withDefault(DEFAULT_BIRTHDAY_CONCURRENCY),
	),
	/**
	 * On cold start, the first sweep waits a random delay in
	 * [0, startupJitterMaxS] before running, so the sweep doesn't compete with
	 * the server coming up and (with multiple replicas) they don't all start
	 * sweeping at the same instant.
	 */
	startupJitterMaxS: Config.Int("birthdayStartupJitterMaxS").pipe(
		Config.withDefault(DEFAULT_BIRTHDAY_STARTUP_JITTER_MAX_S),
	),
	/**
	 * A sweep's targets are processed in batches of `concurrency`, with batch
	 * start times spread evenly across this window (capped to the tick length)
	 * instead of running back-to-back at max concurrency. Smooths DB/CPU load
	 * on instances with many principals.
	 */
	sweepSpreadS: Config.Int("birthdaySweepSpreadS").pipe(
		Config.withDefault(DEFAULT_BIRTHDAY_SWEEP_SPREAD_S),
	),
});

const TrashConfig = Config.all({
	/**
	 * Days a soft-deleted collection/instance is kept before the purge job
	 * hard-deletes it. `0` disables the trash entirely: deletes become
	 * immediate hard-deletes and the purge job is a no-op.
	 */
	retentionDays: Config.Int("trashRetentionDays").pipe(
		Config.withDefault(DEFAULT_TRASH_RETENTION_DAYS),
	),
});

const EmbedConfig = Config.all({
	/**
	 * Exposes chrome-less `/ui/embed/{calendar,contacts,tasks}` variants of the
	 * authenticated panes, meant to be iframed into another internal tool the
	 * same logged-in user is viewing. Still requires the normal session/basic
	 * auth — this is not a public-sharing mechanism. Disabled by default.
	 */
	panesEnabled: Config.Boolean("embedPanesEnabled").pipe(
		Config.withDefault(false),
	),
	/**
	 * Exposes the public, unauthenticated `/embed/<token>` read-only calendar
	 * widget built on top of share-links. Gated here at the feature level;
	 * each calendar additionally opts in via `share_link_calendars.embed_enabled`
	 * (default off). Disabled by default.
	 */
	calendarWidgetEnabled: Config.Boolean("embedCalendarWidgetEnabled").pipe(
		Config.withDefault(false),
	),
});

/**
 * Parse CSP_FRAME_ANCESTORS — either a JSON array of origins
 * (`["https://a.example","https://b.example"]`) or a simpler comma-separated
 * list (`https://a.example,https://b.example`). Malformed input yields an
 * empty allowlist (no extra origins permitted) rather than failing boot,
 * matching the `decodeOidcRoleMap`/`decodeMailProfiles` precedent.
 */
const decodeFrameAncestors = (raw: string): ReadonlyArray<string> =>
	Option.match(decodeJsonValue(raw), {
		onNone: () => splitOriginList(raw),
		onSome: (parsed) =>
			Array.isArray(parsed)
				? parsed.filter((v): v is string => typeof v === "string")
				: splitOriginList(raw),
	});

// Comma-separated origin list, trimmed, with empty entries dropped
const splitOriginList = (raw: string): ReadonlyArray<string> =>
	raw
		.split(",")
		.map((origin) => origin.trim())
		.filter((origin) => origin !== "");

export const SecurityHeadersConfig = Config.all({
	/**
	 * Master switch for all response security headers below. When false, no
	 * headers from this section are applied at all — a single escape hatch
	 * for deployments where a reverse proxy already owns these headers.
	 * Defaults to true (secure by default).
	 */
	enabled: Config.Boolean("securityHeadersEnabled").pipe(
		Config.withDefault(true),
	),
	/**
	 * Content-Security-Policy. The one header actually load-bearing for the
	 * embedding features (`frame-ancestors`); individually toggleable in case
	 * an operator needs to disable just CSP while keeping the other hardening
	 * headers.
	 */
	cspEnabled: Config.Boolean("cspEnabled").pipe(Config.withDefault(true)),
	/**
	 * Extra origins allowed to frame the authenticated `/ui/embed/*` panes,
	 * beyond same-origin. JSON array or comma-separated list of origins, e.g.
	 * `["https://intranet.example.com"]` or `https://intranet.example.com`.
	 * All other routes deny framing outright (`frame-ancestors 'none'`). The
	 * public `/embed/*` calendar widget is not restricted by this list — a
	 * share-link token already grants access to the data, so the widget
	 * omits the `frame-ancestors` restriction entirely.
	 */
	frameAncestors: Config.String("cspFrameAncestors").pipe(
		Config.withDefault(""),
		Config.map(decodeFrameAncestors),
	),
	xContentTypeOptionsEnabled: Config.Boolean("xContentTypeOptionsEnabled").pipe(
		Config.withDefault(true),
	),
	referrerPolicyEnabled: Config.Boolean("referrerPolicyEnabled").pipe(
		Config.withDefault(true),
	),
	/**
	 * Strict-Transport-Security. Only emitted when the resolved request
	 * scheme is HTTPS (see `resolveForwardedUrl`), since HSTS over plain HTTP
	 * is meaningless and can be a foot-gun during local/HTTP-only deployments.
	 */
	hstsEnabled: Config.Boolean("hstsEnabled").pipe(Config.withDefault(true)),
	permissionsPolicyEnabled: Config.Boolean("permissionsPolicyEnabled").pipe(
		Config.withDefault(true),
	),
});

// ---------------------------------------------------------------------------
// UiAssetConfig — where the UI's on-disk assets live.
//
// The default derives the directory from this module's own location, which is
// correct when running from source. A single-file bundle has no such location
// (`import.meta.url` points at the bundle), so bundled deployments set
// UI_ASSET_ROOT explicitly. See src/http/ui/asset-root.ts.
// ---------------------------------------------------------------------------

const UiAssetConfig = Config.all({
	assetRoot: Config.String("uiAssetRoot").pipe(Config.option),
});

// ---------------------------------------------------------------------------
// PushConfig — WebDAV-Push (draft-bitfire-webdav-push-00).
//
// The VAPID keypair is generated on first use and stored in the database, so
// a single-container deployment needs none of this set. Providing the two key
// values here overrides the stored pair, which is how an operator rotates the
// key or shares one across environments.
// ---------------------------------------------------------------------------

const DEFAULT_PUSH_DEBOUNCE_MS = 1000;
const DEFAULT_PUSH_DRAIN_BATCH = 200;
const DEFAULT_PUSH_DELIVERY_CONCURRENCY = 8;
const DEFAULT_PUSH_DELIVERY_TIMEOUT_MS = 10_000;
const DEFAULT_PUSH_EXPIRY_DAYS = 14;
const DEFAULT_PUSH_MAX_EXPIRY_DAYS = 30;
const DEFAULT_PUSH_INVALID_RETENTION_DAYS = 3;
const DEFAULT_PUSH_SWEEP_INTERVAL_S = 60;
const DEFAULT_PUSH_MAX_REDIRECTS = 3;

const PushConfig = Config.all({
	enabled: Config.Boolean("pushEnabled").pipe(Config.withDefault(true)),
	/** Uncompressed P-256 point, base64url. Empty means "use the stored key". */
	vapidPublicKey: Config.String("pushVapidPublicKey").pipe(
		Config.withDefault(""),
	),
	/** PKCS#8, base64url. Empty means "use the stored key". */
	vapidPrivateKey: Config.Redacted("pushVapidPrivateKey").pipe(
		Config.withDefault(Redacted.make("")),
	),
	/**
	 * The VAPID `sub` claim: a `mailto:` or `https:` URI a push service
	 * operator can use to reach whoever runs this server (RFC 8292 section 2).
	 */
	vapidSubject: Config.String("pushVapidSubject").pipe(Config.option),
	/**
	 * How long to keep draining notifications before forking the delivery
	 * pass. A burst of writes - an ICS import, a bulk delete - arrives as many
	 * notifications in quick succession, and waiting this out collapses them
	 * into one pass instead of one per row.
	 */
	debounceMs: Config.Int("pushDebounceMs").pipe(
		Config.withDefault(DEFAULT_PUSH_DEBOUNCE_MS),
	),
	/** Resources claimed per drain pass */
	drainBatchSize: Config.Int("pushDrainBatchSize").pipe(
		Config.withDefault(DEFAULT_PUSH_DRAIN_BATCH),
	),
	/** Push messages posted in parallel within one pass */
	deliveryConcurrency: Config.Int("pushDeliveryConcurrency").pipe(
		Config.withDefault(DEFAULT_PUSH_DELIVERY_CONCURRENCY),
	),
	/**
	 * Per-request budget for a POST to a push service. Unlike the external
	 * calendar fetcher this one is bounded: a push service that accepts a
	 * connection and then stalls would otherwise pin a worker fiber for good.
	 */
	deliveryTimeoutMs: Config.Int("pushDeliveryTimeoutMs").pipe(
		Config.withDefault(DEFAULT_PUSH_DELIVERY_TIMEOUT_MS),
	),
	/** Granted when a client registers without naming an expiry */
	defaultExpiryDays: Config.Int("pushDefaultExpiryDays").pipe(
		Config.withDefault(DEFAULT_PUSH_EXPIRY_DAYS),
	),
	/**
	 * Ceiling on a requested expiry. Draft section 3.4 asks servers to allow
	 * at least three days and warns that a distant expiry grows the chance of
	 * the subscription going stale, so this bounds it rather than honouring
	 * whatever the client asked for.
	 */
	maxExpiryDays: Config.Int("pushMaxExpiryDays").pipe(
		Config.withDefault(DEFAULT_PUSH_MAX_EXPIRY_DAYS),
	),
	/**
	 * How long a subscription may keep failing before it is dropped (draft
	 * section 4.4). The tolerance keeps a push service outage from punching a
	 * hole between removal and the client's next re-registration.
	 */
	invalidRetentionDays: Config.Int("pushInvalidRetentionDays").pipe(
		Config.withDefault(DEFAULT_PUSH_INVALID_RETENTION_DAYS),
	),
	/**
	 * Safety-net cadence: expires old subscriptions, reaps failing ones, and
	 * drains anything whose notification was missed while the listener was
	 * reconnecting.
	 */
	sweepIntervalS: Config.Int("pushSweepIntervalS").pipe(
		Config.withDefault(DEFAULT_PUSH_SWEEP_INTERVAL_S),
	),
	maxRedirects: Config.Int("pushMaxRedirects").pipe(
		Config.withDefault(DEFAULT_PUSH_MAX_REDIRECTS),
	),
	/**
	 * Hostnames allowed to resolve to a private or loopback address. Push
	 * endpoints are client-supplied URLs the server then POSTs to, so they run
	 * through the same SSRF guard as external calendar feeds; a self-hosted
	 * UnifiedPush server on a LAN address has to be named here to be usable.
	 */
	allowedPrivateHosts: Config.String("pushAllowedPrivateHosts").pipe(
		Config.withDefault(""),
		Config.map((value) =>
			value
				.split(",")
				.map((host) => host.trim().toLowerCase())
				.filter((host) => host !== ""),
		),
	),
});

const AppConfig = Config.all({
	server: ServerConfig,
	ui: UiAssetConfig,
	metrics: MetricsConfig,
	database: DatabaseConfig,
	tracing: TracingConfig,
	auth: AuthConfig,
	sharing: SharingConfig,
	log: LogConfig,
	recurrence: RecurrenceConfig,
	externalCalendar: ExternalCalendarConfig,
	birthday: BirthdayConfig,
	trash: TrashConfig,
	mail: MailConfig,
	embed: EmbedConfig,
	securityHeaders: SecurityHeadersConfig,
	push: PushConfig,
	nodeEnv: Config.String("nodeEnv").pipe(Config.withDefault("production")),
});

export type AppConfigType = Config.Success<typeof AppConfig>;

// ---------------------------------------------------------------------------
// AppConfigService — Effect service wrapping the full application config.
//
// All services that need configuration must depend on this service rather
// than reading env vars directly. This ensures a single, validated read
// of all config at layer-build time.
//
// The constantCase provider is applied here so it is active in every context
// (production, integration tests, etc.) without each call site having to
// remember to set it up.
// ---------------------------------------------------------------------------

export class AppConfigService extends Context.Service<AppConfigService>()(
	"AppConfigService",
	{
		make: AppConfig.pipe(
			// Apply constantCase to the ambient (env-backed) ConfigProvider so
			// camelCase keys here map to SCREAMING_SNAKE_CASE env vars.
			Effect.updateService(
				ConfigProvider.ConfigProvider,
				ConfigProvider.constantCase,
			),
		),
	},
) {}

export const AppConfigLive = Layer.effect(
	AppConfigService,
	AppConfigService.make,
);

// ---------------------------------------------------------------------------
// LogLevelLive — applies LOG_LEVEL to the logger's minimum level.
//
// Config parses LOG_LEVEL into `config.log.level`, but a bare
// `Logger.layer([...])` keeps the default minimum (Info). This layer sets
// References.MinimumLogLevel from the parsed level so LOG_LEVEL=debug|trace
// actually takes effect; when LOG_LEVEL is unset it is a no-op (default Info).
// Merge it alongside the logger layer at the application boundary.
// ---------------------------------------------------------------------------

export const LogLevelLive = Layer.unwrap(
	AppConfigService.pipe(
		Effect.map(({ log }) =>
			log.level !== undefined
				? Layer.succeed(References.MinimumLogLevel, log.level)
				: Layer.empty,
		),
	),
).pipe(Layer.provide(AppConfigLive));
