#!/usr/bin/env node
// 项目进度与全链路覆盖：init 建项目，status 看进度，done 标记完成（全链路设计这一步会检查覆盖卡），
// skip 跳过，reopen 重做，mode / form 记录路线与形态，decide / assume 记录决策与假设，
// template 生成覆盖卡骨架，cover 检查覆盖卡，asks 列出每一环要回答的问题。
//
//   node chain.mjs <init|status|done|skip|reopen|mode|form|decide|assume|template|cover|asks> ...
//
// 项目放在工作区的 embodied-ai/<项目目录>/ 下。--root 指定工作区（默认取 CLAUDE_PROJECT_DIR，再不然取当前目录）。
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, flags, readJson, stamp, table, workspaceRoot, writeText } from "./lib/cli.mjs";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const CHAIN = readJson(join(DATA, "chain.json"));
const TAXONOMY = readJson(join(DATA, "taxonomy.json"));
const STAGES = CHAIN.stages;
const SEGMENTS = CHAIN.segments;
const NODES = SEGMENTS.flatMap((segment) => segment.nodes.map((node) => ({ ...node, segment: segment.id, segmentName: segment.name })));
const APPROACHES = { design: "自研", buy: "外购", reuse: "复用或开源", na: "不涉及", todo: "待定" };
const ROOT_NAME = "embodied-ai";
const STATE_LABEL = { todo: "待办", done: "已完成", stale: "需重做", skipped: "跳过" };

const USAGE = [
  "用法：",
  '  node chain.mjs init <项目目录> --name "<项目名称>" [--mode hybrid]',
  "  node chain.mjs status [项目目录] [--root <工作区>]",
  '  node chain.mjs done <项目目录> <阶段 id> [--allow-missing --note "<原因>"]',
  '  node chain.mjs skip <项目目录> <阶段 id> --note "<原因>"',
  "  node chain.mjs reopen <项目目录> <阶段 id>",
  "  node chain.mjs mode <项目目录> <路线 id>",
  "  node chain.mjs form <项目目录> <形态 id>",
  '  node chain.mjs decide <项目目录> --note "<决策>"',
  '  node chain.mjs assume <项目目录> --note "<假设>"',
  "  node chain.mjs template <项目目录> [--mode <路线>] [--form <形态>]",
  "  node chain.mjs cover <chain.json> [--md <输出文件>]",
  "  node chain.mjs asks [<段 id> | <环 id>]",
  "",
  `阶段 id：${STAGES.map((stage) => stage.id).join("、")}`,
  `路线 id：${Object.keys(CHAIN.modes).join("、")}`,
  `形态 id：${TAXONOMY.forms.map((form) => form.id).join("、")}`,
  `段 id：${SEGMENTS.map((segment) => segment.id).join("、")}`,
].join("\n");

const isDir = (path) => existsSync(path) && statSync(path).isDirectory();
const byId = (list) => Object.fromEntries(list.map((item) => [item.id, item]));

/** 阶段缺哪些产物 */
function missingOf(projectDir, stage) {
  const missing = [];
  const base = join(projectDir, stage.dir);
  for (const file of stage.files ?? []) {
    if (!existsSync(join(base, file))) missing.push(`${stage.dir}/${file}`);
    else if (!readFileSync(join(base, file), "utf8").trim()) missing.push(`${stage.dir}/${file}（是空文件）`);
  }
  return missing;
}

const load = (dir) => {
  const path = join(dir, "project.json");
  if (!existsSync(path)) fail([`${dir} 下没有 project.json，不是这个技能建的项目。`, '新建项目用：node chain.mjs init <项目目录> --name "<项目名称>"'], "找不到项目：");
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail([`${path} 不是合法的 JSON：${error.message}`]);
  }
};
const save = (dir, project) => {
  project.updatedAt = stamp();
  writeText(join(dir, "project.json"), `${JSON.stringify(project, null, 2)}\n`);
};
const stageOf = (id) => {
  const stage = STAGES.find((s) => s.id === id);
  if (!stage) fail([`没有叫「${id}」的阶段。可用：${STAGES.map((s) => s.id).join("、")}`]);
  return stage;
};
const nextStage = (project) => STAGES.find((stage) => !["done", "skipped"].includes(project.stages[stage.id]?.state));

