// 项目状态：init 建项目，status 看进度和缺什么，done 标记阶段完成，reopen 重做，stage 记录周期阶段，decide / assume 记录决策和假设。
// 用法：node ops.mjs <init|status|done|reopen|stage|decide|assume> [项目目录] [阶段 id 或周期阶段]
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fail, flags, writeText } from "./lib/cli.mjs";

const USAGE = [
  "用法：",
  "  node ops.mjs init <项目目录> --name \"<项目名称>\" [--stage cold-start]",
  "  node ops.mjs status [项目目录] [--root <所有项目所在的目录>]",
  "  node ops.mjs done <项目目录> <阶段 id> [--allow-missing --note \"<原因>\"]",
  "  node ops.mjs reopen <项目目录> <阶段 id>",
  "  node ops.mjs stage <项目目录> <周期阶段>",
  "  node ops.mjs decide <项目目录> --note \"<决策>\"",
  "  node ops.mjs assume <项目目录> --note \"<假设>\"",
].join("\n");

const STAGES = [
  { id: "brief", name: "建档与体检", dir: "01-brief", files: ["brief.md"], optional: ["research.md", "audit.md"] },
  { id: "positioning", name: "定位与人设", dir: "02-positioning", files: ["positioning.md"] },
  { id: "platform", name: "平台与账号", dir: "03-platform", files: ["platform-plan.md", "account-setup.md"] },
  { id: "content-plan", name: "内容体系", dir: "04-content-plan", files: ["content-pillars.md", "topic-bank.md", "calendar.md"], optional: ["calendar.xlsx"] },
  { id: "production", name: "内容生产", dir: "05-production", folders: "script.md" },
  { id: "distribution", name: "分发与社群", dir: "06-distribution", files: ["distribution-plan.md"] },
  { id: "monetization", name: "变现设计", dir: "07-monetization", files: ["monetization.md"] },
  { id: "review", name: "数据复盘", dir: "08-review", anyOf: ["metrics.md", "*-review.md"] },
  { id: "plan", name: "方案汇总", dir: "09-plan", files: ["ops-plan.md"] },
  { id: "scale", name: "规模化与风险", dir: "10-scale", files: ["scale-risk.md"], optionalStage: true },
];
const LIFECYCLE = { prepare: "筹备期", "cold-start": "冷启动期", growth: "增长期", monetize: "变现期", plateau: "平台期", matrix: "矩阵期" };
const ROOT = "overseas-social-ops";
const STATE_LABEL = { todo: "待办", done: "已完成", stale: "需重做", skipped: "跳过" };

const now = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const isDir = (path) => existsSync(path) && statSync(path).isDirectory();

/** 这个阶段缺哪些产物 */
function missingOf(projectDir, stage) {
  const missing = [];
  const base = join(projectDir, stage.dir);
  for (const file of stage.files ?? []) if (!existsSync(join(base, file))) missing.push(`${stage.dir}/${file}`);
  if (stage.folders) {
    const produced = existsSync(base) ? readdirSync(base).filter((name) => isDir(join(base, name)) && existsSync(join(base, name, stage.folders))).length : 0;
    if (!produced) missing.push(`${stage.dir}/ 下至少一个内容目录里有 ${stage.folders}`);
  }
  if (stage.anyOf) {
    const hits = existsSync(base) ? readdirSync(base) : [];
    const ok = stage.anyOf.some((pattern) => (pattern.startsWith("*") ? hits.some((name) => name.endsWith(pattern.slice(1))) : hits.includes(pattern)));
    if (!ok) missing.push(`${stage.dir}/ 下有 ${stage.anyOf.join(" 或 ")}`);
  }
  return missing;
}
const producedItems = (projectDir) => {
  const base = join(projectDir, "05-production");
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((name) => isDir(join(base, name)))
    .sort()
    .map((name) => ({ name, hasScript: existsSync(join(base, name, "script.md")) }));
};

