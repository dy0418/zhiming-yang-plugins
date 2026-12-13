// 删除测试留在系统临时目录里的工作区：gzh-test-*、gzh-mutant-*、gzh-cover-* 和 gzh-smoke。
// 测试现在会在退出时自行清理，这个脚本用来清掉以前版本留下的。
// 用法：node test/clean-temp.mjs
import { readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PREFIXES = ["gzh-test-", "gzh-mutant-", "gzh-cover-"];
const NAMES = ["gzh-smoke", "gzh-dbg.txt", "gzh-manual", "gzh-manual-out.txt"];
let removed = 0;
let failed = 0;
for (const name of readdirSync(tmpdir())) {
  if (!NAMES.includes(name) && !PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
  const path = join(tmpdir(), name);
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    removed += 1;
  } catch (error) {
    failed += 1;
    console.log(`删不掉 ${name}：${error.message}`);
  }
}
console.log(`已删除 ${removed} 个测试临时目录${failed ? `，${failed} 个删不掉` : ""}`);
process.exitCode = failed ? 1 : 0;