/** 生成覆盖卡骨架 */
const blankCard = (slug, mode, form) => ({
  project: slug,
  mode,
  form: form || "undecided",
  route: "",
  nodes: Object.fromEntries(NODES.map((node) => [node.id, { approach: "todo", decision: "", owner: "", open: "" }])),
});

/**
 * 检查覆盖卡。返回 { errors, unresolved, rows }。
 * 每一环必须有做法和结论；「不涉及」必须写理由；「待定」或缺失都算未决。
 */
export function checkCard(card) {
  const errors = [];
  const unresolved = [];
  if (!card || typeof card !== "object") return { errors: ["覆盖卡不是一个 JSON 对象"], unresolved: NODES.map((node) => ({ ...node, why: "缺失" })), rows: [] };
  if (!card.nodes || typeof card.nodes !== "object") errors.push("覆盖卡里没有 nodes 对象");
  for (const key of Object.keys(card.nodes ?? {})) if (!NODES.some((node) => node.id === key)) errors.push(`覆盖卡里的「${key}」不是链路上的环（可用：${NODES.map((node) => node.id).join("、")}）`);
  const rows = [];
  for (const node of NODES) {
    const entry = card.nodes?.[node.id] ?? {};
    const approach = entry.approach ?? "todo";
    let why = "";
    if (!(approach in APPROACHES)) {
      errors.push(`${node.code} ${node.name}：做法「${approach}」不认识（可用：${Object.entries(APPROACHES).map(([k, v]) => `${k}（${v}）`).join("、")}）`);
      why = "做法不认识";
    } else if (approach === "todo") why = "待定";
    else if (approach === "na" && !`${entry.open ?? ""}${entry.note ?? ""}`.trim()) {
      errors.push(`${node.code} ${node.name}：标了「不涉及」必须写理由（写在 open 或 note 里）`);
      why = "不涉及但没写理由";
    } else if (approach !== "na" && !`${entry.decision ?? ""}`.trim()) {
      why = approach === "na" ? "" : "缺结论（decision）";
    }
    if (why) unresolved.push({ ...node, why });
    rows.push([node.segmentName, `${node.code} ${node.name}`, APPROACHES[approach] ?? approach, entry.decision || entry.note || "", why]);
  }
  return { errors, unresolved, rows };
}

/** 覆盖卡表格与结论 */
export function coverageReport(card) {
  const { errors, unresolved, rows } = checkCard(card);
  const na = rows.filter((row) => row[2] === APPROACHES.na).length;
  const settled = rows.length - unresolved.length - na;
  const cut = (text) => (text.length > 60 ? `${text.slice(0, 60)}…` : text);
  const lines = [
    `# 全链路覆盖检查：${card?.project ?? ""}`,
    "",
    `总体路线：${card?.route?.trim() || "（未写）"}　路线：${CHAIN.modes[card?.mode] ?? card?.mode ?? "未定"}　形态：${TAXONOMY.forms.find((form) => form.id === card?.form)?.name ?? card?.form ?? "未定"}`,
    "",
    `十八环里已定 ${settled} 环、不涉及 ${na} 环、待定 ${unresolved.length} 环。`,
    "",
    table(["段", "环", "做法", "结论", "未决"], rows.map((row) => [row[0], row[1], row[2], cut(row[3]), row[4]])),
  ];
  if (errors.length) {
    lines.push("", "## 格式问题", "", ...errors.map((text) => `- ${text}`));
  }
  if (unresolved.length) {
    lines.push("", "## 待定的环和要回答的问题", "");
    for (const node of unresolved) {
      lines.push(`- **${node.code} ${node.name}**（${node.why}）`);
      for (const ask of node.asks) lines.push(`  - ${ask}`);
    }
  } else if (!errors.length) {
    lines.push("", "## 结论", "", "十八环都有结论，可以进入下一阶段。");
  }
  return { errors, unresolved, settled, na, text: lines.join("\n") };
}

const [command, ...rest] = process.argv.slice(2);
if (!command || command === "-h" || command === "--help") {
  console.log(USAGE);
  process.exit(command ? 0 : 1);
}
const args = flags(rest, { usage: USAGE, value: ["name", "note", "root", "mode", "form", "md"], bool: ["allow-missing"] });
const [target, id] = args.positionals;

