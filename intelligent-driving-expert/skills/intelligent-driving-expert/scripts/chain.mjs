#!/usr/bin/env node
// 智驾项目状态与环节门禁。零依赖，Node.js ≥ 18。
//
//   node chain.mjs init <项目目录> --name <中文名> --role <角色>   建项目
//   node chain.mjs status [项目目录]                              看进度（缺目录时列出全部项目）
//   node chain.mjs done <项目目录> <环节id> [--allow-missing --note <原因>]
//   node chain.mjs reopen <项目目录> <环节id>                     回退某环节（其后环节标需重做）
//   node chain.mjs role <项目目录> <角色>                          改角色
//   node chain.mjs stage <项目目录> <阶段>                         产品生命周期阶段
//   node chain.mjs decide <项目目录> <内容> --note <理由>          记录用户决策
//   node chain.mjs assume <项目目录> <内容> --note <理由>          记录假设
//
// 角色取值：pm / system / algorithm / test / safety / ops / investor / learner
// 阶段取值：concept / development / sop / in-service（概念、研发、量产、在运营）
// 退出码：0 成功；1 用法错误；2 状态冲突。

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { parseArgs, fail, usage, todayStr, mdTable } from "./lib/cli.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const STAGES_FILE = join(SCRIPT_DIR, "chain-stages.json");

const ROLES = ["pm", "system", "algorithm", "test", "safety", "ops", "investor", "learner"];
const PHASES = ["concept", "development", "sop", "in-service"];

const stages = JSON.parse(readFileSync(STAGES_FILE, "utf8")).stages;
const byId = Object.fromEntries(stages.map((s) => [s.id, s]));

function loadProject(dir) {
  const file = join(dir, "project.json");
  if (!existsSync(file)) fail("项目不存在：" + dir + "（先 init）", 2);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    fail("project.json 损坏：" + e.message, 2);
  }
}

function saveProject(dir, p) {
  p.updatedAt = todayStr();
  writeFileSync(join(dir, "project.json"), JSON.stringify(p, null, 2) + "\n", "utf8");
}

function listProjects(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, d.name, "project.json")))
    .map((d) => ({ dir: join(root, d.name), json: JSON.parse(readFileSync(join(root, d.name, "project.json"), "utf8")) }));
}

function statusOne(dir, p) {
  const lines = [];
  lines.push("项目：" + (p.name || dir) + "（" + dir + "）");
  lines.push("角色：" + (p.role || "未设置") + "　生命周期阶段：" + (p.phase || "未设置") + "　更新：" + p.updatedAt);
  if (p.decisions && p.decisions.length) lines.push("已拍板的决策：" + p.decisions.map((d) => d.text).join("；"));
  if (p.assumptions && p.assumptions.length) lines.push("未确认的假设：" + p.assumptions.map((d) => d.text).join("；"));
  lines.push("");
  const rows = stages.map((s) => {
    const st = p.stages[s.id] || { state: "todo" };
    const missing = (s.outputs || []).filter((o) => !existsSync(join(dir, o)));
    const mark = st.state === "done" ? "完成" : st.state === "redo" ? "需重做" : "待办";
    const note = st.state === "done" && st.allowMissing ? "（允许缺项：" + (st.note || "") + "）" : "";
    const miss = st.state === "done" ? "" : missing.length ? " 缺：" + missing.join("、") : "";
    return [s.id, s.name, mark + note + miss, s.next || ""];
  });
  lines.push(mdTable(["环节", "名称", "状态", "下一步"], rows));
  const cur = stages.find((s) => (p.stages[s.id] || {}).state !== "done");
  if (cur) lines.push("建议下一步：环节 " + cur.id + "（" + cur.name + "）——" + (cur.next || "读手册 references/" + (cur.manual || "")));
  else lines.push("全部环节已完成；改需求后用 reopen 重开。");
  return lines.join("\n");
}

const HELP = `智驾项目状态与环节门禁（chain.mjs）

用法：
  node chain.mjs init <项目目录> --name <中文名> --role pm
  node chain.mjs status [项目目录]
  node chain.mjs done <项目目录> <环节id> [--allow-missing --note <原因>]
  node chain.mjs reopen <项目目录> <环节id>
  node chain.mjs role <项目目录> <${ROLES.join("|")}>
  node chain.mjs stage <项目目录> <${PHASES.join("|")}>
  node chain.mjs decide <项目目录> <内容> --note <理由>
  node chain.mjs assume <项目目录> <内容> --note <理由>

环节 id：${stages.map((s) => s.id).join("、")}。`;

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

if (!cmd || flags.help) {
  usage(HELP);
  process.exit(0);
}

