// 测试运行器：按文件启动 node --test，从第一个失败处开始打印细节，避免管道里的编码和过滤问题。
// 设置了 VISION_TEST_PYTHON（一个装好依赖的 python.exe）时，还会跑 Python 运行时的单元测试。
// 用法：npm test   或   node test/summary.mjs [文件名过滤]
import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const filter = process.argv[2] ?? "";
let failed = 0;

async function report(name, command, args, env = {}) {
  try {
    const { stdout } = await run(command, args, { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, FORCE_COLOR: "0", ...env } });
    const summary = stdout.split(/\r?\n/).filter((line) => /^ℹ (tests|pass|fail) /.test(line) || /^(ALL PASSED|FAILED)/.test(line)).join(" | ");
    console.log(`${name}: ${summary}`);
  } catch (error) {
    failed += 1;
    const output = `${error.stdout ?? ""}\n${error.stderr ?? ""}`;
    const lines = output.split(/\r?\n/);
    const summary = lines.filter((line) => /^ℹ (tests|pass|fail) /.test(line)).join(" | ");
    const index = lines.findIndex((line) => line.includes("failing tests:") || line.startsWith("FAIL "));
    console.log(`\n${name}: 失败${summary ? `（${summary}）` : ""}\n${lines.slice(index >= 0 ? index : 0).join("\n").slice(0, 12000)}`);
  }
}

const files = (await readdir(here)).filter((name) => name.endsWith(".test.mjs") && name.includes(filter)).sort();
for (const name of files) await report(name, process.execPath, ["--test", join(here, name)]);

const python = process.env.VISION_TEST_PYTHON;
if (python && "runtime_test.py".includes(filter)) {
  await report("runtime_test.py", python, ["-B", join(here, "runtime_test.py")], { PYTHONUTF8: "1" });
} else if (!python) {
  console.log("runtime_test.py: 跳过（设置 VISION_TEST_PYTHON=<装好依赖的 python.exe> 后会运行）");
}
process.exit(failed ? 1 : 0);
