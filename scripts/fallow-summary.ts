// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// biome-ignore-all lint/plugin: plain CLI script with no Effect; the linteffect rules flag its try/catch and JSON use regardless

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const FALLOW_VERSION = "3.27.0";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOLING_TSCONFIG = "tsconfig.json";
// Room for fallow's largest JSON report
const MAX_REPORT_BYTES = 268_435_456; // 256 MiB
const TOP_N = 5;
const TOP_PENALTIES = 3;
const LABEL_WIDTH = 13;
const PAYOFF_WIDTH = 5;
const LINES_WIDTH = 4;
const COUNT_WIDTH = 3;
const SEVERITY_WIDTH = 6;
const SIMILARITY_DP = 3;
const LEADING_UNDERSCORE = /^_+/u;
const SNAKE_BOUNDARY = /_([a-z0-9])/gu;
const LEADING_DOT_SLASH = /^\.\//u;
const CAMEL_BOUNDARY = /([A-Z])/gu;

// Only the fields this digest reads are declared; fallow's reports carry far more
interface DeadCodeReport {
	summary: { unusedExports: number; unusedTypes: number };
	unusedFiles: Array<{ path: string }>;
	unusedExports: Array<{ path: string }>;
	circularDependencies: Array<unknown>;
	boundaryViolations: Array<unknown>;
	duplicateExports: Array<unknown>;
	meta?: {
		typeAware?: {
			identity: { completeness: string };
			queries: Array<{ status: string }>;
		};
	};
}

interface DupesReport {
	stats: {
		duplicatedLines: number;
		duplicationPercentage: number;
		filesWithClones: number;
		cloneGroups: number;
		cloneFamilies: number;
	};
	cloneFamilies: Array<{
		files: Array<string>;
		totalDuplicatedLines: number;
		groups: Array<unknown>;
	}>;
	mirroredDirectories: Array<{
		dirA: string;
		dirB: string;
		totalLines: number;
	}>;
}

interface HealthReport {
	healthScore: {
		score: number;
		grade: string;
		penalties: Record<string, number>;
	};
	vitalSigns: {
		totalLoc: number;
		maintainabilityAvg: number;
		counts: { totalFiles: number };
	};
	summary: { functionsAboveThreshold: number };
	largeFunctions: Array<unknown>;
	targets: Array<{
		path: string;
		recommendation: string;
		category: string;
		efficiency: number;
	}>;
}

interface SecurityReport {
	securityFindings: Array<{
		category: string;
		severity: string;
		path: string;
		line: number;
		cwe: number;
		reachability: { reachableFromEntry: boolean };
	}>;
}

interface FlagsReport {
	totalFlags: number;
}

interface SimilarReport {
	completion: { status: string };
	candidates: Array<{
		left: { path: string; name: string };
		right: { path: string; name: string };
		similarity: number;
		similarityBand: string;
	}>;
}

/// Rewrites fallow's snake_case wire keys to the camelCase the report interfaces declare
function camelizeKeys(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(camelizeKeys);
	}
	if (value === null || typeof value !== "object") {
		return value;
	}
	const out: Record<string, unknown> = {};
	for (const [key, nested] of Object.entries(value)) {
		const camel = key
			.replace(LEADING_UNDERSCORE, "")
			.replace(SNAKE_BOUNDARY, (_match, char: string) => char.toUpperCase());
		out[camel] = camelizeKeys(nested);
	}
	return out;
}

// Progress goes to stderr so a redirected stdout holds only the digest
function step(label: string): void {
	console.error(`  … ${label}`);
}

/// Runs one fallow subcommand and returns its report with camelCase keys
async function runFallow<T>(args: Array<string>): Promise<T> {
	const { stdout, stderr } = await new Promise<{
		stdout: string;
		stderr: string;
	}>((resolve) => {
		execFile(
			"bunx",
			[`fallow@${FALLOW_VERSION}`, ...args, "--format", "json"],
			{ cwd: ROOT, maxBuffer: MAX_REPORT_BYTES },
			// dead-code and health exit 1 merely because findings exist, so the exit status is ignored
			(_error, out, err) => resolve({ stdout: out, stderr: err }),
		);
	});
	try {
		// a parseable report is the success signal
		return camelizeKeys(JSON.parse(stdout)) as T;
	} catch {
		console.error(`\nfallow ${args.join(" ")} produced no report:\n`);
		console.error(stderr.trimEnd());
		process.exit(1);
	}
}

