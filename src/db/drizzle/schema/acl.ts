// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	integer,
	pgTable,
	text,
	uuid,
} from "drizzle-orm/pg-core";
import type { UuidString } from "#src/domain/ids.ts";
import { principal } from "./principal.ts";
import { drizzleEnum, type GetDrizzleEnumType, timestampTz } from "./types.ts";

// ---------------------------------------------------------------------------
// dav_acl — RFC 3744 Access Control List
//
// Each row is one Access Control Entry (ACE) on a DAV resource.
// Resources are identified polymorphically via (resource_type, resource_id).
//
// Principal matching:
//   'all'             — matches every request (authenticated or not)
//   'authenticated'   — matches any authenticated principal
//   'unauthenticated' — matches unauthenticated requests
//   'self'            — matches the principal resource itself
//   'principal'       — matches the specific principal_id (+ group membership)
//
// Privilege evaluation:
//   - Aggregate privileges (DAV:write, DAV:all) are expanded in application code.
//   - Since DAV:acl-restrictions advertises <grant-only/>, only 'grant' ACEs
//     are supported via the ACL method; deny ACEs are reserved for server use.
//   - protected = true marks server-generated ACEs that the ACL method cannot remove.
//   - Inherited ACEs from parent collections are not stored; they are computed
//     at query time by walking dav_collection.parent_collection_id.
//
// Sync token URN format (RFC 6578): urn:shuriken:sync:{collection_uuid}:{synctoken_integer}
// ---------------------------------------------------------------------------

const grantDenyEnum = drizzleEnum(
	"grant_deny",
	["grant", "deny"] as const,
	"text",
);
export type GrantDeny = GetDrizzleEnumType<typeof grantDenyEnum>;

const principalTypeEnum = drizzleEnum(
	"principal_type",
	["principal", "all", "authenticated", "unauthenticated", "self"] as const,
	"text",
);
export type PrincipalType = GetDrizzleEnumType<typeof principalTypeEnum>;

const resourceTypeEnum = drizzleEnum(
	"resource_type",
	["collection", "instance", "principal", "virtual"] as const,
	"text",
);
export type ResourceType = GetDrizzleEnumType<typeof resourceTypeEnum>;

export const davAcl = pgTable(
	"dav_acl",
	{
		id: uuid().default(sql`uuidv7()`).primaryKey().$type<UuidString>(),
		// Resource being controlled (polymorphic — no DB-level FK)
		resourceType: text("resource_type").notNull().$type<ResourceType>(),
		resourceId: uuid("resource_id").notNull().$type<UuidString>(),
		// Principal matching
		principalType: text("principal_type").notNull().$type<PrincipalType>(),
		principalId: uuid("principal_id")
			.references(() => principal.id, {
				onDelete: "cascade",
			})
			.$type<UuidString>(),
		// Privilege — DAV namespaced string, e.g. 'DAV:read', 'CALDAV:read-free-busy'
		privilege: text().notNull(),
		// Grant or deny (deny reserved for server-generated ACEs when grant-only is lifted)
		grantDeny: text("grant_deny").notNull().default("grant").$type<GrantDeny>(),
		// Server-generated ACEs cannot be removed via the ACL method
		protected: boolean().notNull().default(false),
		// Evaluation order within a resource's ACL
		ordinal: integer().notNull().default(0),
		updatedAt: timestampTz("updated_at").default(sql`now()`).notNull(),
	},
	(table) => [
		// Fast privilege check: given principal(s) + resource, does a grant exist?
		index("idx_dav_acl_resource_principal").using(
			"btree",
			table.resourceId.asc().nullsLast(),
			table.principalId.asc().nullsLast(),
			table.privilege.asc().nullsLast(),
		),
		index("idx_dav_acl_principal").using(
			"btree",
			table.principalId.asc().nullsLast(),
		),
		// PROPFIND DAV:acl: all ACEs for a resource, in evaluation order
		index("idx_dav_acl_resource_ordinal").using(
			"btree",
			table.resourceId.asc().nullsLast(),
			table.ordinal.asc().nullsLast(),
		),
		// Pseudo-principal lookups ('all', 'authenticated', etc.)
		index("idx_dav_acl_resource_principal_type").using(
			"btree",
			table.resourceId.asc().nullsLast(),
			table.principalType.asc().nullsLast(),
		),
		check("dav_acl_grant_deny_check", grantDenyEnum.sql),
		check("dav_acl_principal_type_check", principalTypeEnum.sql),
		check("dav_acl_resource_type_check", resourceTypeEnum.sql),
		check(
			"dav_acl_principal_id_required",
			sql`(principal_type <> 'principal'::text OR principal_id IS NOT NULL)`,
		),
	],
);
