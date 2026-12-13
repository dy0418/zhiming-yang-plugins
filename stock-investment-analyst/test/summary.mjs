// 测试入口：用 Node 自带的测试跑 test 目录下的 *.test.mjs，只打印汇总与失败明细。
// 完整输出写到 test/.last-run.tap，方便排查；控制台里的中文在部分终端会乱码，以文件为准。
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const files = process.argv.slice(2).length ? process.argv.slice(2) : [join(here, "*.test.mjs")];
const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const output = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
writeFileSync(join(here, ".last-run.tap"), output, "utf8");

const count = (label) => Number(new RegExp(`^# ${label} (\\d+)$`, "m").exec(output)?.[1] ?? 0);
const pass = count("pass");
const fail = count("fail");
console.log(`pass ${pass}  fail ${fail}  cancelled ${count("cancelled")}  skipped ${count("skipped")}  todo ${count("todo")}`);

const lines = output.split("\n");
const blocks = [];
for (let i = 0; i < lines.length; i += 1) {
  if (!/^not ok /.test(lines[i])) continue;
  const block = [lines[i]];
  for (let j = i + 1; j < lines.length && !/^(ok|not ok|# |1\.\.|TAP)/.test(lines[j]); j += 1) if (block.length < 22 && lines[j].trim()) block.push(lines[j]);
  blocks.push(block.join("\n"));
}
if (blocks.length) {
  console.log("\nfailing tests:");
  for (const block of blocks) console.log(`\n${block}`);
} else if (fail) console.log("\n(failures are not itemized; see test/.last-run.tap)");
if (run.status !== 0 && !fail && !pass) console.log("\n(test runner did not execute; see test/.last-run.tap)");
process.exit(run.status === 0 ? 0 : 1);