if (command === "asks") {
  const scope = target ? SEGMENTS.filter((segment) => segment.id === target || segment.nodes.some((node) => node.id === target)) : SEGMENTS;
  if (target && !scope.length) fail([`没有叫「${target}」的段或环。段：${SEGMENTS.map((s) => s.id).join("、")}；环：${NODES.map((n) => n.id).join("、")}`]);
  for (const segment of scope) {
    console.log(`## ${segment.name}：${segment.question}`);
    for (const node of segment.nodes) {
      console.log(`- ${node.code} ${node.name}（${node.id}）：${node.scope}`);
      for (const ask of node.asks) console.log(`  - ${ask}`);
      console.log(`  产出：${node.outputs.join("、")}`);
    }
    console.log("");
  }
  process.exit(0);
}

if (command === "cover") {
  if (!target) fail(["cover 需要覆盖卡文件。", "  node chain.mjs cover <chain.json>"]);
  const card = readJson(resolve(target), "覆盖卡");
  const report = coverageReport(card);
  if (args.value.md) {
    if (existsSync(args.value.md)) fail([`输出文件已存在：${args.value.md}（换个文件名，或先删掉旧文件）`]);
    writeText(args.value.md, `${report.text}\n`);
    console.log(`已写入：${resolve(args.value.md)}`);
  } else {
    console.log(report.text);
  }
  console.log("");
  console.log(`结论：${report.unresolved.length || report.errors.length ? `还有 ${report.unresolved.length} 环待定、${report.errors.length} 处格式问题，不能标记完成` : `十八环都有结论（已定 ${report.settled} 环、不涉及 ${report.na} 环）`}`);
  process.exit(report.unresolved.length || report.errors.length ? 1 : 0);
}

if (command === "init") {
  if (!target) fail(["init 需要项目目录，例如 embodied-ai/warehouse-tote-picking。", USAGE]);
  if (!args.value.name) fail(['init 需要 --name 写项目的中文或英文名称，目录名只用小写字母、数字和连字符。', USAGE]);
  const dir = resolve(target);
  const slug = dir.split(/[\\/]/).pop();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) fail([`项目目录名「${slug}」只能用小写字母、数字和连字符，例如 warehouse-tote-picking`]);
  if (existsSync(join(dir, "project.json"))) fail([`${dir} 已经是一个项目。换一个目录名，或者直接用 status 查看它的进度。`]);
  const mode = args.value.mode || "hybrid";
  if (!(mode in CHAIN.modes)) fail([`路线「${mode}」不认识。可用：${Object.entries(CHAIN.modes).map(([k, v]) => `${k}（${v}）`).join("、")}`]);
  for (const stage of STAGES) mkdirSync(join(dir, stage.dir), { recursive: true });
  const project = {
    name: args.value.name,
    mode,
    form: "",
    createdAt: stamp(),
    updatedAt: stamp(),
    stages: Object.fromEntries(STAGES.map((stage) => [stage.id, { state: "todo", at: "", note: "" }])),
    decisions: [],
    assumptions: [],
  };
  save(dir, project);
  console.log(`已建项目「${project.name}」：${dir}`);
  console.log(`路线：${CHAIN.modes[mode]}；第一步：${STAGES[0].name}（${STAGES[0].id}）`);
  process.exit(0);
}

if (command === "template") {
  if (!target) fail(["template 需要项目目录。", "  node chain.mjs template <项目目录>"]);
  const dir = resolve(target);
  const slug = dir.split(/[\\/]/).pop();
  const mode = args.value.mode || (existsSync(join(dir, "project.json")) ? load(dir).mode : "hybrid");
  if (!(mode in CHAIN.modes)) fail([`路线「${mode}」不认识。可用：${Object.keys(CHAIN.modes).join("、")}`]);
  const form = args.value.form ? (TAXONOMY.forms.some((f) => f.id === args.value.form) ? args.value.form : fail([`形态「${args.value.form}」不认识。可用：${TAXONOMY.forms.map((f) => f.id).join("、")}`])) : existsSync(join(dir, "project.json")) ? load(dir).form : "";
  const out = join(dir, "02-design", "chain.json");
  if (existsSync(out)) fail([`${out} 已存在。直接改它，或用 cover 检查。`]);
  mkdirSync(dirname(out), { recursive: true });
  writeText(out, `${JSON.stringify(blankCard(slug, mode, form), null, 2)}\n`);
  console.log(`已生成覆盖卡骨架：${out}`);
  console.log("做法（approach）取值：design 自研、buy 外购、reuse 复用或开源、na 不涉及（要写理由）、todo 待定。每环的 decision 写结论。");
  process.exit(0);
}