const load = (dir) => {
  const path = join(dir, "project.json");
  if (!existsSync(path)) fail([`${dir} 下没有 project.json，不是这个技能建的项目。`, "新建项目用：node ops.mjs init <项目目录> --name \"<项目名称>\""], "找不到项目：");
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail([`${path} 不是合法的 JSON：${error.message}`]);
  }
};
const save = (dir, project) => {
  project.updatedAt = now();
  writeText(join(dir, "project.json"), `${JSON.stringify(project, null, 2)}\n`);
};
const stageOf = (id) => {
  const stage = STAGES.find((s) => s.id === id);
  if (!stage) fail([`没有叫「${id}」的阶段。可用：${STAGES.map((s) => s.id).join("、")}`]);
  return stage;
};

const [command, ...rest] = process.argv.slice(2);
if (!command || command === "-h" || command === "--help") {
  console.log(USAGE);
  process.exit(command ? 0 : 1);
}
const args = flags(rest, { usage: USAGE, value: ["name", "note", "root", "stage"], bool: ["allow-missing"] });
const [target, id] = args.positionals;

if (command === "init") {
  if (!target) fail(["init 需要项目目录。", USAGE]);
  if (!args.value.name) fail(["init 需要 --name 写项目的中文或英文名称，目录名只用小写字母、数字和连字符。", USAGE]);
  const dir = resolve(target);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(dir.split(/[\\/]/).pop())) fail([`项目目录名「${dir.split(/[\\/]/).pop()}」只能用小写字母、数字和连字符，例如 mia-photo-tips`]);
  if (existsSync(join(dir, "project.json"))) fail([`${dir} 已经是一个项目。换一个目录名，或者直接用 status 查看它的进度。`]);
  const lifecycle = args.value.stage || "prepare";
  if (!(lifecycle in LIFECYCLE)) fail([`周期阶段「${lifecycle}」不认识。可用：${Object.entries(LIFECYCLE).map(([k, v]) => `${k}（${v}）`).join("、")}`]);
  for (const stage of STAGES) mkdirSync(join(dir, stage.dir), { recursive: true });
  const project = {
    name: args.value.name,
    lifecycle,
    createdAt: now(),
    updatedAt: now(),
    stages: Object.fromEntries(STAGES.map((stage) => [stage.id, { state: stage.optionalStage ? "skipped" : "todo", at: "", note: "" }])),
    decisions: [],
    assumptions: [],
  };
  save(dir, project);
  console.log(`已建项目「${project.name}」：${dir}`);
  console.log(`周期阶段：${LIFECYCLE[lifecycle]}；第一步：${STAGES[0].name}（${STAGES[0].id}）`);
  process.exit(0);
}

if (command === "status" && !target) {
  const root = resolve(args.value.root || ROOT);
  if (!isDir(root)) {
    console.log(`${root} 下还没有项目。新建：node ops.mjs init ${ROOT}/<项目目录> --name "<项目名称>"`);
    process.exit(0);
  }
  const projects = readdirSync(root)
    .map((name) => join(root, name))
    .filter((path) => existsSync(join(path, "project.json")))
    .map((path) => ({ path, project: load(path) }))
    .sort((a, b) => (a.project.updatedAt < b.project.updatedAt ? 1 : -1));
  if (!projects.length) {
    console.log(`${root} 下还没有项目。新建：node ops.mjs init ${ROOT}/<项目目录> --name "<项目名称>"`);
    process.exit(0);
  }
  for (const { path, project } of projects) {
    const doneCount = STAGES.filter((s) => project.stages?.[s.id]?.state === "done").length;
    const required = STAGES.filter((s) => !s.optionalStage).length;
    console.log(`${project.name}　${path.split(/[\\/]/).pop()}　${LIFECYCLE[project.lifecycle] ?? project.lifecycle}　已完成 ${doneCount}/${required}　更新于 ${project.updatedAt}`);
  }
  console.log(`看某个项目的详情：node ops.mjs status <项目目录>`);
  process.exit(0);
}

