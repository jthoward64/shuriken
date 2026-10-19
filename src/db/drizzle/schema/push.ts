// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import type {
	PrincipalId,
	PushSubscriptionId,
	UuidString,
} from "#src/domain/ids.ts";
import { principal } from "./principal.ts";
import { drizzleEnum, redactedText, timestampTz } from "./types.ts";

// ---------------------------------------------------------------------------
// WebDAV-Push (draft-bitfire-webdav-push-00)
//
// Three tables: the client subscriptions, the change outbox the Postgres
// triggers write into, and the server's own key material.
//
// None of them carries created_at — the uuidv7 primary key encodes the
// creation instant (see extractInstantFromUuidV7 in src/domain/ids.ts), and
// push_outbox additionally relies on that for its drain ordering.
// ---------------------------------------------------------------------------

// A push-capable resource, addressed as (type, id). Collection homes carry the
// namespace in the type rather than a third column, so the pair stays a
// two-tuple everywhere: subscription identity, outbox key, and topic input.
//   collection  → dav_collection.id
//   principal   → principal.id
//   home-*      → principal.id, for the matching /dav/principals/<p>/<ns>/ home
export const PUSH_RESOURCE_TYPES = [
	"collection",
	"principal",
	"home-cal",
	"home-card",
	"home-inbox",
	"home-outbox",
	"home-col",
] as const;
export type PushResourceType = (typeof PUSH_RESOURCE_TYPES)[number];

export const PUSH_UPDATE_KINDS = ["content", "property"] as const;
export type PushUpdateKind = (typeof PUSH_UPDATE_KINDS)[number];

// RFC 8291 defines exactly one content encoding; the column exists so a future
// one can be told apart rather than guessed at.
export const PUSH_CONTENT_ENCODING = "aes128gcm";

// Depth of a registered trigger, matching {DAV:}depth. -1 stands in for
// "infinity", keeping the column a plain integer that sorts sensibly.
export const PUSH_DEPTH_INFINITY = -1;

// Long enough for any real push service endpoint, short enough to bound a row
const PUSH_RESOURCE_MAX_LENGTH = 2048;

export const pushSubscription = pgTable(
	"push_subscription",
	{
		// Also the registration id: /dav/push-subscriptions/<id> is the URL
		// returned in Location and accepted by DELETE (draft section 3.1.3)
		id: uuid().default(sql`uuidv7()`).primaryKey().$type<PushSubscriptionId>(),
		resourceType: text("resource_type").notNull().$type<PushResourceType>(),
		resourceId: uuid("resource_id").notNull().$type<UuidString>(),
		// Draft section 7.1: a registration belongs to the user who made it, and
		// only that user may delete it or name it in Push-Dont-Notify
		ownerPrincipalId: uuid("owner_principal_id")
			.notNull()
			.references(() => principal.id, { onDelete: "cascade" })
			.$type<PrincipalId>(),
		// Normalized by parsePushResourceUrl before it ever reaches this column,
		// so the unique index below implements "one registration per push
		// resource per resource" (draft section 3.2) rather than one per spelling
		pushResource: text("push_resource").notNull(),
		contentEncoding: text("content_encoding").notNull(),
		// RFC 8291 subscription keys, base64url, exactly as the client sent them
		p256dh: text().notNull(),
		authSecret: text("auth_secret").notNull(),
		// Null means the trigger was not registered (or was dropped as
		// unsupported); the two are never both null, since a registration with no
		// surviving trigger is rejected with 403 no-supported-trigger
		contentDepth: integer("content_depth"),
		propertyDepth: integer("property_depth"),
		// Clark names from the optional {DAV:}prop filter, null when absent
		propertyProps: jsonb("property_props").$type<ReadonlyArray<string>>(),
		expiresAt: timestampTz("expires_at").notNull(),
		// Draft section 4.4: a subscription is reaped only once it has been
		// failing for a tolerance window, so a push service blip does not punch a
		// hole between removal and re-registration
		lastSuccessAt: timestampTz("last_success_at"),
		consecutiveFailures: integer("consecutive_failures").notNull().default(0),
	},
	(table) => [
		uniqueIndex("unique_push_subscription_resource").using(
			"btree",
			table.resourceType.asc(),
			table.resourceId.asc(),
			table.pushResource.asc(),
		),
		index("idx_push_subscription_expires").using(
			"btree",
			table.expiresAt.asc(),
		),
		index("idx_push_subscription_owner").using(
			"btree",
			table.ownerPrincipalId.asc(),
		),
		check(
			"push_subscription_resource_type_check",
			drizzleEnum("resource_type", [...PUSH_RESOURCE_TYPES], "text").sql,
		),
		check(
			"push_subscription_content_encoding_check",
			sql`content_encoding = ${PUSH_CONTENT_ENCODING}`,
		),
		check(
			"push_subscription_trigger_check",
			sql`content_depth IS NOT NULL OR property_depth IS NOT NULL`,
		),
		check(
			"push_subscription_depth_check",
			sql`(content_depth IS NULL OR content_depth IN (-1, 0, 1))
			    AND (property_depth IS NULL OR property_depth IN (-1, 0, 1))`,
		),
		check(
			"push_subscription_push_resource_check",
			sql`push_resource LIKE 'https://%' AND length(push_resource) <= ${PUSH_RESOURCE_MAX_LENGTH}`,
		),
	],
);

