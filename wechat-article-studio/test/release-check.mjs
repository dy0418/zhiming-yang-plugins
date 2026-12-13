// 发布前检查：清单 JSON 能解析、市场条目与清单一致、源码里没有草稿残留。
// 用法：node test/release-check.mjs
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const plugin = join(dirname(fileURLToPath(import.meta.url)), "..");
const market = join(plugin, "..", "marketplace.json");
const read = (path) => readFileSync(path, "utf8").replace(/^\uFEFF/u, "");
const problems = [];

const manifest = JSON.parse(read(join(plugin, ".zcode-plugin", "plugin.json")));
if (basename(plugin) !== manifest.name) problems.push("目录名和清单里的 name 不一致");
if (!/^\d+\.\d+\.\d+$/u.test(manifest.version)) problems.push("version 不是语义化版本号");
if (!manifest.description_i18n || !manifest.description_i18n.en || !manifest.description_i18n["zh-CN"]) problems.push("description_i18n 缺 en 或 zh-CN");
if (manifest.description_i18n && manifest.description_i18n["zh-CN"] !== manifest.description) problems.push("description 与 description_i18n.zh-CN 不一致");

const catalog = JSON.parse(read(market));
const entry = catalog.plugins.find((item) => item.name === manifest.name);
if (!entry) problems.push(`marketplace.json 里没有 ${manifest.name}`);
else {
  if (entry.version !== manifest.version) problems.push(`市场条目版本 ${entry.version} 与清单 ${manifest.version} 不一致`);
  if (entry.source !== `./${manifest.name}`) problems.push(`市场条目 source 应为 ./${manifest.name}，现在是 ${entry.source}`);
  if (entry.description !== manifest.description) problems.push("市场条目的 description 与清单不一致");
  if (entry.description_i18n?.en !== manifest.description_i18n?.en) problems.push("市场条目的英文描述与清单不一致");
  if (entry.description_i18n?.["zh-CN"] !== manifest.description_i18n?.["zh-CN"]) problems.push("市场条目的中文描述与清单不一致");
  const names = catalog.plugins.map((item) => item.name);
  if (names.filter((name) => name === manifest.name).length > 1) problems.push("市场里出现了重复条目");
}

for (const field of ["skills", "commands", "hooks", "mcpServers"]) {
  const value = manifest[field];
  for (const target of Array.isArray(value) ? value : [value]) {
    if (typeof target !== "string") continue;
    if (!existsSync(join(plugin, target.replace("${CLAUDE_PLUGIN_ROOT}/", "")))) problems.push(`清单声明的资源不存在：${target}`);
  }
}

const skillDir = join(plugin, "skills", manifest.name);
const skill = read(join(skillDir, "SKILL.md"));
const frontMatter = /^---\n([\s\S]*?)\n---\n/u.exec(skill);
if (!frontMatter) problems.push("SKILL.md 没有 front matter");
else {
  if (!/^name:\s*wechat-article-studio\s*$/mu.test(frontMatter[1])) problems.push("SKILL.md 的 name 与目录不一致");
  if (!/^description:\s*"/mu.test(frontMatter[1])) problems.push("SKILL.md 的 description 应是带引号的一行");
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = walk(plugin);
// 这几个标记用拼接写，免得这个检查脚本自己被自己查出来
const drafts = [/\bTODO\b/u, /\bFIXME\b/u, /<your[-_ ][^>]+>/iu, new RegExp("待补充" + "内容", "u")];
for (const path of files) {
  if (!/\.(?:json|md|mjs|js|css)$/u.test(path)) continue;
  const text = read(path);
  drafts.forEach((pattern) => {
    if (pattern.test(text)) problems.push(`${relative(plugin, path)} 里有草稿标记 ${pattern}`);
  });
}

for (const name of readdirSync(plugin)) {
  if (["node_modules", "_build", ".git"].includes(name)) problems.push(`插件根目录多了目录 ${name}`);
}

// 参考手册里引用的资产和命令都真实存在
const commands = read(join(skillDir, "scripts", "gzh.mjs"));
for (const match of skill.matchAll(/gzh\.mjs ([a-z-]+)(?: ([a-z-]+))?/gu)) {
  if (!commands.includes(`${match[1]}:`) && !new RegExp(`\\b${match[1]}\\b`, "u").test(commands)) problems.push(`SKILL.md 引用了不存在的命令 ${match[1]}`);
}
for (const match of read(join(skillDir, "references", "cli.md")).matchAll(/gzh\.mjs ([a-z-]+)/gu)) {
  if (!new RegExp(`\\b${match[1]}\\b`, "u").test(commands)) problems.push(`cli.md 引用了不存在的命令 ${match[1]}`);
}
for (const match of skill.matchAll(/`(assets\/[\w.-]+|references\/[\w.-]+)`/gu)) {
  if (!existsSync(join(skillDir, match[1]))) problems.push(`SKILL.md 引用了不存在的文件 ${match[1]}`);
}

console.log(problems.length ? problems.map((problem) => `- ${problem}`).join("\n") : `release check OK：${manifest.name} ${manifest.version}，${files.length} 个文件，市场 ${catalog.name} 共 ${catalog.plugins.length} 个插件`);
process.exitCode = problems.length ? 1 : 0;
