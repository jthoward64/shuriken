// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { InferSelectModel, SQL } from "drizzle-orm";
import { eq, inArray } from "drizzle-orm";
import { Effect, Layer, Match, Metric, Option, Schema } from "effect";
import { isKnownIcalProperty } from "#src/data/icalendar/known.ts";
import {
	type IrComponent,
	type IrParameter,
	type IrProperty,
	type IrValue,
	StructuredFieldsSchema,
} from "#src/data/ir.ts";
import { isKnownVcardProperty } from "#src/data/vcard/known.ts";
import { DatabaseClient, type DbClient } from "#src/db/client.ts";
import {
	type DatetimeListItem,
	davComponent,
	davParameter,
	davProperty,
	type EntityType,
} from "#src/db/drizzle/schema/index.ts";
import { preparedQuery, runDbQuery } from "#src/db/query.ts";
import { uuidv7At } from "#src/db/uuidv7.ts";
import type { DatabaseError } from "#src/domain/errors.ts";
import {
	ComponentId,
	type EntityId,
	type UuidString,
} from "#src/domain/ids.ts";
import {
	repoQueryDurationMs,
	trackDuration,
} from "#src/observability/metrics.ts";
import { traced } from "#src/observability/traced.ts";
import { ComponentRepository } from "./repository.ts";

// ---------------------------------------------------------------------------
// Type aliases for row types
// ---------------------------------------------------------------------------

// The columns tree assembly reads; ordinals only order the queries
const componentColumns = {
	id: davComponent.id,
	entityId: davComponent.entityId,
	parentComponentId: davComponent.parentComponentId,
	name: davComponent.name,
};
const propertyColumns = {
	id: davProperty.id,
	componentId: davProperty.componentId,
	name: davProperty.name,
	valueType: davProperty.valueType,
	valueText: davProperty.valueText,
	valueInt: davProperty.valueInt,
	valueFloat: davProperty.valueFloat,
	valueBool: davProperty.valueBool,
	valueDate: davProperty.valueDate,
	valueTstz: davProperty.valueTstz,
	valuePlainDatetime: davProperty.valuePlainDatetime,
	valueBytes: davProperty.valueBytes,
	valueJson: davProperty.valueJson,
	valueTextArray: davProperty.valueTextArray,
	valueDateArray: davProperty.valueDateArray,
	valueDatetimeList: davProperty.valueDatetimeList,
	valueInterval: davProperty.valueInterval,
};
const parameterColumns = {
	propertyId: davParameter.propertyId,
	name: davParameter.name,
	value: davParameter.value,
};

type ComponentRow = Pick<
	InferSelectModel<typeof davComponent>,
	keyof typeof componentColumns
>;
type PropertyRow = Pick<
	InferSelectModel<typeof davProperty>,
	keyof typeof propertyColumns
>;
type ParameterRow = Pick<
	InferSelectModel<typeof davParameter>,
	keyof typeof parameterColumns
>;

// ---------------------------------------------------------------------------
// irValueToDbColumns — maps an IrValue to the single DB value column to set.
// All other value columns remain unset (undefined = omitted from insert).
// ---------------------------------------------------------------------------

interface PropertyValueColumns {
	readonly valueText?: string | null;
	readonly valueInt?: number | null;
	readonly valueFloat?: number | null;
	readonly valueBool?: boolean | null;
	readonly valueDate?: Temporal.PlainDate | null;
	readonly valueTstz?: Temporal.Instant | null;
	readonly valuePlainDatetime?: Temporal.PlainDateTime | null;
	readonly valueBytes?: Uint8Array | null;
	readonly valueJson?: unknown;
	readonly valueTextArray?: Array<string> | null;
	readonly valueDateArray?: Array<Temporal.PlainDate> | null;
	// DATE_TIME_LIST: array of wall-clock + nullable zone (floating = NULL zone).
	// The datetimeList customType maps these ⇄ Temporal values.
	readonly valueDatetimeList?: ReadonlyArray<DatetimeListItem> | null;
	readonly valueInterval?: string | null;
}

