// 测试运行器：逐个文件跑 node --test，打印汇总；有失败时从「失败详情」开始打印。
// 用法：node test/run.mjs [文件名过滤]      （在插件目录或任意目录运行都可以）
import { spawnSync } from "node:child_process";
import { readdirSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const filter = process.argv[2] || "";
const files = readdirSync(here)
  .filter((name) => name.endsWith(".test.mjs") && name.includes(filter))
  .sort()
  .map((name) => join(here, name));
if (!files.length) {
  console.error("没有匹配的测试文件：" + filter);
  process.exit(2);
}
const outDir = join(tmpdir(), "kaoyan-test-output");
mkdirSync(outDir, { recursive: true });
let failed = 0;
for (const file of files) {
  const r = spawnSync(process.execPath, ["--test", file], { encoding: "utf8", timeout: 600000, maxBuffer: 64 * 1024 * 1024 });
  const log = join(outDir, file.replace(/.*[\\/]/, "") + ".log");
  writeFileSync(log, r.stdout + r.stderr);
  const text = r.stdout + r.stderr;
  const info = [...text.matchAll(/ℹ (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)/g)].map((m) => `${m[1]} ${m[2]}`).join(" | ");
  const name = file.replace(/.*[\\/]/, "");
  if (r.status !== 0) failed += 1;
  console.log(`${r.status === 0 ? "通过" : "失败"}  ${name}  ${info}`);
  const at = text.search(/✖ failing tests:|not ok/);
  if (r.status !== 0) {
    // 输出可能含 ANSI 颜色码，去掉再打印
    console.log(
      text
        .slice(at >= 0 ? at : 0)
        .replace(/\u001b\[[0-9;]*m/g, "")
        .split("\n")
        .slice(0, 80)
        .join("\n")
    );
  }
}
if (!failed) rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
console.log(failed ? `${failed} 个测试文件失败（完整日志在 ${outDir}）` : `全部 ${files.length} 个测试文件通过`);
process.exit(failed ? 1 : 0);
