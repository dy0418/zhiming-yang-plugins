#!/usr/bin/env node
/**
 * 开发用：把 SKILL.md 和 references/guard-scripts.md 里写的命令抽出来，在临时工作区逐条执行，
 * 确认文档里的每条命令都能跑通。用法：node tools/docs-check.mjs
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skill = resolve(root, "skills/precision-translator");
const guard = resolve(skill, "scripts/translation-guard.mjs");

// 1. 抽命令
const commands = [];
for (const file of ["SKILL.md", "references/guard-scripts.md"]) {
  const text = readFileSync(resolve(skill, file), "utf8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim().replace(/^[#$>]\s*/u, "");
    if (!trimmed.startsWith("node ")) continue;
    const command = trimmed.replace(/\s+#.*$/u, "").trim();
    const source = file.includes("SKILL") ? "SKILL.md" : "guard-scripts.md";
    commands.push({ command: command.replace("<技能目录>", skill).replace(/^node translation-guard\.mjs/u, `node "${guard}"`), source });
  }
}

// 2. 样例工作区
const workspace = mkdtempSync(join(tmpdir(), "pt-docs-"));
mkdirSync(join(workspace, "locales"), { recursive: true });
mkdirSync(join(workspace, "translations", "_work"), { recursive: true });
const section = (k) => `## 第 ${k} 节\n\n这是第 ${k} 段，里面有 {{var${k}}} 和 \`code${k}\`，共 %d 处。\n\n`;
writeFileSync(join(workspace, "README.md"), `# 快速开始\n\n欢迎回来，{{name}}！你有 %d 条消息。\n\n\`\`\`bash\nnpm install\n\`\`\`\n\n共 {count, plural, one {# 项} other {# 项}}。\n`, "utf8");
writeFileSync(join(workspace, "guide.md"), Array.from({ length: 18 }, (unused, k) => section(k + 1)).join("\n"), "utf8");
writeFileSync(join(workspace, "locales/en.json"), '{\n  "app": { "name": "Tasks", "code": "en-US" },\n  "items": "You have {count} items",\n  "errors": { "network": "Network error (%1$s)" }\n}\n', "utf8");

const run = ({ command }) => spawnSync(command, { cwd: workspace, shell: true, encoding: "utf8" });

// 3. 按真实的使用顺序跑：先保护、抽取、查复数，再补上译文文件跑回填，最后核对
const failures = [];
const exec = (entry) => {
  const result = run(entry);
  const ok = result.status === 0;
  console.log(`${ok ? "通过" : "失败"}  [${entry.source}] ${entry.command.replace(root, "<插件>").replace(skill, "<技能目录>")}`);
  if (!ok) failures.push(`${entry.command}\n${result.stdout}${result.stderr}`);
};
const is = (word) => (entry) => new RegExp(`\\s${word}\\s`, "u").test(entry.command);
commands.filter((entry) => !is("restore")(entry) && !is("verify")(entry)).forEach(exec);
copyFileSync(join(workspace, "translations/_work/readme.skeleton.md"), join(workspace, "translations/_work/readme.ja.skeleton.md"));
copyFileSync(join(workspace, "translations/_work/strings.strings.txt"), join(workspace, "translations/_work/strings.ko.txt"));
commands.filter(is("restore")).forEach(exec);
commands.filter(is("verify")).forEach(exec);

const expected = ["translations/README.ja.md", "locales/ko.json", "translations/_work/guide.part01.skeleton.md"];
for (const file of expected) {
  const present = existsSync(join(workspace, file));
  console.log(`${present ? "通过" : "失败"}  产物 ${file} ${present ? "已生成" : "不存在"}`);
  if (!present) failures.push(`缺少产物 ${file}`);
}
rmSync(workspace, { recursive: true, force: true, maxRetries: 5 });
console.log(`共 ${commands.length} 条命令，失败 ${failures.length} 条`);
if (failures.length) console.log(failures.join("\n---\n"));
process.exit(failures.length ? 1 : 0);