const irValueToDbColumns = (value: IrValue): PropertyValueColumns =>
	Match.value(value).pipe(
		Match.when(
			{
				type: Match.is(
					"TEXT",
					"DURATION",
					"URI",
					"UTC_OFFSET",
					"TIME",
					"DATE_AND_OR_TIME",
					"RECUR",
					"CAL_ADDRESS",
					"PERIOD",
				),
			},
			(v): PropertyValueColumns => ({ valueText: v.value }),
		),
		Match.when({ type: "INTEGER" }, (v) => ({ valueInt: v.value })),
		Match.when({ type: "FLOAT" }, (v) => ({ valueFloat: v.value })),
		Match.when({ type: "BOOLEAN" }, (v) => ({ valueBool: v.value })),
		Match.when({ type: "DATE" }, (v) => ({ valueDate: v.value })),
		Match.when({ type: "DATE_TIME" }, (v) => ({
			valueTstz: v.value.toInstant(),
		})),
		Match.when({ type: "PLAIN_DATE_TIME" }, (v) => ({
			valuePlainDatetime: v.value,
		})),
		Match.when({ type: "BINARY" }, (v) => ({
			valueBytes: v.value,
		})),
		Match.when({ type: "JSON" }, (v) => ({ valueJson: v.value })),
		Match.when({ type: "STRUCTURED" }, (v) => ({ valueJson: v.value })),
		Match.when(
			{ type: Match.is("TEXT_LIST", "PERIOD_LIST") },
			(v): PropertyValueColumns => ({
				valueTextArray: v.value as Array<string>,
			}),
		),
		Match.when({ type: "DATE_LIST" }, (v) => ({
			valueDateArray: v.value as Array<Temporal.PlainDate>,
		})),
		// The datetimeList customType serializes each ZonedDateTime/PlainDateTime
		// to the composite wire form (wall + nullable zone).
		Match.when({ type: "DATE_TIME_LIST" }, (v) => ({
			valueDatetimeList: v.value,
		})),
		Match.when(
			{ type: Match.is("DURATION_INTERVAL", "UTC_OFFSET_INTERVAL") },
			(v): PropertyValueColumns => ({ valueInterval: v.value }),
		),
		Match.exhaustive,
	);

// ---------------------------------------------------------------------------
// dbColumnsToIrValue — reconstructs an IrValue from a loaded property row.
// For DATE_TIME / DATE_TIME_LIST, the TZID parameter value is used to
// reconstruct the correct ZonedDateTime timezone.
// ---------------------------------------------------------------------------

/** Text-backed value types all read from the same column. */
const TEXT_BACKED = Match.is(
	"TEXT",
	"DURATION",
	"URI",
	"UTC_OFFSET",
	"TIME",
	"DATE_AND_OR_TIME",
	"RECUR",
	"CAL_ADDRESS",
	"PERIOD",
);

// Throws on a value_json that is not an array of string arrays
const decodeStructuredFields = Schema.decodeUnknownSync(StructuredFieldsSchema);

/** Fails loudly rather than silently substituting a value the row never held. */
const requireColumn = <A>(value: A | null | undefined, what: string): A => {
	if (value === null || value === undefined) {
		throw new Error(`${what}`);
	}
	return value;
};

