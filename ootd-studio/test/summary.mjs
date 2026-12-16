// Runs the test files and prints a compact summary (the console here is not UTF-8 clean).
// Usage: node test/summary.mjs [file names...]
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "test");
const files = process.argv.slice(2).length ? process.argv.slice(2).map((f) => join(root, f.endsWith(".test.mjs") ? f : `${f}.test.mjs`)) : readdirSync(root).filter((f) => f.endsWith(".test.mjs")).sort().map((f) => join(root, f));
const started = Date.now();
const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 20 * 60 * 1000 });
const out = `${run.stdout || ""}\n${run.stderr || ""}`;
const lines = out.split(/\r?\n/);
const count = (re) => Number((lines.find((l) => re.test(l)) || "").match(/(\d+)$/)?.[1] ?? 0);
const pass = count(/^# pass \d+/), fail = count(/^# fail \d+/), tests = count(/^# tests \d+/), skipped = count(/^# skipped \d+/);
console.log(`tests ${tests} | pass ${pass} | fail ${fail} | skipped ${skipped} | ${Math.round((Date.now() - started) / 1000)} s`);
if (fail || run.status !== 0) {
  console.log(`exit ${run.status}${run.signal ? " signal " + run.signal : ""}`);
  const at = lines.findIndex((l) => /^not ok /.test(l));
  console.log(lines.slice(Math.max(0, at), at + 400).join("\n"));
}
process.exit(run.status === 0 && !fail ? 0 : 1);
