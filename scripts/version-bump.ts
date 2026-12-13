// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// biome-ignore-all lint/plugin: plain CLI script with no Effect; the linteffect rules flag its try/catch and JSON use regardless
import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";

const PACKAGE_JSON = new URL("../package.json", import.meta.url);
const CHART_YAML = new URL("../helm/shuriken/Chart.yaml", import.meta.url);

const packageJson = await readFile(PACKAGE_JSON, "utf8");
const chartYaml = await readFile(CHART_YAML, "utf8");

const packageJsonVersion = JSON.parse(packageJson).version;
const chartYamlVersion = chartYaml.match(/version:\s*(\d+\.\d+\.\d+)/u)?.[1];

const bumpType = prompt(
	"Bump type (major = 1, minor = 2, patch = 3, custom = 4): ",
);

const [major, minor, patch] = packageJsonVersion.split(".").map(Number);
let newVersion: string;

switch (bumpType) {
	case "1":
		newVersion = `${major + 1}.0.0`;
		break;
	case "2":
		newVersion = `${major}.${minor + 1}.0`;
		break;
	case "3":
		newVersion = `${major}.${minor}.${patch + 1}`;
		break;
	case "4": {
		const response = prompt("Enter custom version (format: x.y.z): ");
		if (response && /^\d+\.\d+\.\d+$/u.test(response)) {
			newVersion = response;
		} else {
			console.error("Invalid custom version format. Expected format: x.y.z");
			process.exit(1);
		}
		break;
	}
	default:
		console.error("Invalid bump type. Please enter 1, 2, 3, or 4.");
		process.exit(1);
}

const newPackageJson = packageJson.replace(
	/version":\s*"\d+\.\d+\.\d+"/u,
	`version": "${newVersion}"`,
);
let newChartYaml = chartYaml.replace(
	/appVersion:\s*\d+\.\d+\.\d+/u,
	`appVersion: ${newVersion}`,
);

if (chartYamlVersion) {
	// Bump chart patch version
	const [chartMajor, chartMinor, chartPatch] = chartYamlVersion
		.split(".")
		.map(Number);
	if (
		chartMajor == null ||
		chartMinor == null ||
		chartPatch == null ||
		Number.isNaN(chartMajor) ||
		Number.isNaN(chartMinor) ||
		Number.isNaN(chartPatch)
	) {
		console.error("Invalid chart version format. Expected format: x.y.z");
		process.exit(1);
	}

	const newChartVersion = `${chartMajor}.${chartMinor}.${chartPatch + 1}`;
	newChartYaml = newChartYaml.replace(
		/version:\s*\d+\.\d+\.\d+/u,
		`version: ${newChartVersion}`,
	);

	await writeFile(CHART_YAML, newChartYaml);
}

await writeFile(PACKAGE_JSON, newPackageJson);
await writeFile(CHART_YAML, newChartYaml);