if (cmd === "init") {
  const dir = pos[1];
  if (!dir) fail("用法：chain.mjs init <项目目录> --name <中文名> --role pm");
  if (existsSync(join(dir, "project.json"))) fail("项目已存在：" + dir, 2);
  const role = flags.role && ROLES.includes(flags.role) ? flags.role : "pm";
  if (flags.role && !ROLES.includes(flags.role)) console.error("提示：未知角色 " + flags.role + "，按 pm 处理。可选：" + ROLES.join("|"));
  const p = {
    name: flags.name || dir,
    role,
    phase: "concept",
    createdAt: todayStr(),
    updatedAt: todayStr(),
    stages: Object.fromEntries(stages.map((s) => [s.id, { state: "todo" }])),
    decisions: [],
    assumptions: [],
  };
  mkdirSync(dir, { recursive: true });
  saveProject(dir, p);
  console.log("已创建项目 " + dir + "（" + p.name + "，角色 " + role + "）。用 status 查看环节。");
  process.exit(0);
}

if (cmd === "status") {
  const dir = pos[1];
  if (!dir) {
    const root = process.env.ZHIDRIVE_HOME || "smart-driving";
    const list = listProjects(root);
    if (!list.length) {
      console.log("没有找到项目（默认根目录 " + root + "）。用 init 创建，或把项目目录直接传给 status。");
    } else {
      for (const { dir: d, json } of list) {
        const doneCount = stages.filter((s) => (json.stages[s.id] || {}).state === "done").length;
        console.log(d + "　" + (json.name || "") + "　" + doneCount + "/" + stages.length + "　" + (json.phase || ""));
      }
    }
    process.exit(0);
  }
  const p = loadProject(dir);
  console.log(statusOne(dir, p));
  process.exit(0);
}

if (cmd === "done") {
  const [, dir, id] = pos;
  if (!dir || !id || !byId[id]) fail("用法：chain.mjs done <项目目录> <环节id>；环节 id 见 status", 1);
  const p = loadProject(dir);
  const missing = (byId[id].outputs || []).filter((o) => !existsSync(join(dir, o)));
  if (missing.length && !flags["allow-missing"]) {
    fail("环节 " + id + " 缺少必需产物：" + missing.join("、") + "。补齐后再 done；确实做不出来时加 --allow-missing --note <原因>。", 2);
  }
  p.stages[id] = { state: "done", at: todayStr() };
  if (missing.length) {
    p.stages[id].allowMissing = true;
    p.stages[id].note = flags.note || "未说明原因";
  }
  // 依赖它的后续环节标需重做
  for (const s of stages) {
    if (s.depends && s.depends.includes(id) && p.stages[s.id] && p.stages[s.id].state === "done") {
      p.stages[s.id].state = "redo";
    }
  }
  saveProject(dir, p);
  console.log("环节 " + id + "（" + byId[id].name + "）已标记完成。" + (missing.length ? "注意：有 " + missing.length + " 项产物缺失，状态已留记录。" : ""));
  process.exit(0);
}

if (cmd === "reopen") {
  const [, dir, id] = pos;
  if (!dir || !id || !byId[id]) fail("用法：chain.mjs reopen <项目目录> <环节id>", 1);
  const p = loadProject(dir);
  p.stages[id] = { state: "todo" };
  for (const s of stages) {
    if (s.depends && s.depends.includes(id) && p.stages[s.id] && p.stages[s.id].state === "done") {
      p.stages[s.id].state = "redo";
    }
  }
  saveProject(dir, p);
  console.log("环节 " + id + " 已重开；依赖它的已完成环节已标记为需重做。");
  process.exit(0);
}

if (cmd === "role" || cmd === "stage") {
  const [, dir, value] = pos;
  if (!dir || !value) fail("用法：chain.mjs " + cmd + " <项目目录> <值>", 1);
  if (cmd === "role" && !ROLES.includes(value)) fail("角色取值：" + ROLES.join("|"), 1);
  if (cmd === "stage" && !PHASES.includes(value)) fail("阶段取值：" + PHASES.join("|"), 1);
  const p = loadProject(dir);
  p[cmd === "role" ? "role" : "phase"] = value;
  saveProject(dir, p);
  console.log("已更新 " + (cmd === "role" ? "角色" : "生命周期阶段") + "为 " + value + "。");
  process.exit(0);
}

if (cmd === "decide" || cmd === "assume") {
  const [, dir, ...rest] = pos;
  const text = rest.join(" ").trim();
  if (!dir || !text) fail("用法：chain.mjs " + cmd + " <项目目录> <内容> --note <理由>", 1);
  const p = loadProject(dir);
  const key = cmd === "decide" ? "decisions" : "assumptions";
  if (!p[key]) p[key] = [];
  p[key].push({ text, note: flags.note || "", at: todayStr() });
  saveProject(dir, p);
  console.log("已记录" + (cmd === "decide" ? "决策" : "假设") + "：" + text);
  process.exit(0);
}

fail("未知命令 " + cmd + "。\n" + HELP, 1);