if (!["status", "done", "reopen", "stage", "decide", "assume"].includes(command)) fail([`不认识的命令「${command}」。`, USAGE]);
if (!target) fail([`${command} 需要项目目录。`, USAGE]);
const dir = resolve(target);
const project = load(dir);

if (command === "status") {
  const next = STAGES.find((s) => !s.optionalStage && project.stages[s.id]?.state !== "done");
  console.log(`项目：${project.name}`);
  console.log(`目录：${dir}`);
  console.log(`周期阶段：${LIFECYCLE[project.lifecycle] ?? project.lifecycle}　创建：${project.createdAt}　更新：${project.updatedAt}`);
  console.log("");
  for (const stage of STAGES) {
    const record = project.stages[stage.id] ?? { state: "todo", at: "", note: "" };
    const missing = record.state === "done" ? [] : missingOf(dir, stage);
    const mark = record.state === "done" ? "✓" : record.state === "stale" ? "!" : record.state === "skipped" ? "–" : stage === next ? "→" : "○";
    const tail = record.state === "done" ? record.at.slice(0, 10) : record.state === "skipped" ? "可选阶段，需要时用 done 标记" : missing.length ? `缺：${missing.join("、")}` : "产物齐了，待标记完成";
    console.log(`  ${mark} ${stage.name.padEnd(8, "　")} ${stage.id.padEnd(14)} ${tail}${record.note ? `（${record.note}）` : ""}`);
  }
  console.log("");
  console.log(`下一步：${next ? `${next.name}（${next.id}）` : "必做阶段都已完成"}`);
  const items = producedItems(dir);
  if (items.length) console.log(`已生产的内容 ${items.length} 条：${items.map((i) => i.name).join("、")}`);
  for (const decision of project.decisions ?? []) console.log(`决策：${decision.text}（${decision.at.slice(0, 10)}）`);
  for (const assumption of project.assumptions ?? []) console.log(`待确认假设：${assumption.text}（${assumption.at.slice(0, 10)}）`);
  process.exit(0);
}

if (command === "done") {
  const stage = stageOf(id);
  const missing = missingOf(dir, stage);
  if (missing.length && !args.bool["allow-missing"])
    fail([`阶段「${stage.name}」还缺产物：${missing.join("、")}`, `确实做不出来时用：node ops.mjs done <项目目录> ${stage.id} --allow-missing --note "<原因>"`], "还不能标记完成：");
  project.stages[stage.id] = { state: "done", at: now(), note: missing.length ? args.value.note || "产物不全" : "" };
  save(dir, project);
  const next = STAGES.find((s) => !s.optionalStage && project.stages[s.id]?.state !== "done");
  console.log(`${stage.name} 已完成${missing.length ? `（缺 ${missing.join("、")}，已记录原因）` : ""}。下一步：${next ? `${next.name}（${next.id}）` : "必做阶段都已完成"}`);
  process.exit(0);
}

if (command === "reopen") {
  const stage = stageOf(id);
  const index = STAGES.indexOf(stage);
  const affected = [];
  for (const later of STAGES.slice(index + 1)) {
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

if (command === "stage") {
  if (!(id in LIFECYCLE)) fail([`周期阶段「${id ?? ""}」不认识。可用：${Object.entries(LIFECYCLE).map(([k, v]) => `${k}（${v}）`).join("、")}`]);
  project.lifecycle = id;
  save(dir, project);
  console.log(`「${project.name}」的周期阶段记为：${LIFECYCLE[id]}`);
  process.exit(0);
}

if (!args.value.note) fail([`${command} 需要 --note 写下${command === "decide" ? "决策" : "假设"}的内容。`, USAGE]);
const list = command === "decide" ? (project.decisions ??= []) : (project.assumptions ??= []);
list.push({ at: now(), text: args.value.note });
save(dir, project);
console.log(`已记录${command === "decide" ? "决策" : "假设"}：${args.value.note}`);