const num = (value: number): string => value.toLocaleString("en-GB");
const row = (label: string, value: string): void =>
	console.log(`  ${label.padEnd(LABEL_WIDTH)} ${value}`);
const rel = (file: string): string => file.replace(LEADING_DOT_SLASH, "");
const words = (value: string): string => value.replace(/_/gu, " ");
const plural = (count: number, noun: string): string =>
	`${count} ${noun}${count === 1 ? "" : "s"}`;

/// Tallies findings per file, highest first, skipping files that are wholly dead
function topFiles(
	entries: Array<{ path: string }>,
	exclude: Set<string>,
	limit: number,
): Array<[string, number]> {
	const counts = new Map<string, number>();
	for (const entry of entries) {
		if (exclude.has(entry.path)) {
			continue;
		}
		counts.set(entry.path, (counts.get(entry.path) ?? 0) + 1);
	}
	return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

/// Renders a "3 medium · 27 low" style tally in a fixed order
function tally(values: Array<string>, order: Array<string>): string {
	const counts = new Map<string, number>();
	for (const value of values) {
		counts.set(value, (counts.get(value) ?? 0) + 1);
	}
	return order
		.filter((name) => counts.has(name))
		.map((name) => `${counts.get(name)} ${name}`)
		.join(" · ");
}

const withSimilar = process.argv.slice(2).includes("--similar");
const typeAwareArgs = existsSync(path.join(ROOT, TOOLING_TSCONFIG))
	? ["--type-aware", "--type-aware-project", TOOLING_TSCONFIG]
	: [];

console.error(`fallow ${FALLOW_VERSION} — collecting reports`);
if (typeAwareArgs.length === 0) {
	console.error(
		`  (${TOOLING_TSCONFIG} missing: dead-code runs syntactic only)`,
	);
}

step("dead-code");
const dead = await runFallow<DeadCodeReport>(["dead-code", ...typeAwareArgs]);
step("dupes");
const dupes = await runFallow<DupesReport>(["dupes"]);
step("health");
const health = await runFallow<HealthReport>(["health"]);
step("security");
const security = await runFallow<SecurityReport>(["security"]);
step("flags");
const flags = await runFallow<FlagsReport>(["flags"]);
if (withSimilar) {
	step("similar-code");
}
const similar = withSimilar
	? await runFallow<SimilarReport>(["similar-code"])
	: null;
console.error("");

console.log(
	`fallow ${FALLOW_VERSION} · ${num(health.vitalSigns.counts.totalFiles)} files · ${num(health.vitalSigns.totalLoc)} LOC\n`,
);

const penalties = Object.entries(health.healthScore.penalties)
	.filter(([, weight]) => weight > 0)
	.sort((a, b) => b[1] - a[1])
	.slice(0, TOP_PENALTIES)
	.map(
		([name, weight]) =>
			`${name.replace(CAMEL_BOUNDARY, " $1").toLowerCase()} -${weight.toFixed(1)}`,
	)
	.join(", ");
row(
	"health",
	`${health.healthScore.score.toFixed(0)} ${health.healthScore.grade} · maintainability ${health.vitalSigns.maintainabilityAvg.toFixed(1)} · worst: ${penalties}`,
);

const deadFiles = new Set(dead.unusedFiles.map((entry) => entry.path));
const liveExports = dead.unusedExports.filter(
	(entry) => !deadFiles.has(entry.path),
).length;
row(
	"dead code",
	`${deadFiles.size} files · ${liveExports} exports (+${dead.summary.unusedExports - liveExports} inside dead files) · ${dead.summary.unusedTypes} types`,
);

const typeAware = dead.meta?.typeAware;
const confirmed = typeAware?.queries.filter(
	(query) => query.status === "complete",
).length;
row(
	"",
	typeAware
		? `type-aware ${typeAware.identity.completeness} (${confirmed}/${typeAware.queries.length} queries confirmed)`
		: "syntactic only",
);
row(
	"structure",
	`${dead.circularDependencies.length} cycles · ${dead.boundaryViolations.length} boundary violations · ${dead.duplicateExports.length} clashing export names`,
);
row(
	"duplication",
	`${dupes.stats.duplicationPercentage.toFixed(1)}% · ${num(dupes.stats.duplicatedLines)} lines across ${dupes.stats.filesWithClones} files · ${dupes.stats.cloneGroups} groups · ${dupes.stats.cloneFamilies} families`,
);
row(
	"security",
	`${security.securityFindings.length} candidates — ${tally(
		security.securityFindings.map((finding) => finding.severity),
		["critical", "high", "medium", "low"],
	)}`,
);
row(
	"complexity",
	`${health.summary.functionsAboveThreshold} functions over threshold · ${health.largeFunctions.length} over 60 LOC`,
);
row("flags", flags.totalFlags === 0 ? "none" : `${flags.totalFlags} detected`);
row(
	"similar code",
	similar
		? `${num(similar.candidates.length)} pairs (${similar.completion.status}) — ${tally(
				similar.candidates.map((candidate) => candidate.similarityBand),
				["very-high", "high", "moderate"],
			)}`
		: "skipped (pass --similar)",
);

console.log("\n● Refactoring targets by payoff");
for (const target of health.targets.slice(0, TOP_N)) {
	console.log(
		`  ${target.efficiency.toFixed(1).padStart(PAYOFF_WIDTH)}  ${rel(target.path)}`,
	);
	console.log(`         ${words(target.category)} — ${target.recommendation}`);
}

console.log("\n● Largest duplication clusters");
for (const family of [...dupes.cloneFamilies]
	.sort((a, b) => b.totalDuplicatedLines - a.totalDuplicatedLines)
	.slice(0, TOP_N)) {
	console.log(
		`  ${String(family.totalDuplicatedLines).padStart(LINES_WIDTH)} lines  ${plural(family.groups.length, "group")}  ${family.files.map(rel).join(" ↔ ")}`,
	);
}
for (const mirror of dupes.mirroredDirectories) {
	console.log(
		`  mirrored dirs  ${rel(mirror.dirA)} ↔ ${rel(mirror.dirB)} (${mirror.totalLines} lines)`,
	);
}

console.log("\n● Most dead exports, excluding wholly dead files");
for (const [file, count] of topFiles(dead.unusedExports, deadFiles, TOP_N)) {
	console.log(`  ${String(count).padStart(COUNT_WIDTH)}  ${rel(file)}`);
}

const notable = security.securityFindings.filter(
	(finding) => finding.severity !== "low",
);
if (notable.length > 0) {
	console.log("\n● Security candidates above low");
	for (const finding of notable) {
		const reach = finding.reachability.reachableFromEntry
			? "reachable"
			: "unreachable";
		console.log(
			`  ${finding.severity.padEnd(SEVERITY_WIDTH)} ${words(finding.category)} (CWE-${finding.cwe}) ${rel(finding.path)}:${finding.line} — ${reach}`,
		);
	}
}

if (similar) {
	console.log("\n● Closest cross-file function pairs");
	const seen = new Set<string>();
	for (const candidate of [...similar.candidates].sort(
		(a, b) => b.similarity - a.similarity,
	)) {
		if (candidate.left.path === candidate.right.path) {
			continue;
		}
		const key = [candidate.left.path, candidate.right.path]
			.sort((a, b) => a.localeCompare(b))
			.join("|");
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		console.log(
			`  ${candidate.similarity.toFixed(SIMILARITY_DP)}  ${candidate.left.name} ${rel(candidate.left.path)} ↔ ${candidate.right.name} ${rel(candidate.right.path)}`,
		);
		if (seen.size >= TOP_N) {
			break;
		}
	}
}

console.log("");
