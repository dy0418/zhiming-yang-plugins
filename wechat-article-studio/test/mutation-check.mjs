// 变异验证：把插件复制到临时目录，逐个改坏一行源码，确认测试套件能抓到。
// 每个脚本一处改动。抓不到的改动说明对应的行为没有被测试覆盖。
// 用法：node test/mutation-check.mjs
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join("skills", "wechat-article-studio");

const MUTATIONS = [
  { file: "scripts/gzh.mjs", from: 'return report.verdict === "pass" ? 0 : 3;', to: "return 0;", what: "机审需修改时不再返回退出码 3" },
  { file: "scripts/lib/cli.mjs", from: "process.env.CLAUDE_PROJECT_DIR || process.cwd()", to: "process.cwd()", what: "忽略宿主传入的工作区" },
  { file: "scripts/lib/text.mjs", from: "total += ch.codePointAt(0) < 128 ? 0.5 : 1;", to: "total += 1;", what: "ASCII 字符按 1 个字计" },
  { file: "scripts/lib/markdown.mjs", from: "const rows = [splitRow(line)];", to: "const rows = [];", what: "表格丢掉表头行" },
  { file: "scripts/lib/markdown.mjs", from: "return LIST.exec(line) || LIST_DUN.exec(line);", to: "return LIST.exec(line);", what: "不认“1、”式编号" },
  { file: "scripts/lib/features.mjs", from: ".filter((feature) => feature.word !== null)", to: ".filter(() => true)", what: "要素没命中也算命中" },
  { file: "scripts/lib/corpus.mjs", from: 'return record.reads >= minReads ? "viral" : "sub";', to: 'return "viral";', what: "所有有阅读数的样本都算爆款" },
  { file: "scripts/lib/score.mjs", from: "- risks.reduce((sum, item) => sum + item.weight, 0);", to: "- 0;", what: "标题的风险项不扣分" },
  { file: "scripts/lib/audit.mjs", from: "const score = clamp(100 - hitPenalty - checkPenalty, 0, 100);", to: "const score = 100;", what: "机审得分永远是 100" },
  { file: "scripts/lib/audit.mjs", from: "shared += best.after;", to: "shared += GRAM + best.after;", what: "重合度多算" },
  { file: "scripts/lib/format.mjs", from: "<strong style=\"color:${theme.strong};font-weight:bold;\">", to: "<strong class=\"s\" style=\"color:${theme.strong};font-weight:bold;\">", what: "排版稿里混进 class" },
  { file: "scripts/lib/browser.mjs", from: 'data-fit="([^"]*)"[^>]*data-ready="1"', to: 'data-fit="([^"]*)"[^>]*data-ready="9"', what: "读不到页面的检测结果" },
  { file: "scripts/lib/cover.mjs", from: "if (shot.fit.k < SHRINK_LIMIT) {", to: "if (false) {", what: "字号被压小时不告警" },
  { file: "assets/fit.js", from: "overflow: false, safe: true, outside: []", to: "overflow: false, safe: false, outside: []", what: "安全区检测永远不过" },
];

function runTests(root) {
  const dir = join(root, "test");
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => join(dir, name));
  const result = spawnSync(process.execPath, ["--test", ...files], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const output = result.stdout + result.stderr;
  return {
    fail: Number(/ℹ fail (\d+)/u.exec(output)?.[1] ?? -1),
    total: Number(/ℹ tests (\d+)/u.exec(output)?.[1] ?? -1),
  };
}

function copyOnce() {
  const dir = mkdtempSync(join(tmpdir(), "gzh-mutant-"));
  cpSync(source, dir, { recursive: true });
  return dir;
}

const baselineDir = copyOnce();
const baseline = runTests(baselineDir);
rmSync(baselineDir, { recursive: true, force: true });
console.log(`基线：${baseline.total} 条测试，失败 ${baseline.fail}`);
if (baseline.fail !== 0) {
  console.log("基线本身有失败，先修测试再跑变异验证。");
  process.exit(1);
}

let caught = 0;
let slow = 0;
for (const mutation of MUTATIONS) {
  const dir = copyOnce();
  const path = join(dir, SKILL, mutation.file);
  const text = readFileSync(path, "utf8");
  if (!text.includes(mutation.from)) {
    console.log(`找不到  ${mutation.file}：${mutation.what}`);
    rmSync(dir, { recursive: true, force: true });
    continue;
  }
  writeFileSync(path, text.replace(mutation.from, mutation.to));
  const started = Date.now();
  const result = runTests(dir);
  slow = Math.max(slow, Date.now() - started);
  rmSync(dir, { recursive: true, force: true });
  if (result.fail > 0) {
    caught += 1;
    console.log(`抓到    ${mutation.file}：${mutation.what}（${result.fail} 条失败）`);
  } else {
    console.log(`没抓到  ${mutation.file}：${mutation.what}`);
  }
}
console.log(`\n${caught}/${MUTATIONS.length} 处改动被测试抓到，每轮最慢 ${Math.round(slow / 1000)} 秒`);
process.exitCode = caught === MUTATIONS.length ? 0 : 1;