const dbColumnsToIrValue = (
	row: PropertyRow,
	parameters: ReadonlyArray<IrParameter>,
): IrValue => {
	const tzid = parameters.find((p) => p.name === "TZID")?.value;

	return Match.value(row.valueType).pipe(
		Match.when(
			TEXT_BACKED,
			(type): IrValue => ({ type, value: row.valueText ?? "" }),
		),
		Match.when("INTEGER", (type) => ({ type, value: row.valueInt ?? 0 })),
		Match.when("FLOAT", (type) => ({ type, value: row.valueFloat ?? 0 })),
		Match.when("BOOLEAN", (type) => ({ type, value: row.valueBool ?? false })),
		Match.when("DATE", (type) => ({
			type,
			value: requireColumn(row.valueDate, "DATE property missing valueDate"),
		})),
		Match.when("DATE_TIME", (type) => ({
			type,
			value: requireColumn(
				row.valueTstz,
				"DATE_TIME property missing valueTstz",
			).toZonedDateTimeISO(tzid ?? "UTC"),
		})),
		Match.when("PLAIN_DATE_TIME", (type) => ({
			type,
			value: requireColumn(
				row.valuePlainDatetime,
				"PLAIN_DATE_TIME property missing valuePlainDatetime",
			),
		})),
		Match.when("BINARY", (type) => ({
			type,
			value: new Uint8Array(
				requireColumn(row.valueBytes, "BINARY property missing valueBytes"),
			).slice() as Uint8Array<ArrayBuffer>,
		})),
		Match.when("JSON", (type) => ({ type, value: row.valueJson })),
		Match.when("STRUCTURED", (type) => ({
			type,
			value: decodeStructuredFields(
				requireColumn(row.valueJson, "STRUCTURED property missing valueJson"),
			),
		})),
		Match.when(
			Match.is("TEXT_LIST", "PERIOD_LIST"),
			(type): IrValue => ({ type, value: row.valueTextArray ?? [] }),
		),
		Match.when("DATE_LIST", (type) => ({
			type,
			value: row.valueDateArray ?? [],
		})),
		// The customType already mapped the composite array back to
		// ZonedDateTime/PlainDateTime items.
		Match.when("DATE_TIME_LIST", (type) => ({
			type,
			value: row.valueDatetimeList ?? [],
		})),
		Match.when(
			Match.is("DURATION_INTERVAL", "UTC_OFFSET_INTERVAL"),
			(type): IrValue => ({ type, value: row.valueInterval ?? "" }),
		),
		Match.orElse((type: string) => {
			throw new Error(`Unknown valueType: ${type}`);
		}),
	);
};

// Rows of a tree in insertion order, ids assigned up front
interface TreeRows {
	readonly components: Array<typeof davComponent.$inferInsert>;
	readonly properties: Array<typeof davProperty.$inferInsert>;
	readonly parameters: Array<typeof davParameter.$inferInsert>;
}

/** A tree's rows with ids from `newId`, and the root component's id */
const collectTreeRows = (
	entityId: EntityId,
	root: IrComponent,
	newId: () => UuidString,
): { readonly rows: TreeRows; readonly rootId: UuidString } => {
	const rows: TreeRows = { components: [], properties: [], parameters: [] };
	const collect = (
		component: IrComponent,
		parentComponentId: UuidString | null,
		ordinal: number,
	): UuidString => {
		const id = newId();
		rows.components.push({
			id,
			entityId,
			parentComponentId,
			name: component.name,
			ordinal,
		});
		component.properties.forEach((prop, propOrdinal) => {
			const propertyId = newId();
			const valueColumns = irValueToDbColumns(prop.value);
			rows.properties.push({
				id: propertyId,
				componentId: id,
				name: prop.name,
				valueType: prop.value.type,
				ordinal: propOrdinal,
				...valueColumns,
			});
			prop.parameters.forEach((param, paramOrdinal) => {
				rows.parameters.push({
					propertyId,
					name: param.name,
					value: param.value,
					ordinal: paramOrdinal,
				});
			});
		});
		component.components.forEach((child, childOrdinal) => {
			collect(child, id, childOrdinal);
		});
		return id;
	};
	return { rows, rootId: collect(root, null, 0) };
};

// Rows per multi-row INSERT, well under Postgres's 65535 bind parameters
const INSERT_CHUNK_ROWS = 500;

