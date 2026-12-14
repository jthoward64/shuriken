// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	pgTable,
	primaryKey,
	text,
	uuid,
} from "drizzle-orm/pg-core";
import type { UuidString } from "#src/domain/ids.ts";
import { davCollection } from "./dav.ts";
import { drizzleEnum, type GetDrizzleEnumType, timestampTz } from "./types.ts";
import { user } from "./user.ts";

const shareLinkVisibilityEnum = drizzleEnum(
	"visibility",
	["all", "limited", "free_busy"] as const,
	"text",
);
export type ShareLinkVisibility = GetDrizzleEnumType<
	typeof shareLinkVisibilityEnum
>;

export const shareLink = pgTable(
	"share_link",
	{
		id: uuid().default(sql`uuidv7()`).primaryKey().$type<UuidString>(),
		enabled: boolean().default(true).notNull(),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" })
			.$type<UuidString>(),
		// URL-safe random token used by /feed/<token>.ics — unique across rows.
		token: text("token").notNull().unique(),
		// Human label shown in the management UI and used for the .ics filename.
		displayName: text("display_name"),
		updatedAt: timestampTz("updated_at").default(sql`now()`).notNull(),
		expiresAt: timestampTz("expires_at"),
	},
	(table) => [
		index("idx_share_link_user").using("btree", table.userId.asc().nullsLast()),
	],
);

export const shareLinkCalendars = pgTable(
	"share_link_calendars",
	{
		shareLinkId: uuid("share_link_id")
			.notNull()
			.references(() => shareLink.id, { onDelete: "cascade" })
			.$type<UuidString>(),
		calendarId: uuid("calendar_id")
			.notNull()
			.references(() => davCollection.id, { onDelete: "cascade" })
			.$type<UuidString>(),
		visibility: text("visibility").notNull().$type<ShareLinkVisibility>(),
		// Opts this calendar into the public, unauthenticated /embed/<token>
		// calendar widget (see EmbedConfig). Independent of the .ics feed —
		// disabling this leaves the feed itself unaffected. Off by default.
		embedEnabled: boolean("embed_enabled").default(false).notNull(),
	},
	(table) => [
		primaryKey({
			columns: [table.shareLinkId, table.calendarId],
			name: "share_link_calendars_pkey",
		}),
		index("idx_share_link_calendars_calendar").using(
			"btree",
			table.calendarId.asc().nullsLast(),
		),
		check("share_link_visibility_check", shareLinkVisibilityEnum.sql),
	],
);
