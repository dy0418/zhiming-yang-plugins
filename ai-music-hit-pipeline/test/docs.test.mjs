// 文档一致性：手册里的每条命令都真实存在、选项都被认得，并在备好的项目里逐条跑一遍；
// SKILL.md 提到的参考文件、阶段、工具，和清单、MCP 配置、状态库对得上。运行：npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_LIST } from "../mcp/lib/tools.mjs";
import { STAGES } from "../skills/ai-music-hit-pipeline/scripts/lib/state.mjs";
import { FFMPEG, GOOD_BRIEF, GOOD_LYRICS, LYRICS_SECTIONS, cli, makeAudio, mp3Bytes, workspace } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skill = join(root, "skills", "ai-music-hit-pipeline");
const read = async (path) => readFile(path, "utf8");
const COMMANDS = ["doctor", "init", "status", "done", "reopen", "lyric-check", "prompt-build", "take-add", "probe", "cut-plan", "clip", "score", "metrics"];
const REFERENCE_FILES = [
  "01-brief.md",
  "02-lyrics.md",
  "03-prompting.md",
  "04-generate-and-review.md",
  "05-cut-and-release.md",
  "06-metrics.md",
  "compliance.md",
  "providers.md",
  "scripts-guide.md",
];
// 草稿痕迹的词拼出来，免得这份测试自己被自己扫出来
const DRAFT = new RegExp(["H" + "mm", "Wa" + "it,", "Let m" + "e", "I nee" + "d to", "\\bid" + "eally\\b"].join("|"));

async function textFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await textFiles(path)));
    else if (/\.(md|mjs|json)$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** 手册里所有以 `node …/music.mjs` 开头的行。 */
async function docInvocations() {
  const files = [join(skill, "SKILL.md"), ...(await readdir(join(skill, "references"))).filter((name) => name.endsWith(".md")).map((name) => join(skill, "references", name))];
  const found = [];
  for (const file of files) {
    (await read(file)).split(/\r?\n/).forEach((line, index) => {
      if (/^node\s+.*music\.mjs/.test(line.trim())) found.push({ file: basename(file), line: index + 1, text: line.trim() });
    });
  }
  return found;
}

/** 像命令行那样切开一行：先去掉方括号里的可选部分（由内向外），再按空格切，双引号里的算一个。 */
function tokenize(text) {
  let source = text;
  for (;;) {
    const next = source.replace(/\[[^\[\]]*\]/g, "");
    if (next === source) break;
    source = next;
  }
  return [...source.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2]);
}

test("docs: SKILL.md 的 frontmatter、参考文件、阶段和工具", async () => {
  const skillText = await read(join(skill, "SKILL.md"));
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(skillText)?.[1];
  assert.ok(frontmatter, "SKILL.md 要有 frontmatter");
  assert.equal(/^name:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim().replaceAll('"', ""), "ai-music-hit-pipeline");
  const description = /^description:\s*"(.+)"$/m.exec(frontmatter)?.[1] ?? "";
  assert.ok(description.length > 80);
  assert.equal(/[\r\n]/.test(description), false, "description 要写成一行");

  const present = (await readdir(join(skill, "references"))).filter((name) => name.endsWith(".md")).sort();
  assert.deepEqual(present, [...REFERENCE_FILES].sort());
  const everything = [skillText, ...(await Promise.all(REFERENCE_FILES.map((name) => read(join(skill, "references", name)))))].join("\n");
  for (const name of REFERENCE_FILES) assert.ok(everything.includes(name), `参考文件 ${name} 没有被任何手册提到`);
  for (const stage of STAGES) assert.ok(skillText.includes(`（\`${stage.id}\`）`), `SKILL.md 的阶段表里没有 ${stage.id}`);
  for (const tool of TOOL_LIST) assert.ok(skillText.includes(`\`${tool.name}\``), `SKILL.md 里没有提到工具 ${tool.name}`);
  // 手册里提到的项目产物，和状态库要求的文件名一致
  for (const stage of STAGES) for (const file of stage.files ?? []) assert.ok(skillText.includes(file), `SKILL.md 里没有列出 ${stage.id} 阶段的产物 ${file}`);
});