const chunks = <A>(rows: ReadonlyArray<A>): Array<ReadonlyArray<A>> => {
	const out: Array<ReadonlyArray<A>> = [];
	for (let i = 0; i < rows.length; i += INSERT_CHUNK_ROWS) {
		out.push(rows.slice(i, i + INSERT_CHUNK_ROWS));
	}
	return out;
};

/** Writes a tree's rows with one multi-row INSERT per table, parents first */
const insertTreeRows = (
	rows: TreeRows,
): Effect.Effect<void, DatabaseError, DatabaseClient> =>
	Effect.forEach(
		[
			...chunks(rows.components).map((chunk) =>
				runDbQuery((db) => db.insert(davComponent).values([...chunk])),
			),
			...chunks(rows.properties).map((chunk) =>
				runDbQuery((db) => db.insert(davProperty).values([...chunk])),
			),
			...chunks(rows.parameters).map((chunk) =>
				runDbQuery((db) => db.insert(davParameter).values([...chunk])),
			),
		],
		(insert) => insert,
		{ discard: true },
	);

const compDuration = repoQueryDurationMs.pipe(
	Metric.withAttributes({ "repo.entity": "component" }),
);

/** The component-repository timer, tagged with the operation being measured. */
const opDuration = (operation: string) =>
	compDuration.pipe(Metric.withAttributes({ "repo.operation": operation }));

const insertTree = traced("ComponentRepository.insertTree")(
	function* (entityId: EntityId, root: IrComponent) {
		yield* Effect.annotateCurrentSpan({ "entity.id": entityId });
		yield* Effect.logTrace("repo.component.insertTree", { entityId });
		const epochMs = Temporal.Now.instant().epochMilliseconds;
		const { rows, rootId } = collectTreeRows(entityId, root, () =>
			uuidv7At(epochMs),
		);
		return yield* insertTreeRows(rows).pipe(
			Effect.map(() => ComponentId(rootId)),
			trackDuration(opDuration("insertTree")),
		);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.component.insertTree failed", e.cause),
	),
);

// ---------------------------------------------------------------------------
// loadTree — three separate queries then in-memory tree reconstruction
// ---------------------------------------------------------------------------

const buildIrComponent = (
	compRow: ComponentRow,
	childrenByParentId: Map<string, Array<ComponentRow>>,
	propertiesByCompId: Map<string, Array<IrProperty>>,
): IrComponent => {
	const properties = propertiesByCompId.get(compRow.id) ?? [];
	const children = (childrenByParentId.get(compRow.id) ?? []).map((child) =>
		buildIrComponent(child, childrenByParentId, propertiesByCompId),
	);
	return { name: compRow.name, properties, components: children };
};

// Build the componentId → IrProperty[] map from flat property + parameter rows.
// Component ids and property ids are globally unique, so a single shared index
// works whether the rows came from one entity or many (batch load).
const indexProperties = (
	properties: Array<PropertyRow>,
	parameters: Array<ParameterRow>,
	isKnown: (name: string) => boolean,
): Map<string, Array<IrProperty>> => {
	const paramsByPropId = new Map<string, Array<IrParameter>>();
	for (const param of parameters) {
		const list = paramsByPropId.get(param.propertyId) ?? [];
		list.push({ name: param.name, value: param.value });
		paramsByPropId.set(param.propertyId, list);
	}

	const propertiesByCompId = new Map<string, Array<IrProperty>>();
	for (const propRow of properties) {
		const irParams = paramsByPropId.get(propRow.id) ?? [];
		const irProp: IrProperty = {
			name: propRow.name,
			parameters: irParams,
			value: dbColumnsToIrValue(propRow, irParams),
			isKnown: isKnown(propRow.name),
		};
		const list = propertiesByCompId.get(propRow.componentId) ?? [];
		list.push(irProp);
		propertiesByCompId.set(propRow.componentId, list);
	}
	return propertiesByCompId;
};

