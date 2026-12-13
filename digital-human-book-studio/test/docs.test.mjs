// 文档与代码同步的自测：手册里的 JSON 示例能解析、能过校验；提到的命令、阶段、参考文件都真实存在；
// 文件里没有残留的草稿标记。改了代码忘了改文档时，这里会报出来。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeEdit } from "../skills/digital-human-book-studio/scripts/lib/edit.mjs";
import { ACCOUNT_STAGES, BOOK_STAGES, EPISODE_STAGES } from "../skills/digital-human-book-studio/scripts/lib/state.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SKILL_DIR = join(ROOT, "skills", "digital-human-book-studio");
const referenceNames = readdirSync(join(SKILL_DIR, "references")).filter((name) => name.endsWith(".md"));
const docs = Object.fromEntries([["SKILL.md", ...referenceNames.map((name) => `references/${name}`)]].flat().map((relative) => [relative, readFileSync(join(SKILL_DIR, relative), "utf8")]));
const everything = Object.values(docs).join("\n");

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
}

test("SKILL.md 的头部：名字对，描述在一行之内，用的是英文引号", () => {
  const lines = docs["SKILL.md"].split("\n");
  assert.equal(lines[0], "---");
  const end = lines.indexOf("---", 1);
  assert.equal(lines[1], "name: digital-human-book-studio");
  assert.match(lines[2], /^description: ".*"$/);
  assert.ok(end === 3, "头部只有 name 和 description 两项");
  assert.equal(/[\u201c\u201d]/.test(lines[2]), false, "描述里的引号被换成了中文引号");
  assert.ok(lines[2].length > 200 && lines[2].length < 2000, `描述长度 ${lines[2].length}`);
  assert.match(lines[2], /读书号/);
  assert.match(lines[2], /Use for /);
});

