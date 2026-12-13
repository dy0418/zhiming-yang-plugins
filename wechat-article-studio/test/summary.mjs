// 测试汇总：跑全部单元测试，只打印失败项，避开 cmd 对 UTF-8 的乱码问题。
// 用法：node test/summary.mjs
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here)
  .filter((name) => name.endsWith(".test.mjs"))
  .map((name) => join(here, name));
const result = spawnSync(process.execPath, ["--test", ...files], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const output = result.stdout + result.stderr;
const index = output.indexOf("failing tests:");
console.log(index >= 0 ? output.slice(index) : output.slice(-500));
process.exitCode = result.status;
