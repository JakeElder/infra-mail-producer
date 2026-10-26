import { buildEnvReport, renderEnvReport } from "./lib/env";

const report = buildEnvReport();
console.log(renderEnvReport(report, { color: process.stdout.isTTY }));
const strict = process.argv.includes("--strict") || !!process.env.CI;
process.exit(strict && !report.ok ? 1 : 0);