export const pushOutbox = pgTable(
	"push_outbox",
	{
		id: uuid().default(sql`uuidv7()`).primaryKey().$type<UuidString>(),
		resourceType: text("resource_type").notNull().$type<PushResourceType>(),
		resourceId: uuid("resource_id").notNull().$type<UuidString>(),
		kind: text().notNull().$type<PushUpdateKind>(),
		// The collection synctoken after the change, for the {DAV:}sync-token a
		// content-update push message carries. Null on property updates and on
		// resources that have no sync token of their own.
		syncToken: bigint("sync_token", { mode: "number" }),
		// Registration ids named by Push-Dont-Notify on the request that caused
		// this row, copied in by the trigger from the transaction GUC
		// $type applies to the element, then .array() lifts it — the other order
		// yields an array of arrays
		suppressRegistrationIds: uuid("suppress_registration_ids")
			.$type<PushSubscriptionId>()
			.array(),
	},
	(table) => [
		// Drives the claim: group by resource, oldest pending change first
		index("idx_push_outbox_claim").using(
			"btree",
			table.resourceType.asc(),
			table.resourceId.asc(),
			table.id.asc(),
		),
		check(
			"push_outbox_resource_type_check",
			drizzleEnum("resource_type", [...PUSH_RESOURCE_TYPES], "text").sql,
		),
		check(
			"push_outbox_kind_check",
			drizzleEnum("kind", [...PUSH_UPDATE_KINDS], "text").sql,
		),
	],
);

export const pushServerKey = pgTable(
	"push_server_key",
	{
		id: uuid().default(sql`uuidv7()`).primaryKey().$type<UuidString>(),
		// Always true; the unique index plus the check make this a single-row
		// table, so concurrent first boots settle on one key set rather than
		// each replica minting its own
		singleton: boolean().notNull().default(true),
		// VAPID (RFC 8292) P-256 keypair: public key as an uncompressed point,
		// private key as PKCS#8, both base64url
		vapidPublicKey: text("vapid_public_key").notNull(),
		vapidPrivateKey: redactedText("vapid_private_key").notNull(),
		// HMAC key the push topics are derived from. Rotating it changes every
		// topic on the server, so it is written once and left alone.
		topicKey: redactedText("topic_key").notNull(),
	},
	(table) => [
		uniqueIndex("unique_push_server_key_singleton").using(
			"btree",
			table.singleton.asc(),
		),
		check("push_server_key_singleton_check", sql`singleton`),
	],
);