interface PropertyRows {
	readonly properties: Array<PropertyRow>;
	readonly parameters: Array<ParameterRow>;
}

// Properties of the components matching `entityFilter`, with their
// parameters. Shared by loadTree/loadTreesByIds.
const propertyRowsQuery = (db: DbClient, entityFilter: SQL) =>
	db
		.select({ property: propertyColumns, parameter: parameterColumns })
		.from(davProperty)
		.leftJoin(davParameter, eq(davParameter.propertyId, davProperty.id))
		.where(
			inArray(
				davProperty.componentId,
				db
					.select({ id: davComponent.id })
					.from(davComponent)
					.where(entityFilter),
			),
		)
		.orderBy(davProperty.ordinal, davProperty.id, davParameter.ordinal);

// Splits joined property/parameter rows, ordered by property, into the two lists
const toPropertyRows = (
	rows: ReadonlyArray<{
		readonly property: PropertyRow;
		readonly parameter: ParameterRow | null;
	}>,
): PropertyRows => {
	const properties: Array<PropertyRow> = [];
	const parameters: Array<ParameterRow> = [];
	for (const { property, parameter } of rows) {
		if (properties.at(-1)?.id !== property.id) {
			properties.push(property);
		}
		if (parameter !== null) {
			parameters.push(parameter);
		}
	}
	return { properties, parameters };
};

const loadPropertyRows = (
	entityFilter: SQL,
): Effect.Effect<PropertyRows, DatabaseError, DatabaseClient> =>
	runDbQuery((db) => propertyRowsQuery(db, entityFilter)).pipe(
		Effect.map(toPropertyRows),
	);

const entityComponents = preparedQuery(["entityId"], (db, p) =>
	db
		.select(componentColumns)
		.from(davComponent)
		.where(eq(davComponent.entityId, p("entityId")))
		.orderBy(davComponent.ordinal)
		.prepare(),
);

const entityPropertyRows = preparedQuery(["entityId"], (db, p) =>
	propertyRowsQuery(db, eq(davComponent.entityId, p("entityId"))).prepare(),
);

// Reconstruct one entity's tree from its component rows plus the shared
// property index. Returns none if the entity has no root component.
const assembleTree = (
	components: Array<ComponentRow>,
	propertiesByCompId: Map<string, Array<IrProperty>>,
): Option.Option<IrComponent> => {
	const childrenByParentId = new Map<string, Array<ComponentRow>>();
	let rootComp: ComponentRow | undefined;
	for (const comp of components) {
		if (comp.parentComponentId === null) {
			rootComp = comp;
		} else {
			const list = childrenByParentId.get(comp.parentComponentId) ?? [];
			list.push(comp);
			childrenByParentId.set(comp.parentComponentId, list);
		}
	}
	if (!rootComp) {
		return Option.none<IrComponent>();
	}
	return Option.some(
		buildIrComponent(rootComp, childrenByParentId, propertiesByCompId),
	);
};

const loadTree = traced("ComponentRepository.loadTree")(
	function* (entityId: EntityId, entityType: EntityType) {
		yield* Effect.annotateCurrentSpan({
			"entity.id": entityId,
			"entity.type": entityType,
		});
		yield* Effect.logTrace("repo.component.loadTree", { entityId, entityType });
		const isKnown =
			entityType === "icalendar" ? isKnownIcalProperty : isKnownVcardProperty;

		const { components, rows } = yield* Effect.all(
			{
				components: entityComponents({ entityId }),
				rows: entityPropertyRows({ entityId }).pipe(Effect.map(toPropertyRows)),
			},
			{ concurrency: "unbounded" },
		);
		if (components.length === 0) {
			return Option.none<IrComponent>();
		}

		const propertiesByCompId = indexProperties(
			rows.properties,
			rows.parameters,
			isKnown,
		);
		return assembleTree(components, propertiesByCompId);
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.component.loadTree failed", e.cause),
	),
);