test("docs: 清单、MCP 配置、代码读的变量、命令行帮助之间对得上", async () => {
  const manifest = JSON.parse(await read(join(root, ".zcode-plugin", "plugin.json")));
  assert.equal(manifest.name, basename(root));
  assert.equal(manifest.name, basename(skill));
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.description, manifest.description_i18n["zh-CN"]);
  assert.ok(manifest.description_i18n.en.length > 40);
  assert.equal(manifest.skills, "./skills");
  assert.equal(manifest.mcpServers, "./.mcp.json");

  const mcp = await read(join(root, ".mcp.json"));
  const servers = JSON.parse(mcp).mcpServers;
  assert.deepEqual(Object.keys(servers), ["ai_music"]);
  const entry = servers.ai_music;
  assert.equal(entry.command, "node");
  for (const argument of entry.args) {
    if (argument.startsWith("${CLAUDE_PLUGIN_ROOT}/")) assert.ok(existsSync(join(root, argument.slice("${CLAUDE_PLUGIN_ROOT}/".length))), argument);
  }
  assert.ok(entry.timeoutMs >= 300000, "生成一首歌可能要几分钟，超时不能太短");

  // user_config 里用到的每个键都要在清单里存在；清单里的每个键都要被用到（不留没用的配置项）
  const used = [...mcp.matchAll(/\$\{user_config\.([a-z_]+)\}/g)].map((match) => match[1]);
  assert.deepEqual([...used].sort(), Object.keys(manifest.userConfig).sort());
  for (const [key, item] of Object.entries(manifest.userConfig)) {
    assert.ok(item.title && item.description, `${key} 要有标题和说明`);
    assert.ok(item.default !== undefined || item.required === true, `${key} 要有默认值，否则校验会报缺值`);
    if (/api_key/.test(key)) {
      assert.equal(item.sensitive, true, `${key} 要标成敏感`);
      assert.equal(item.default, "", `${key} 的默认值要是空串`);
    }
  }
  const passed = [...mcp.matchAll(/"(AI_MUSIC_[A-Z_]+)":/g)].map((match) => match[1]);
  for (const key of used) assert.ok(passed.includes(`AI_MUSIC_${key.toUpperCase()}`), `.mcp.json 没有把配置项 ${key} 传给服务端`);

  // 服务端代码读的每个 AI_MUSIC_ 变量都要有人传进来（*_BASE_URL 是自测和代理用的覆盖项，故意只走环境变量）
  const sources = await Promise.all((await textFiles(join(root, "mcp"))).map(read));
  const readVars = new Set(sources.flatMap((source) => [...source.matchAll(/\benv\.((?:AI_MUSIC|CLAUDE_PLUGIN|ZCODE_PROJECT|CLAUDE_PROJECT)[A-Z_]*)/g)].map((match) => match[1])));
  for (const name of readVars) {
    // *_BASE_URL 和 *_POLL_INTERVAL_MS 是自测和代理用的覆盖项，故意只走环境变量
    if (name.endsWith("_BASE_URL") || name.endsWith("_POLL_INTERVAL_MS") || !name.startsWith("AI_MUSIC_")) continue;
    assert.ok(passed.includes(name), `代码读了 ${name}，但 .mcp.json 没有传`);
  }

  const help = cli(["--help"], tmpdir()).out;
  const music = await read(join(skill, "scripts", "music.mjs"));
  const options = /const OPTIONS = \{([\s\S]*?)\n\};/.exec(music)?.[1];
  assert.ok(options, "music.mjs 里找不到 OPTIONS");
  const documented = new Set();
  for (const [, command, list] of options.matchAll(/^\s*"?([\w-]+)"?: \[(.*?)\],?$/gm)) {
    documented.add(command);
    assert.ok(new RegExp(`^  ${command}\\b`, "m").test(help), `帮助里没有列出命令 ${command}`);
    for (const option of list.match(/"([\w-]+)"/g) ?? []) assert.ok(help.includes(`--${option.replaceAll('"', "")}`), `帮助里没有列出 ${command} 的选项 ${option}`);
  }
  assert.deepEqual([...documented].sort(), [...COMMANDS].sort());
  assert.ok(help.includes(STAGES.map((stage) => `${stage.id} ${stage.name}`).join(" / ")), "帮助里的阶段列表和状态库不一致");
});

