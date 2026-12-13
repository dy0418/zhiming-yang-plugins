#!/usr/bin/env node
/**
 * 个人 IP 流水线的状态工具：建项目、看进度、验收阶段产物、回退重做。
 * 项目状态存在 project.json 里；没有 Node 时可以直接用文件工具读写它（字段见 ../references/project-layout.md）。
 *
 * 用法：node ip.mjs <命令> [参数]
 *   init <项目目录> [--name <IP 名>] [--platforms douyin,xhs,channels]
 *   status [<工作区目录或项目目录>]
 *   done <项目目录> <阶段 id> [--note <备注>] [--allow-missing]
 *   reopen <项目目录> <阶段 id> [--note <备注>]
 *   decide <项目目录> <阶段 id> <决策> [<原因>]
 *   ask <项目目录> <阶段 id> <问题> [<答复>]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const STAGES = [
  { id: "foundation", no: "01", name: "建档与调研", dir: "01-foundation", files: ["profile.md", "research.md"] },
  { id: "positioning", no: "02", name: "定位", dir: "02-positioning", files: ["positioning.md"] },
  { id: "persona", no: "03", name: "人设与账号", dir: "03-persona", files: ["persona.md", "account-setup.md"] },
  { id: "content-plan", no: "04", name: "内容体系", dir: "04-content-plan", files: ["content-pillars.md", "topic-bank.md", "calendar.md"] },
  { id: "production", no: "05", name: "内容生产", dir: "05-production", pieces: true },
  { id: "distribution", no: "06", name: "分发运营", dir: "06-distribution", files: ["distribution-plan.md"] },
  { id: "monetization", no: "07", name: "变现设计", dir: "07-monetization", files: ["monetization.md"] },
  { id: "review", no: "08", name: "数据复盘", dir: "08-review", suffixes: ["metrics.md", "-review.md"] },
  { id: "plan", no: "09", name: "方案汇总", dir: "09-plan", files: ["ip-plan.md", "ip-plan.pptx"] },
];
const PLATFORMS = { douyin: "抖音", xhs: "小红书", channels: "视频号" };
const ON_CAMERA = { yes: "真人出镜", voice: "只出声音", no: "不露脸" };
const STATUS_TEXT = { todo: "待办", doing: "进行中", done: "已完成", stale: "需重做" };
const USAGE = `用法：node ip.mjs <命令> [参数]
  init <项目目录> [--name <IP 名>] [--platforms douyin,xhs,channels]
  status [<工作区目录或项目目录>]
  done <项目目录> <阶段 id> [--note <备注>] [--allow-missing]
  reopen <项目目录> <阶段 id> [--note <备注>]
  decide <项目目录> <阶段 id> <决策> [<原因>]
  ask <项目目录> <阶段 id> <问题> [<答复>]
阶段 id：${STAGES.map((s) => s.id).join("、")}`;

const str = (v) => (typeof v === "string" ? v.trim() : "");

function fail(message) {
  console.error(`错误：${message}`);
  process.exitCode = 1;
}
function nowParts() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const time = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  return { date, iso: `${date}T${time}${sign}${p(Math.floor(Math.abs(offset) / 60))}:${p(Math.abs(offset) % 60)}` };
}
function displayWidth(text) {
  let w = 0;
  for (const ch of String(text)) w += ch.codePointAt(0) >= 0x2E80 ? 2 : 1;
  return w;
}
function pad(text, total) {
  return String(text) + " ".repeat(Math.max(1, total - displayWidth(text)));
}

function save(projectDir, project) {
  writeFileSync(join(projectDir, "project.json"), `${JSON.stringify(project, null, 2)}\n`, "utf8");
}
function load(projectDir) {
  const file = join(projectDir, "project.json");
  if (!existsSync(file)) {
    fail(`找不到项目文件：${file}。先运行 init，或确认路径写对了`);
    return null;
  }
  let project;
  try {
    project = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    fail(`读取或解析 ${file} 失败：${error.message}`);
    return null;
  }
  if (!project || typeof project !== "object") {
    fail(`${file} 的内容不是一个 JSON 对象`);
    return null;
  }
  // 手工维护过的文件可能缺字段，这里补齐，后面的逻辑只用完整的状态。
  project.stages = project.stages && typeof project.stages === "object" ? project.stages : {};
  for (const stage of STAGES) {
    const entry = project.stages[stage.id] && typeof project.stages[stage.id] === "object" ? project.stages[stage.id] : {};
    if (!STATUS_TEXT[entry.status]) entry.status = "todo";
    project.stages[stage.id] = entry;
  }
  project.decisions = Array.isArray(project.decisions) ? project.decisions : [];
  project.openQuestions = Array.isArray(project.openQuestions) ? project.openQuestions : [];
  project.basics = project.basics && typeof project.basics === "object" ? project.basics : {};
  return project;
}
function findStage(id) {
  const stage = STAGES.find((s) => s.id === id);
  if (!stage) fail(`未知的阶段 id「${id || ""}」。可用：${STAGES.map((s) => s.id).join("、")}`);
  return stage;
}
function subdirs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => !name.startsWith(".") && statSync(join(dir, name)).isDirectory())
    .sort();
}
// 一个阶段标记完成前必须有的产物；返回缺失项的列表，空列表表示齐全。
function missingOf(projectDir, stage) {
  const dir = join(projectDir, stage.dir);
  const rel = (name) => `${stage.dir}/${name}`;
  if (!existsSync(dir)) return stage.files ? stage.files.map(rel) : [`${stage.dir}/（目录不存在）`];
  if (stage.pieces) {
    const ready = subdirs(dir).filter((name) => existsSync(join(dir, name, "script.md")) && existsSync(join(dir, name, "caption.md")));
    return ready.length ? [] : [`${stage.dir}/<日期>-<slug>/ 下的 script.md 和 caption.md（至少一条内容）`];
  }
  if (stage.suffixes) {
    const files = readdirSync(dir).filter((name) => statSync(join(dir, name)).isFile());
    return stage.suffixes.some((suffix) => files.some((name) => name.endsWith(suffix))) ? [] : stage.suffixes.map(rel);
  }
  return stage.files.filter((name) => !existsSync(join(dir, name))).map(rel);
}
function nextLine(project) {
  const next = STAGES.find((stage) => project.stages[stage.id].status !== "done");
  return next ? `下一步：${next.no} ${next.name}` : "九个阶段全部完成";
}
function countFiles(dir) {
  if (!existsSync(dir)) return 0;
  return readdirSync(dir).reduce((n, name) => n + (statSync(join(dir, name)).isDirectory() ? countFiles(join(dir, name)) : 1), 0);
}

function printProject(projectDir) {
  const project = load(projectDir);
  if (!project) return;
  const b = project.basics;
  console.log(`项目：${project.name || basename(projectDir)}（${basename(projectDir)}）`);
  const platforms = (Array.isArray(b.platforms) ? b.platforms : []).map((p) => PLATFORMS[p] || p).join("、");
  const facts = [
    str(b.niche) && `赛道：${str(b.niche)}`,
    str(b.goal) && `目标：${str(b.goal)}`,
    platforms && `平台：${platforms}`,
    ON_CAMERA[b.onCamera] && `出镜：${ON_CAMERA[b.onCamera]}`,
    b.hoursPerWeek !== null && b.hoursPerWeek !== undefined && str(String(b.hoursPerWeek)) && `每周 ${b.hoursPerWeek} 小时`,
    str(b.budget) && `预算：${str(b.budget)}`,
  ].filter(Boolean);
  if (facts.length) console.log(facts.join("　｜　"));
  console.log(`路径：${projectDir}`);
  console.log("进度");
  for (const stage of STAGES) {
    const entry = project.stages[stage.id];
    let mark = "[ ]";
    if (entry.status === "done") mark = entry.missing && entry.missing.length ? "[!]" : "[x]";
    else if (entry.status === "stale" || entry.status === "doing") mark = entry.status === "stale" ? "[!]" : "[~]";
    let text = STATUS_TEXT[entry.status];
    if (entry.status === "done") {
      if (str(entry.completedAt)) text += ` ${str(entry.completedAt).slice(0, 10)}`;
      if (entry.missing && entry.missing.length) text += `，产物不全：${entry.missing.join("、")}`;
    }
    if (entry.status === "stale" && str(entry.wasDoneAt)) text += `（原完成于 ${str(entry.wasDoneAt).slice(0, 10)}）`;
    if (entry.status === "doing" || entry.status === "stale") {
      const missing = missingOf(projectDir, stage);
      if (missing.length) text += `　缺：${missing.join("、")}`;
    }
    if (str(entry.note)) text += `　备注：${str(entry.note)}`;
    console.log(`${mark} ${stage.no} ${pad(stage.name, 12)}${text}`);
  }
  console.log(nextLine(project));
  const production = join(projectDir, "05-production");
  const pieces = subdirs(production);
  if (pieces.length) {
    console.log("内容（05-production）");
    for (const name of pieces) {
      const dir = join(production, name);
      const has = ["script.md", "caption.md", "prompts.md"].filter((f) => existsSync(join(dir, f)));
      const assets = countFiles(join(dir, "assets"));
      console.log(`- ${pad(name, 34)}${(has.join("  ") || "（还没有文件）") + (assets ? `  素材 ${assets} 个` : "")}`);
    }
  }
  const reviewDir = join(projectDir, "08-review");
  const reviews = existsSync(reviewDir) ? readdirSync(reviewDir).filter((f) => f.endsWith("-review.md")).sort() : [];
  if (reviews.length) console.log(`复盘（08-review）：${reviews.join("、")}`);
  if (project.decisions.length) {
    console.log("决策");
    for (const d of project.decisions) console.log(`- ${str(d.date) || "未记日期"} ${str(d.stage)}：${str(d.decision)}${str(d.why) ? `（${str(d.why)}）` : ""}`);
  }
  if (project.openQuestions.length) {
    console.log("待确认");
    for (const q of project.openQuestions) console.log(`- ${str(q.date) || "未记日期"} ${str(q.stage)}：${str(q.question)}${str(q.answer) ? ` → ${str(q.answer)}` : "（未答复）"}`);
  }
}

function cmdInit(positional, options) {
  if (!positional[0]) return fail("用法：init <项目目录> [--name <IP 名>] [--platforms douyin,xhs,channels]");
  const projectDir = resolve(positional[0]);
  const slug = basename(projectDir);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    return fail(`项目目录名只能用小写字母、数字和连字符：「${slug}」。中文名用 --name 传`);
  }
  if (existsSync(join(projectDir, "project.json"))) return fail(`项目已存在：${projectDir}`);
  const platforms = str(options.platforms || "douyin,xhs,channels")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const bad = platforms.filter((p) => !PLATFORMS[p]);
  if (bad.length) return fail(`不支持的平台：${bad.join("、")}。可用：${Object.keys(PLATFORMS).join("、")}`);
  const { iso } = nowParts();
  const project = {
    schemaVersion: 1,
    name: str(options.name) || slug,
    type: "personal",
    createdAt: iso,
    updatedAt: iso,
    basics: { niche: "", goal: "", platforms, onCamera: "", hoursPerWeek: null, budget: "" },
    stages: Object.fromEntries(STAGES.map((stage) => [stage.id, { status: "todo" }])),
    decisions: [],
    openQuestions: [],
  };
  for (const stage of STAGES) mkdirSync(join(projectDir, stage.dir), { recursive: true });
  save(projectDir, project);
  console.log(`已建项目：${project.name}（${projectDir}）`);
  console.log(`下一步：${STAGES[0].no} ${STAGES[0].name}`);
}

function cmdStatus(positional) {
  const target = positional[0] ? resolve(positional[0]) : process.cwd();
  let projects = [];
  if (existsSync(join(target, "project.json"))) projects = [target];
  else {
    const root = basename(target) === "ip-studio" ? target : join(target, "ip-studio");
    if (existsSync(root)) projects = subdirs(root).filter((name) => existsSync(join(root, name, "project.json"))).map((name) => join(root, name));
  }
  if (!projects.length) {
    console.log(`没有找到 IP 项目（查找位置：${join(target, "ip-studio")}）。`);
    console.log('新建：node ip.mjs init ip-studio/<项目> --name "<IP 名>"');
    return;
  }
  projects.forEach((dir, i) => {
    if (i) console.log("");
    printProject(dir);
  });
}

function cmdDone(positional, options) {
  const [dir, id] = positional;
  if (!dir || !id) return fail("用法：done <项目目录> <阶段 id> [--note <备注>] [--allow-missing]");
  const projectDir = resolve(dir);
  const project = load(projectDir);
  if (!project) return;
  const stage = findStage(id);
  if (!stage) return;
  const missing = missingOf(projectDir, stage);
  if (missing.length && !options["allow-missing"]) {
    console.error(`不能标记完成：${stage.no} ${stage.name} 还缺少必需产物`);
    for (const name of missing) console.error(`  - ${name}`);
    console.error('补齐后再运行；确实做不出来时，加 --allow-missing --note "<原因>"，缺的会记进状态。');
    process.exitCode = 1;
    return;
  }
  const { iso } = nowParts();
  const entry = project.stages[stage.id];
  entry.status = "done";
  entry.completedAt = iso;
  delete entry.wasDoneAt;
  if (missing.length) entry.missing = missing;
  else delete entry.missing;
  if (str(options.note)) entry.note = str(options.note);
  project.updatedAt = iso;
  save(projectDir, project);
  console.log(`已完成：${stage.no} ${stage.name}`);
  if (missing.length) console.log(`  产物不全，已记录：${missing.join("、")}`);
  const index = STAGES.indexOf(stage);
  if (index > 0 && project.stages[STAGES[index - 1].id].status !== "done") {
    console.log(`注意：前置阶段「${STAGES[index - 1].no} ${STAGES[index - 1].name}」还没有完成`);
  }
  console.log(nextLine(project));
}

function cmdReopen(positional, options) {
  const [dir, id] = positional;
  if (!dir || !id) return fail("用法：reopen <项目目录> <阶段 id> [--note <备注>]");
  const projectDir = resolve(dir);
  const project = load(projectDir);
  if (!project) return;
  const stage = findStage(id);
  if (!stage) return;
  const entry = project.stages[stage.id];
  entry.status = "todo";
  delete entry.completedAt;
  delete entry.missing;
  if (str(options.note)) entry.note = str(options.note);
  const stale = [];
  for (const later of STAGES.slice(STAGES.indexOf(stage) + 1)) {
    const e = project.stages[later.id];
    if (e.status === "done") {
      e.status = "stale";
      if (str(e.completedAt)) e.wasDoneAt = e.completedAt;
      delete e.completedAt;
      delete e.missing;
      stale.push(`${later.no} ${later.name}`);
    }
  }
  project.updatedAt = nowParts().iso;
  save(projectDir, project);
  console.log(`已重开：${stage.no} ${stage.name}`);
  if (stale.length) console.log(`需重做：${stale.join("、")}`);
  console.log(nextLine(project));
}

function cmdRecord(kind, positional) {
  const [dir, id, text, extra] = positional;
  const usage = kind === "decide" ? "decide <项目目录> <阶段 id> <决策> [<原因>]" : "ask <项目目录> <阶段 id> <问题> [<答复>]";
  if (!dir || !id || !text) return fail(`用法：${usage}`);
  const projectDir = resolve(dir);
  const project = load(projectDir);
  if (!project) return;
  const stage = findStage(id);
  if (!stage) return;
  const { date, iso } = nowParts();
  const list = kind === "decide" ? project.decisions : project.openQuestions;
  list.push({ date, stage: stage.id, ...(kind === "decide" ? { decision: text, why: str(extra) } : { question: text, answer: str(extra) }) });
  project.updatedAt = iso;
  save(projectDir, project);
  console.log(kind === "decide" ? `已记录决策（${stage.no} ${stage.name}）：${text}` : `已记录待确认（${stage.no} ${stage.name}）：${text}`);
}

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    name: { type: "string" },
    platforms: { type: "string" },
    note: { type: "string" },
    "allow-missing": { type: "boolean" },
  },
});
const [command, ...rest] = positionals;
if (command === "init") cmdInit(rest, values);
else if (command === "status") cmdStatus(rest);
else if (command === "done") cmdDone(rest, values);
else if (command === "reopen") cmdReopen(rest, values);
else if (command === "decide" || command === "ask") cmdRecord(command, rest);
else {
  console.log(USAGE);
  if (command !== undefined && command !== "help" && command !== "--help") process.exitCode = 1;
}