// ---------------------------------------------------------------------------
// loadTreesByIds — batch variant: 2 concurrent queries for any number of entities
// ---------------------------------------------------------------------------

const loadTreesByIds = traced("ComponentRepository.loadTreesByIds")(
	function* (entityIds: ReadonlyArray<EntityId>, entityType: EntityType) {
		yield* Effect.annotateCurrentSpan({
			"entity.count": entityIds.length,
			"entity.type": entityType,
		});
		yield* Effect.logTrace("repo.component.loadTreesByIds", {
			count: entityIds.length,
			entityType,
		});

		const result = new Map<EntityId, IrComponent>();
		if (entityIds.length === 0) {
			return result as ReadonlyMap<EntityId, IrComponent>;
		}

		const isKnown =
			entityType === "icalendar" ? isKnownIcalProperty : isKnownVcardProperty;

		const entityFilter = inArray(
			davComponent.entityId,
			entityIds as Array<EntityId>,
		);
		const { components, rows } = yield* Effect.all(
			{
				components: runDbQuery((db) =>
					db
						.select(componentColumns)
						.from(davComponent)
						.where(entityFilter)
						.orderBy(davComponent.ordinal),
				),
				rows: loadPropertyRows(entityFilter),
			},
			{ concurrency: "unbounded" },
		);
		if (components.length === 0) {
			return result as ReadonlyMap<EntityId, IrComponent>;
		}

		const propertiesByCompId = indexProperties(
			rows.properties,
			rows.parameters,
			isKnown,
		);

		// Partition components by their owning entity, then assemble each tree.
		const componentsByEntity = new Map<string, Array<ComponentRow>>();
		for (const comp of components) {
			const list = componentsByEntity.get(comp.entityId) ?? [];
			list.push(comp);
			componentsByEntity.set(comp.entityId, list);
		}
		for (const [eid, comps] of componentsByEntity) {
			const tree = assembleTree(comps, propertiesByCompId);
			if (Option.isSome(tree)) {
				result.set(eid as EntityId, tree.value);
			}
		}
		return result as ReadonlyMap<EntityId, IrComponent>;
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.component.loadTreesByIds failed", e.cause),
	),
);

// ---------------------------------------------------------------------------
// deleteByEntity — delete an entity's component tree
// ---------------------------------------------------------------------------

const deleteByEntity = traced("ComponentRepository.deleteByEntity")(
	function* (entityId: EntityId) {
		yield* Effect.annotateCurrentSpan({ "entity.id": entityId });
		yield* Effect.logTrace("repo.component.deleteByEntity", { entityId });
		return yield* runDbQuery((db) =>
			db.delete(davComponent).where(eq(davComponent.entityId, entityId)),
		).pipe(Effect.asVoid, trackDuration(opDuration("deleteByEntity")));
	},
	Effect.tapError((e) =>
		Effect.logWarning("repo.component.deleteByEntity failed", e.cause),
	),
);

// ---------------------------------------------------------------------------
// ComponentRepositoryLive
// ---------------------------------------------------------------------------

export const ComponentRepositoryLive = Layer.effect(
	ComponentRepository,
	Effect.gen(function* () {
		const dc = yield* DatabaseClient;
		const run = <A, E>(
			e: Effect.Effect<A, E, DatabaseClient>,
		): Effect.Effect<A, E> => Effect.provideService(e, DatabaseClient, dc);
		return {
			insertTree: (...args: Parameters<typeof insertTree>) =>
				run(insertTree(...args)),
			loadTree: (...args: Parameters<typeof loadTree>) =>
				run(loadTree(...args)),
			loadTreesByIds: (...args: Parameters<typeof loadTreesByIds>) =>
				run(loadTreesByIds(...args)),
			deleteByEntity: (...args: Parameters<typeof deleteByEntity>) =>
				run(deleteByEntity(...args)),
		};
	}),
);
