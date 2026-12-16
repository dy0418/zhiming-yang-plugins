#!/usr/bin/env node
// Agent 开发的工程估算，零依赖，需要 Node.js 18 及以上。
//
//   node calc.mjs <子命令> [参数] [--in 输入.json] [--out 输出.md] [--json]
//   node calc.mjs --list              列出全部子命令
//   node calc.mjs <子命令> --help     列出这个子命令的参数
//
// 参数直接写在命令行上（--steps 5 --success 0.95），清单类的参数放进 JSON 文件用 --in 传入。
// 输出是 Markdown 数据底稿，不是结论；末尾的口径和假设要读。
import { existsSync } from "node:fs";
import { fail, flags, pct, table, today, writeText } from "./lib/cli.mjs";
import { mergeRaw, resolveInputs } from "./lib/schema.mjs";
import { costCalcs, designCalcs, evalCalcs, opsCalcs, bizCalcs } from "./lib/calc-agent.mjs";

const GROUPS = [
  ["成本", costCalcs],
  ["设计", designCalcs],
  ["评测", evalCalcs],
  ["运行", opsCalcs],
  ["商业化", bizCalcs],
];
const CALCS = Object.fromEntries(GROUPS.flatMap(([, calcs]) => Object.entries(calcs)));

const usage = ["用法：", "  node calc.mjs <子命令> [参数] [--in 输入.json] [--out 输出.md] [--json]", "  node calc.mjs --list", "  node calc.mjs <子命令> --help", "", "子命令：", ...GROUPS.map(([group, calcs]) => `  ${group}：${Object.entries(calcs).map(([name, def]) => `${name}（${def.brief}）`).join("；")}`)].join("\n");

const [command, ...rest] = process.argv.slice(2);
const showHelp = (name) => {
  const def = CALCS[name];
  if (!def) fail([`没有叫「${name}」的子命令。`, usage]);
  console.log(`${name}：${def.title}`);
  console.log(def.brief);
  console.log("");
  console.log(table(["参数", "含义", "单位", "必填", "默认值"], Object.entries(def.schema).map(([key, s]) => [`--${kebabOf(key)}`, s.label, s.unit ?? "", s.required ? "是" : s.type === "string" ? "" : "", s.default === undefined ? "" : s.type === "percent" ? pct(s.default, 0) : String(s.default)])));
  process.exit(0);
};
if (!command || command === "--help" || command === "-h") {
  console.log(usage);
  process.exit(command ? 0 : 1);
}
if (command === "--list" || command === "list") {
  for (const [group, calcs] of GROUPS) for (const [name, def] of Object.entries(calcs)) console.log(`${group}\t${name}\t${def.title}\t${def.brief}`);
  process.exit(0);
}
if (command === "help") {
  const name = rest[0];
  if (!name) fail([usage]);
  showHelp(name);
}
const def = CALCS[command];
if (!def) fail([`没有叫「${command}」的子命令。`, usage]);

const valueKeys = [...Object.keys(def.schema), "in", "out"];
// 参数名接受 kebab（--cached-share）与 camel（--cachedShare）两种写法；归一化成 schema 的 key
const kebabOf = (key) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const normalizeToken = (token) => {
  if (!token.startsWith("--")) return token;
  const body = token.slice(2);
  const eq = body.indexOf("=");
  const rawKey = eq > 0 ? body.slice(0, eq) : body;
  if (rawKey.includes("-")) {
    const camelKey = rawKey.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (valueKeys.includes(camelKey)) return eq > 0 ? `--${camelKey}${body.slice(eq)}` : `--${camelKey}`;
  }
  return token;
};
const args = flags(rest.map(normalizeToken), { usage, value: valueKeys, bool: ["json"] });
if (args.help || args.positionals.length) {
  if (args.help) showHelp(command);
  fail([`子命令 ${command} 不接受位置参数：${args.positionals.join(" ")}`, `  node calc.mjs ${command} --help`]);
}
const raw = mergeRaw(args, valueKeys);
const { input, assumptions } = resolveInputs(raw, def.schema);
const result = def.run(input);
if (!result.rows.length) fail(result.verdicts, "算不了：");

const showValue = (key, s) => {
  const value = input[key];
  if (s.type === "array") return `${value.length} 项`;
  if (s.type === "percent") return pct(value, 1);
  return typeof value === "number" ? String(value) : String(value ?? "");
};
const defaulted = new Set(assumptions.map((text) => /^「(.+?)」/.exec(text)?.[1]).filter(Boolean));
const inputTable = table(
  ["项目", "取值", "备注"],
  Object.entries(def.schema)
    .filter(([key]) => input[key] !== undefined)
    .map(([key, s]) => [s.label, `${showValue(key, s)}${s.unit ? ` ${s.unit}` : ""}`, defaulted.has(s.label) ? "默认值" : ""])
);
const sections = [
  `# ${def.title}`,
  "",
  def.brief,
  "",
  "## 输入",
  "",
  inputTable,
  "",
  "## 计算",
  "",
  table(["指标", "数值", "说明"], result.rows),
  ...(result.table ? ["", table(result.table.head, result.table.rows)] : []),
  "",
  "## 怎么看",
  "",
  ...result.verdicts.map((text) => `- ${text}`),
  "",
  "## 口径与假设",
  "",
  ...[...assumptions, ...(result.notes ?? [])].map((text) => `- ${text}`),
  "",
  `由 calc.mjs ${command} 于 ${today()} 生成。输入里标了「默认值」的和来自估计的数字，写进方案时注明是假设；结果用于定数量级和筛选方案，落地前用实测数据复核。`,
  "",
];
const markdown = sections.join("\n");

if (args.value.out) {
  if (existsSync(args.value.out)) fail([`输出文件已存在：${args.value.out}（换个文件名，或先删掉旧文件）`]);
  const target = writeText(args.value.out, markdown);
  console.log(`已写入：${target}`);
} else if (args.bool.json) {
  console.log(JSON.stringify({ command, input, ...result.json }, null, 2));
} else {
  process.stdout.write(`${markdown}\n`);
}