if (command === "status" && !target) {
  const root = join(workspaceRoot(args.value.root), ROOT_NAME);
  if (!isDir(root)) {
    console.log(`${root} 下还没有项目。新建：node chain.mjs init ${ROOT_NAME}/<项目目录> --name "<项目名称>"`);
    process.exit(0);
  }
  const projects = readdirSync(root)
    .map((name) => join(root, name))
    .filter((path) => existsSync(join(path, "project.json")))
    .map((path) => ({ path, project: load(path) }))
    .sort((a, b) => (a.project.updatedAt < b.project.updatedAt ? 1 : -1));
  if (!projects.length) {
    console.log(`${root} 下还没有项目。新建：node chain.mjs init ${ROOT_NAME}/<项目目录> --name "<项目名称>"`);
    process.exit(0);
  }
  for (const { path, project } of projects) {
    const doneCount = STAGES.filter((s) => project.stages?.[s.id]?.state === "done").length;
    const skipped = STAGES.filter((s) => project.stages?.[s.id]?.state === "skipped").length;
    const required = STAGES.length - skipped;
    const formName = TAXONOMY.forms.find((f) => f.id === project.form)?.name ?? "形态未定";
    console.log(`${project.name}　${path.split(/[\\/]/).pop()}　${CHAIN.modes[project.mode] ?? project.mode}　${formName}　已完成 ${doneCount}/${required}${skipped ? `（跳过 ${skipped}）` : ""}　更新于 ${project.updatedAt}`);
  }
  console.log("看某个项目的详情：node chain.mjs status <项目目录>");
  process.exit(0);
}

if (!["status", "done", "skip", "reopen", "mode", "form", "decide", "assume"].includes(command)) fail([`不认识的命令「${command}」。`, USAGE]);
if (!target) fail([`${command} 需要项目目录。`, USAGE]);
const dir = resolve(target);
const project = load(dir);

if (command === "status") {
  const next = nextStage(project);
  console.log(`项目：${project.name}`);
  console.log(`目录：${dir}`);
  console.log(`路线：${CHAIN.modes[project.mode] ?? project.mode}　形态：${TAXONOMY.forms.find((f) => f.id === project.form)?.name ?? "未定"}　创建：${project.createdAt}　更新：${project.updatedAt}`);
  console.log("");
  for (const stage of STAGES) {
    const record = project.stages[stage.id] ?? { state: "todo", at: "", note: "" };
    const missing = record.state === "done" ? [] : missingOf(dir, stage);
    const mark = record.state === "done" ? "✓" : record.state === "stale" ? "!" : record.state === "skipped" ? "–" : stage === next ? "→" : "○";
    const tail =
      record.state === "done" ? record.at.slice(0, 10) : record.state === "skipped" ? `已跳过：${record.note || "没写原因"}` : missing.length ? `缺：${missing.join("、")}` : "产物齐了，待标记完成";
    console.log(`  ${mark} ${stage.dir} ${stage.name}（${stage.id}）　${tail}`);
    if (record.state !== "skipped" && record.note && record.state !== "done") console.log(`      备注：${record.note}`);
  }
  console.log("");
  console.log(`下一步：${next ? `${next.name}（${next.id}）。完成标准：${next.gate}` : "各阶段都已完成或跳过"}`);
  for (const decision of project.decisions ?? []) console.log(`决策：${decision.text}（${decision.at.slice(0, 10)}）`);
  for (const assumption of project.assumptions ?? []) console.log(`待确认假设：${assumption.text}（${assumption.at.slice(0, 10)}）`);
  process.exit(0);
}

