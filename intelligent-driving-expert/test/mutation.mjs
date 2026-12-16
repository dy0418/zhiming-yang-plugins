// 变异验证：每处破坏都应让测试套件至少失败一次。
// 用法：node mutation.mjs
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_DIR = join(PLUGIN, "test");

const MUTATIONS = [
  { file: "skills/intelligent-driving-expert/scripts/asil.mjs", from: 'if (s === 1) return "QM";', to: 'if (s === 1) return "A";' },
  { file: "skills/intelligent-driving-expert/scripts/odd.mjs", from: "if (empty) missing.push(f);", to: "if (false) missing.push(f);" },
  { file: "skills/intelligent-driving-expert/scripts/metrics.mjs", from: "{ point: mpi.point * 10,", to: "{ point: mpi.point / 10," },
  { file: "skills/intelligent-driving-expert/scripts/trace.mjs", from: "if (!byId.has(u)) broken.push(r.id + \" → \" + u + \"（上游不存在）\");", to: "if (false) broken.push(r.id + \" → \" + u + \"（上游不存在）\");" },
  { file: "skills/intelligent-driving-expert/scripts/cost.mjs", from: "total += line;", to: "total += line * 2;" },
  { file: "skills/intelligent-driving-expert/scripts/chain.mjs", from: "if (missing.length && !flags[\"allow-missing\"]) {", to: "if (false) {" },
  { file: "skills/intelligent-driving-expert/scripts/check-std.mjs", from: "const rows = list.standards.filter((s) => !kw || (s.code + s.name).toLowerCase().includes(kw));", to: "const rows = [];" },
  { file: "skills/intelligent-driving-expert/scripts/check-policy.mjs", from: "\"　施行 \" + r.sxrq", to: "\"　施行未知\"" },
  { file: "skills/intelligent-driving-expert/scripts/lib/csv.mjs", from: 'return /[",\\r\\n]/.test(s) ? \'"\' + s.replace(/"/g, \'""\') + \'"\' : s;', to: "return s;" },
  { file: "skills/intelligent-driving-expert/scripts/lib/cli.mjs", from: "lines.push(\"| \" + headers.join(\" | \") + \" |\");", to: 'lines.push("| " + headers.join(" , ") + " |");' },
];

function copyPlugin(target) {
  for (const entry of ["skills", "test", ".zcode-plugin"]) {
    cpSync(join(PLUGIN, entry), join(target, entry), { recursive: true });
  }
}

function runTests(root) {
  const testDir = join(root, "test");
  const files = readdirSync(testDir).filter((f) => f.endsWith(".test.mjs")).map((f) => join(testDir, f));
  if (!files.length) throw new Error("副本里没有测试文件：" + testDir);
  const r = spawnSync(process.execPath, ["--test", ...files], { encoding: "utf8", timeout: 420000, cwd: root });
  const out = (r.stdout || "") + (r.stderr || "");
  const m = /fail (\d+)/.exec(out);
  return m ? Number(m[1]) : (r.status === 0 ? 0 : -1);
}

// 基线
const baselineFail = runTests(PLUGIN);
console.log("基线失败数：" + baselineFail);
if (baselineFail !== 0) {
  console.error("基线本身有失败，先修好再变异。");
  process.exit(1);
}

let survived = 0;
for (const [i, mut] of MUTATIONS.entries()) {
  const root = join(tmpdir(), "zhidrive-mutation-" + i);
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(root, { recursive: true });
  copyPlugin(root);
  const target = join(root, mut.file);
  const src = readFileSync(target, "utf8");
  if (!src.includes(mut.from)) {
    console.log("✗ 变异 " + i + "（" + mut.file + "）：找不到替换锚点，跳过（脚本内容已变，更新锚点）");
    survived++;
    continue;
  }
  writeFileSync(target, src.replace(mut.from, mut.to), "utf8");
  const fails = runTests(root);
  const caught = fails > 0;
  console.log((caught ? "✓" : "✗") + " 变异 " + i + "（" + mut.file + "：" + mut.from.slice(0, 42) + "…）→ 失败 " + fails + " 个测试");
  if (!caught) survived++;
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}

console.log("");
console.log(survived === 0 ? "全部 " + MUTATIONS.length + " 处变异都被测试捕获。" : survived + " 处变异未被捕获，需要补测试。");
process.exit(survived === 0 ? 0 : 1);
