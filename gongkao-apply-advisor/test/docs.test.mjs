// 文档同步自测：SKILL.md 和 references/ 里出现的每个脚本命令，脚本要存在、子命令和开关要真实存在；
// 文档里的 JSON 示例要能解析；技能名与插件名一致。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { root, scripts } from "./helpers.mjs";

const skillDir = join(root, "skills", "gongkao-apply-advisor");
const refDir = join(skillDir, "references");

function collectCommands() {
  const files = [join(skillDir, "SKILL.md"), ...readdirSync(refDir).filter((f) => f.endsWith(".md")).map((f) => join(refDir, f))];
  const commands = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const rel = file.slice(root.length + 1);
    for (const m of text.matchAll(/node\s+(<技能目录>|[^\s`]+)[/\\]scripts[/\\]([^\s`]+\.mjs)([^\n]*)/g)) {
      const flagsAndArgs = (m[3] || "").trim();
      if (flagsAndArgs.includes("…")) continue;
      commands.push({ file: rel, script: m[2], rest: flagsAndArgs });
    }
  }
  return commands;
}

test("文档里的每个脚本命令都能对上真实脚本与参数", () => {
  const commands = collectCommands();
  assert.ok(commands.length >= 8, `文档里应有不少于 8 条脚本命令，实际 ${commands.length}`);
  const sources = Object.fromEntries(
    readdirSync(scripts).filter((f) => f.endsWith(".mjs")).map((f) => [f, readFileSync(join(scripts, f), "utf8")]),
  );
  const libSources = Object.fromEntries(
    readdirSync(join(scripts, "lib")).filter((f) => f.endsWith(".mjs")).map((f) => [f, readFileSync(join(scripts, "lib", f), "utf8")]),
  );
  for (const { file, script, rest } of commands) {
    assert.ok(sources[script] || libSources[script], `${file} 引用的脚本 ${script} 不存在`);
    const source = sources[script] || libSources[script];
    // 子命令与开关逐个核对；带 <> 占位符的值跳过
    for (const token of rest.split(/\s+/).filter(Boolean)) {
      if (token.startsWith("--")) {
        const flag = token.replace(/=.*$/, "").split(/[/\\]/).pop();
        if (flag.includes("<")) continue;
        assert.ok(source.includes(flag), `${file} 的命令用了开关 ${flag}，但 ${script} 源码里没有它`);
      } else if (!token.startsWith("<") && /^[a-z]+$/.test(token)) {
        assert.ok(source.includes(token), `${file} 的命令用了子命令 ${token}，但 ${script} 源码里没有它`);
      }
    }
  }
});

test("references 的 JSON 示例都能解析", () => {
  for (const file of ["templates.md", "decision-model.md"]) {
    const text = readFileSync(join(refDir, file), "utf8");
    const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)];
    assert.ok(blocks.length >= 1, `${file} 应有 JSON 示例`);
    for (const [, body] of blocks) {
      const cleaned = body.replace(/\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"); // 容忍注释与尾逗号
      assert.doesNotThrow(() => JSON.parse(cleaned), `${file} 的 JSON 示例解析失败`);
    }
  }
});

test("SKILL.md 与 references 引用的文件都存在", () => {
  const skill = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  for (const m of skill.matchAll(/`([a-z-]+\.md)`/g)) {
    const name = m[1];
    if (name === "SKILL.md" || name === "README.md" || name === "plugin.json") continue;
    assert.ok(existsSync(join(refDir, name)), `SKILL.md 引用的参考文件 ${name} 不存在`);
  }
});

test("技能名、manifest、README 三处一致", () => {
  const skill = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  const nameMatch = /^name:\s*(.+)$/m.exec(skill);
  assert.equal(nameMatch[1].trim(), "gongkao-apply-advisor");
  const manifest = JSON.parse(readFileSync(join(root, ".zcode-plugin", "plugin.json"), "utf8"));
  assert.equal(manifest.name, "gongkao-apply-advisor");
  assert.equal(manifest.skills, "./skills");
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.ok(readme.includes("gongkao-apply-advisor"));
  // manifest 的中英描述与 i18n 一致（官方市场要求两份一致）
  assert.equal(manifest.description, manifest.description_i18n["zh-CN"]);
  assert.ok(manifest.description_i18n.en.length > 40);
});

test("脚本目录里没有示例残留（TEMP 里的样例不能拷进来）", () => {
  const files = readdirSync(scripts);
  for (const f of files) assert.ok(!/positions\.csv|profile\.json|shortlist/.test(f), `scripts/ 下不应有数据文件 ${f}`);
});