if (command === "done") {
  const stage = stageOf(id);
  const missing = missingOf(dir, stage);
  const coverage = [];
  if (stage.id === "design" && !missing.includes("02-design/chain.json")) {
    const report = coverageReport(readJson(join(dir, "02-design", "chain.json"), "覆盖卡"));
    if (report.errors.length || report.unresolved.length) coverage.push(...report.errors, ...report.unresolved.map((node) => `${node.code} ${node.name}：${node.why}`));
  }
  if ((missing.length || coverage.length) && !args.bool["allow-missing"]) {
    fail(
      [
        ...(missing.length ? [`阶段「${stage.name}」还缺产物：${missing.join("、")}`] : []),
        ...(coverage.length ? ["全链路覆盖卡还没过检查：", ...coverage.map((text) => `  · ${text}`), "  改 02-design/chain.json 后用 node chain.mjs cover <chain.json> 复查"] : []),
        `确实做不出来时用：node chain.mjs done <项目目录> ${stage.id} --allow-missing --note "<原因>"`,
      ],
      "还不能标记完成："
    );
  }
  project.stages[stage.id] = { state: "done", at: stamp(), note: missing.length || coverage.length ? args.value.note || "产物不全" : "" };
  save(dir, project);
  const next = nextStage(project);
  console.log(`${stage.name} 已完成${missing.length || coverage.length ? `（有缺项，已记录原因）` : ""}。下一步：${next ? `${next.name}（${next.id}）` : "各阶段都已完成或跳过"}`);
  process.exit(0);
}

if (command === "skip") {
  const stage = stageOf(id);
  if (!args.value.note) fail([`skip 需要 --note 写下跳过的原因，例如「外购成熟能力，不涉及训练」。`, `  node chain.mjs skip <项目目录> ${stage.id} --note "<原因>"`]);
  for (const later of STAGES.slice(STAGES.indexOf(stage) + 1)) {
    if (project.stages[later.id]?.state === "done") project.stages[later.id] = { ...project.stages[later.id], state: "stale" };
  }
  project.stages[stage.id] = { state: "skipped", at: stamp(), note: args.value.note };
  save(dir, project);
  const next = nextStage(project);
  console.log(`${stage.name} 已跳过：${args.value.note}。下一步：${next ? `${next.name}（${next.id}）` : "各阶段都已完成或跳过"}`);
  process.exit(0);
}

if (command === "reopen") {
  const stage = stageOf(id);
  const affected = [];
  for (const later of STAGES.slice(STAGES.indexOf(stage) + 1)) {
    if (project.stages[later.id]?.state === "done") {
      project.stages[later.id] = { ...project.stages[later.id], state: "stale" };
      affected.push(later.name);
    }
  }
  project.stages[stage.id] = { state: "todo", at: "", note: "" };
  save(dir, project);
  console.log(`${stage.name} 已改回待办。${affected.length ? `${affected.join("、")} 受影响，标成了需重做。` : ""}从它开始往下重做。`);
  process.exit(0);
}

if (command === "mode") {
  if (!(id in CHAIN.modes)) fail([`路线「${id ?? ""}」不认识。可用：${Object.entries(CHAIN.modes).map(([k, v]) => `${k}（${v}）`).join("、")}`]);
  project.mode = id;
  save(dir, project);
  console.log(`「${project.name}」的路线记为：${CHAIN.modes[id]}`);
  process.exit(0);
}

if (command === "form") {
  const form = TAXONOMY.forms.find((f) => f.id === id);
  if (!form) fail([`形态「${id ?? ""}」不认识。可用：${TAXONOMY.forms.map((f) => `${f.id}（${f.name}）`).join("、")}`]);
  project.form = id;
  save(dir, project);
  console.log(`「${project.name}」的产品形态记为：${form.name}`);
  process.exit(0);
}

if (!args.value.note) fail([`${command} 需要 --note 写下${command === "decide" ? "决策" : "假设"}的内容。`, USAGE]);
const list = command === "decide" ? (project.decisions ??= []) : (project.assumptions ??= []);
list.push({ at: stamp(), text: args.value.note });
save(dir, project);
console.log(`已记录${command === "decide" ? "决策" : "假设"}：${args.value.note}`);
