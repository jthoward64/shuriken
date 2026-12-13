// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Effect, Layer } from "effect";
import { DatabaseClient } from "#src/db/client.ts";
import { withTransaction } from "#src/db/transaction.ts";
import { CollectionId, PrincipalId } from "#src/domain/ids.ts";
import { Slug } from "#src/domain/types/path.ts";
import {
	GROUPS_VIRTUAL_RESOURCE_ID,
	USERS_VIRTUAL_RESOURCE_ID,
} from "#src/domain/virtual-resources.ts";
import { traced } from "#src/observability/traced.ts";
import {
	AclRepository,
	type AclRepositoryShape,
} from "#src/services/acl/repository.ts";
import {
	CollectionService,
	type CollectionServiceShape,
} from "#src/services/collection/service.ts";
import { virtualGrants } from "#src/services/role/policy.ts";
import {
	UserService,
	type UserServiceShape,
} from "#src/services/user/service.ts";
import { ProvisioningService, type ProvisionUserInput } from "./service.ts";

// ---------------------------------------------------------------------------
// ProvisioningService — live implementation
// ---------------------------------------------------------------------------

/** Creates a user plus the collections and ACEs every principal must have. */
const provisionUserTree = traced("ProvisioningService.provisionTree")(
	function* (
		services: {
			readonly users: UserServiceShape;
			readonly collections: CollectionServiceShape;
			readonly acl: AclRepositoryShape;
		},
		input: ProvisionUserInput,
	) {
		const user = yield* services.users.create({
			slug: input.slug,
			email: input.email,
			displayName: input.name,
			credentials: input.credentials,
			role: input.role,
		});

		const principalId = PrincipalId(user.principal.id);

		const calendar = yield* services.collections.create({
			ownerPrincipalId: principalId,
			collectionType: "calendar",
			slug: Slug("primary"),
			displayName: "Primary Calendar",
			supportedComponents: ["VEVENT", "VTODO", "VJOURNAL"],
		});

		const addressBook = yield* services.collections.create({
			ownerPrincipalId: principalId,
			collectionType: "addressbook",
			slug: Slug("primary"),
			displayName: "Primary Address Book",
			supportedComponents: ["VCARD"],
		});

		// RFC 6638 §2.2: each CalDAV principal must have a scheduling inbox and outbox.
		// Point the inbox's schedule-default-calendar (RFC 6638 §9.2) at the
		// primary calendar so incoming iTIP REQUESTs are auto-placed there
		// (§3.4.2). Without this the inbox has no default calendar and
		// auto-scheduling silently no-ops for every user.
		const inbox = yield* services.collections.create({
			ownerPrincipalId: principalId,
			collectionType: "inbox",
			slug: Slug("inbox"),
			displayName: "Scheduling Inbox",
			scheduleDefaultCalendarId: CollectionId(calendar.id),
		});

		const outbox = yield* services.collections.create({
			ownerPrincipalId: principalId,
			collectionType: "outbox",
			slug: Slug("outbox"),
			displayName: "Scheduling Outbox",
		});

		// Server-managed Birthdays calendar. Marked auto-managed
		// so DAV mutations are rejected; the BirthdayService
		// scheduler regenerates its contents from BDAY props on
		// the user's vCards.
		yield* services.collections.create({
			ownerPrincipalId: principalId,
			collectionType: "calendar",
			slug: Slug("birthdays"),
			displayName: "Birthdays",
			supportedComponents: ["VEVENT"],
			autoManagedKind: "birthdays",
		});

		// Grant the owner full access to their own principal resource.
		// This is the root of the ACL inheritance hierarchy; all collection
		// and instance ACEs inherit from the owner principal's ACL.
		yield* services.acl.grantAce({
			resourceType: "principal",
			resourceId: principalId,
			principalType: "principal",
			principalId,
			privilege: "DAV:all",
			grantDeny: "grant",
			protected: true,
			ordinal: 0,
		});

		// Apply role-driven virtual-resource grants. Same set is
		// re-applied by `ensureAdminAces` if the role is later
		// changed, so we only need it here for the initial create.
		let ordinal = 10;
		for (const grant of virtualGrants(input.role ?? "normal")) {
			yield* services.acl.grantAce({
				resourceType: grant.resourceType,
				resourceId: grant.resourceId,
				principalType: "principal",
				principalId,
				privilege: grant.privilege,
				grantDeny: "grant",
				protected: true,
				ordinal,
			});
			ordinal += 10;
		}

		return { user, calendar, addressBook, inbox, outbox };
	},
);

export const ProvisioningServiceLive = Layer.effect(
	ProvisioningService,
	Effect.gen(function* () {
		const users = yield* UserService;
		const collections = yield* CollectionService;
		const acl = yield* AclRepository;
		const db = yield* DatabaseClient;

		return {
			provisionUser: traced("ProvisioningService.provisionUser")(function* (
				input: ProvisionUserInput,
			) {
				yield* Effect.annotateCurrentSpan({
					"user.slug": input.slug,
					"user.email": input.email,
				});
				yield* Effect.logInfo("provisioning user", { email: input.email });

				const result = yield* withTransaction(
					provisionUserTree({ users, collections, acl }, input),
				).pipe(Effect.provideService(DatabaseClient, db));

				yield* Effect.logInfo("user provisioned", {
					email: input.email,
					userId: result.user.user.id,
				});

				return result;
			}),

			ensureAdminAces: traced("ProvisioningService.ensureAdminAces")(function* (
				principalId: PrincipalId,
			) {
				yield* Effect.logDebug("ensuring admin virtual resource ACEs", {
					principalId,
				});
				for (const resourceId of [
					USERS_VIRTUAL_RESOURCE_ID,
					GROUPS_VIRTUAL_RESOURCE_ID,
				]) {
					const has = yield* acl.hasPrivilege(
						[principalId],
						{ resourceId, resourceType: "virtual" },
						["DAV:all"],
						true,
					);
					if (!has) {
						yield* acl.grantAce({
							resourceType: "virtual",
							resourceId,
							principalType: "principal",
							principalId,
							privilege: "DAV:all",
							grantDeny: "grant",
							protected: true,
							ordinal: 0,
						});
						yield* Effect.logInfo("granted DAV:all on virtual resource", {
							principalId,
							resourceId,
						});
					}
				}
			}),
		};
	}),
);