test("手册里提到的命令都存在，十三个阶段都被讲到了", () => {
  const source = readFileSync(join(SKILL_DIR, "scripts", "book.mjs"), "utf8");
  const commands = new Set([...source.matchAll(/^\s{4}case "([a-z-]+)":/gm)].map((match) => match[1]));
  assert.deepEqual([...commands].sort(), ["audio", "compose", "count", "doctor", "done", "draft-voice", "import", "init", "reopen", "script", "status", "verify"]);
  const used = new Set([...everything.matchAll(/book\.mjs"?\s+([a-z-]+)/g)].map((match) => match[1]));
  for (const command of used) assert.ok(commands.has(command), `文档里用了不存在的命令：${command}`);
  const subcommands = [...everything.matchAll(/book\.mjs"?\s+init\s+"[^"]*"\s+([a-z]+)/g)].map((match) => match[1]);
  for (const sub of subcommands) assert.ok(["account", "book", "episode"].includes(sub), `init 后面不认识：${sub}`);
  for (const command of commands) assert.ok(used.has(command), `命令 ${command} 在手册里没有提到`);
  // 命令行自带的帮助里，每个命令也都列了
  const help = source.slice(source.indexOf("const HELP = `"), source.indexOf("`;", source.indexOf("const HELP = `")));
  for (const command of commands) assert.ok(help.includes(`\n  ${command} `) || help.includes(`\n${command}`) || help.split("\n").some((line) => line.trim().startsWith(`${command} `)), `帮助里没有 ${command}`);

  const stages = [...ACCOUNT_STAGES, ...BOOK_STAGES, ...EPISODE_STAGES].map(([id]) => id);
  assert.equal(stages.length, 13);
  for (const id of stages) assert.ok(everything.includes(id), `阶段 ${id} 在手册里没有讲到`);
  for (const [, , required] of [...ACCOUNT_STAGES, ...BOOK_STAGES, ...EPISODE_STAGES]) {
    for (const file of required) assert.ok(everything.includes(file), `阶段要求的产物 ${file} 在手册里没有提到`);
  }
  const doneTo = [...everything.matchAll(/done\s+(?:<[^>]+>|\S+)\s+([a-z-]+)/g)].map((match) => match[1]).filter((id) => id !== "id");
  assert.ok(doneTo.length >= 9, `带具体阶段的 done 只有 ${doneTo.length} 处`);
  for (const id of doneTo) assert.ok(stages.includes(id), `文档里标记了一个不存在的阶段：${id}`);
});

test("提到的参考手册都存在，每一份都被总控引用", () => {
  const named = new Set([...everything.matchAll(/\b((?:0[1-8]-[a-z-]+|edit-format|boundaries))\.md\b/g)].map((match) => match[1]));
  assert.deepEqual([...named].sort(), referenceNames.map((name) => name.replace(/\.md$/, "")).sort());
  for (const name of referenceNames) assert.ok(docs["SKILL.md"].includes(name), `总控没有引用 ${name}`);
  for (const file of ["positioning.md", "host.md", "formats.md", "theme.json", "plan.md", "breakdown.md", "library.md", "series-plan.md", "edit.json", "script.md", "caption.md"]) {
    assert.ok(everything.includes(file), `产物 ${file} 在手册里没有提到`);
  }
});

test("手册里的 JSON 示例都能解析；edit.json 的示例过校验，没有错误也没有提示", () => {
  let count = 0;
  for (const [name, text] of Object.entries(docs)) {
    for (const match of text.matchAll(/```json\n([\s\S]*?)```/g)) {
      count += 1;
      let data;
      try {
        data = JSON.parse(match[1]);
      } catch (error) {
        assert.fail(`${name} 里的 JSON 示例解析失败：${error.message}\n${match[1].slice(0, 200)}`);
      }
      if (name === "references/edit-format.md") {
        const result = normalizeEdit(data);
        assert.deepEqual(result.errors, []);
        assert.deepEqual(result.warnings, []);
        assert.equal(result.edit.segments.length, 5);
        assert.deepEqual([...new Set(result.edit.segments.map((segment) => segment.layout))].sort(), ["avatar-full", "avatar-split", "card", "image", "quote"]);
        assert.equal(result.edit.cover.fit, "wide");
      }
      if (name === "references/01-account.md") assert.deepEqual(Object.keys(data), ["bg", "accent", "title", "body", "font"]);
    }
  }
  assert.equal(count, 2, `找到 ${count} 个 JSON 示例`);
});

test("命令行帮助里的命令和实际一致，没有残留的草稿标记", () => {
  const source = readFileSync(join(SKILL_DIR, "scripts", "book.mjs"), "utf8");
  const commands = new Set([...source.matchAll(/^\s{4}case "([a-z-]+)":/gm)].map((match) => match[1]));
  const start = source.indexOf("const HELP = `");
  const help = source.slice(start, source.indexOf("`;", start));
  const listed = new Set([...help.matchAll(/^  ([a-z-]+)(?: |$)/gm)].map((match) => match[1]));
  assert.deepEqual([...listed].sort(), [...commands].sort());

  const markers = ["TO" + "DO", "FIX" + "ME", "Hmm", "Wait,", "Let me", "```js", "\\[object Object\\]"];
  const files = walk(ROOT).filter((file) => /\.(mjs|md|json|txt)$/.test(file) && !file.endsWith("docs.test.mjs"));
  const hits = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const marker of markers) {
      if (new RegExp(`(^|[^A-Za-z])${marker}([^A-Za-z]|$)`).test(text)) hits.push(`${file.slice(ROOT.length)}: ${marker}`);
    }
  }
  assert.deepEqual(hits, []);
  // 脚本里不该出现被当成字符串定界符的中文引号。脚本自己用到的中文引号（字幕折行的开引号集合、标点归一）都是成对的；
  // 测试文件里故意有不成对的，所以只查脚本
  for (const file of files.filter((item) => item.includes(`${join("skills", "digital-human-book-studio", "scripts")}`) && item.endsWith(".mjs"))) {
    const text = readFileSync(file, "utf8");
    const opens = (text.match(/\u201c/g) ?? []).length;
    const closes = (text.match(/\u201d/g) ?? []).length;
    assert.equal(opens, closes, `${file.slice(ROOT.length)} 里中文双引号不成对`);
  }
  for (const file of files) assert.ok(statSync(file).size > 0, `${file} 是空文件`);
});