test("docs: 手册里的每条命令都能在真实项目里跑通", async () => {
  const ws = await workspace();
  try {
    const slug = "late-night-store";
    const project = `ai-music/${slug}`;
    assert.equal(cli(["init", project, "--title", "晚风吹过便利店"], ws.dir).code, 0);
    await writeFile(join(ws.dir, project, "lyrics.md"), GOOD_LYRICS);
    await writeFile(join(ws.dir, project, "brief.json"), JSON.stringify({ ...GOOD_BRIEF, ratings: { hook: 4, title: 3, emotion: 4, style: 4 } }));
    await writeFile(join(ws.dir, project, "metrics.csv"), "post_id,platform,clip_length,posted_at,views,completions,likes,comments,saves,shares,follows\np1,douyin,15,2026-12-10,10000,4200,300,20,80,40,10\n");
    const audio = join(ws.dir, "src.mp3");
    if (FFMPEG) makeAudio(audio, { seconds: 60 });
    else await writeFile(audio, mp3Bytes({ seconds: 60 }));
    const sections = join(ws.dir, "sections.json");
    await writeFile(sections, JSON.stringify(LYRICS_SECTIONS));
    assert.equal(cli(["take-add", project, "--file", "src.mp3", "--provider", "mureka", "--sections", "sections.json", "--duration-sec", "186"], ws.dir).code, 0);

    const invocations = await docInvocations();
    assert.ok(invocations.length >= 30, `手册里的命令只有 ${invocations.length} 条`);
    const seen = new Set();
    const failures = [];
    let skipped = 0;
    // 手册里的 init 示例有的用占位符、有的用具体目录名：一律改建到新目录，免得和示例项目重名
    let initRuns = 0;
    for (const item of invocations) {
      const tokens = tokenize(item.text);
      assert.equal(tokens[0], "node", item.text);
      assert.ok(tokens[1].endsWith("music.mjs"), item.text);
      const [command, ...rest] = tokens.slice(2);
      seen.add(command);
      const needsFfmpeg = command === "probe" || (command === "clip" && !rest.includes("--dry-run"));
      if (needsFfmpeg && !FFMPEG) {
        skipped += 1;
        continue;
      }
      // 把手册里的占位符换成这个工作区里的真实路径
      const args = rest.map((token) => {
        const value = token
          .replaceAll("<本技能目录>", skill)
          .replaceAll("<slug>", command === "init" ? "doc-fresh" : slug)
          .replaceAll("<目录>", project)
          .replaceAll("<阶段 id>", "lyrics")
          .replaceAll("<阶段>", "lyrics")
          .replaceAll("<take>", "t001");
        if (["音频", "音频路径"].includes(value) || value.endsWith("take.mp3")) return audio;
        if (value === "时间戳.json" || value.endsWith("task.json")) return sections;
        return value;
      });
      const result = cli([command, ...(command === "init" ? [`ai-music/doc-init-${(initRuns += 1)}`, ...args.slice(1)] : args)], ws.dir);
      if (result.code !== 0) failures.push(`${item.file}:${item.line}  exit ${result.code}  ${item.text}\n    ${(result.err || result.out).trim().split("\n")[0]}`);
    }
    assert.deepEqual(failures, []);
    for (const command of COMMANDS) assert.ok(seen.has(command), `手册里没有 ${command} 的用法示例`);
    assert.ok(skipped === 0 || !FFMPEG);
  } finally {
    await ws.clean();
  }
});

test("cli: 写错的选项和写错的命令都报错，不会被悄悄忽略", async () => {
  const ws = await workspace();
  try {
    const typo = cli(["cut-plan", "ai-music/x", "--take", "t001", "--lenghts", "15"], ws.dir);
    assert.equal(typo.code, 2);
    assert.ok(typo.err.includes("没有这个选项：--lenghts"));
    assert.ok(cli(["status", "ai-music/x", "--json"], ws.dir).err.includes("没有这个选项：--json"));
    assert.ok(cli(["lyric-check", "a.md", "--target", "150"], ws.dir).err.includes("没有这个选项：--target"));
    assert.ok(cli(["doctor", "--verbose"], ws.dir).err.includes("没有这个选项：--verbose"));
    assert.ok(cli(["probe"], ws.dir).err.includes("缺少音频文件"));
    assert.ok(cli(["take-add", "ai-music/x"], ws.dir).err.includes("音频文件"));
    assert.ok(cli(["statuz", "ai-music/x"], ws.dir).err.includes("没有这个命令：statuz"));
    assert.equal(cli(["status", "ai-music/x", "--help"], ws.dir).code, 0);
  } finally {
    await ws.clean();
  }
});

test("docs: 没有零宽字符、占位标记和写漏的草稿", async () => {
  const files = await textFiles(root);
  assert.ok(files.length >= 30);
  for (const file of files) {
    const text = await read(file);
    assert.equal(/[\u200B-\u200D\u2060\uFEFF]/u.test(text), false, `${basename(file)} 里有零宽字符`);
    assert.equal(/\b(TO)(DO)\b|\b(FIX)(ME)\b/.test(text), false, `${basename(file)} 里有没写完的标记`);
    assert.equal(DRAFT.test(text), false, `${basename(file)} 里有草稿痕迹`);
  }
  for (const name of REFERENCE_FILES) {
    const text = await read(join(skill, "references", name));
    assert.ok(text.trim().length > 400, `${name} 太短`);
    assert.equal(/^# /m.test(text), true, `${name} 要有一级标题`);
  }
});
