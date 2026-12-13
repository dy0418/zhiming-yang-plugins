// 项目进度：一个游戏一个项目目录，记录八个环节的进度、所处的周期阶段、用户拍板的决策和你的假设。
// 新任务接手时先跑 status，它会说清楚做到了哪一步、缺哪些文件、下一步是什么。
// 用法见 references/scripts-guide.md。
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SLUG_PATTERN, fail, flags, today } from "./lib/cli.mjs";

const USAGE = "用法：node ops.mjs <命令> [参数]；命令：init / status / done / reopen / lifecycle / decide / assume / code / gate";
export const ROOT_NAME = "mini-game-ops";

export const STAGES = [
  { id: "concept", name: "立项选品", dir: "01-concept", artifacts: ["concept.md"], gate: "一句话玩法、变现假设、成本上限和止损线都写清了" },
  { id: "prototype", name: "原型验证", dir: "02-prototype", artifacts: ["prototype.md", "test-result.md"], gate: "可玩的原型在手，小规模测试的留存和成本过了自己定的线" },
  { id: "build", name: "多端开发", dir: "03-build", artifacts: ["tech-plan.md"], gate: "要上的每一端真机跑通主流程，包体和启动时间达标" },
  { id: "integrate", name: "能力接入", dir: "04-integrate", artifacts: ["capabilities.md"], gate: "登录、广告、分享、支付、埋点逐项在真机验收过" },
  { id: "launch", name: "提审上架", dir: "05-launch", artifacts: ["launch-checklist.md"], gate: "资质和备案齐了，自检没有阻断项，三端过审发布" },
  { id: "test", name: "冷启动测试", dir: "06-test", artifacts: ["test-plan.md", "econ.md"], gate: "小预算测试的 CPI、留存、首周 ROI 过线，结论是放量" },
  { id: "scale", name: "规模放量", dir: "07-scale", artifacts: ["scale-plan.md", "growth.md"], gate: "预算按计划爬坡，ROI 守在线内，容量跟得上" },
  { id: "operate", name: "长线运营", dir: "08-operate", artifacts: [], gate: "每周有复盘，留存、收入、成本没有同时恶化", optional: true },
];
export const LIFECYCLES = {
  idea: "想法期：还没有可玩的东西",
  prototype: "原型期：在做原型，或在小规模测留存和成本",
  "pre-launch": "上线准备期：在开发、接入能力和走提审",
  testing: "测试期：已上线，小预算买量测试中",
  scaling: "放量期：测试过线，正在加预算冲规模",
  stable: "稳定期：日活和收入稳定，做留存和长线运营",
  decline: "衰退期：日活或收入连续下滑",
};

const now = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const spec = { usage: USAGE, value: ["name", "lifecycle", "note", "root", "platforms", "code"], bool: ["allow-missing"] };
const args = flags(process.argv.slice(2), spec);
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const [command, target, extra] = args.positionals;
const base = args.value.root ? resolve(args.value.root) : resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd(), ROOT_NAME);
const stageOf = (id) => STAGES.find((stage) => stage.id === id);
const required = STAGES.filter((stage) => !stage.optional);

function save(project, data) {
  const file = join(project, "project.json");
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(temp, file);
}
function load(project) {
  const file = join(project, "project.json");
  if (!existsSync(file)) fail([`${project} 里没有 project.json，先运行 init。`]);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail([`${file} 不是合法的 JSON：${error.message}`]);
  }
  return null;
}
const missingOf = (project, stage) => stage.artifacts.filter((name) => !existsSync(join(project, stage.dir, name)));
const stateText = { todo: "待办", done: "已完成", stale: "需重做", skipped: "已跳过" };

// ---------- init ----------
if (command === "init") {
  if (!target) fail(["init 后面要跟项目目录。", USAGE]);
  const project = resolve(target);
  const slug = project.split(/[\\/]/).filter(Boolean).pop();
  if (!SLUG_PATTERN.test(slug)) fail(["项目目录名只用小写字母、数字和连字符（如 dodge-star），中文名用 --name 写进档案。"]);
  if (existsSync(join(project, "project.json"))) fail([`${project} 已经是一个项目，换一个目录名。`]);
  const lifecycle = args.value.lifecycle || "idea";
  if (!(lifecycle in LIFECYCLES)) fail([`周期阶段不认识：${lifecycle}。可用：${Object.keys(LIFECYCLES).join("、")}`]);
  for (const stage of STAGES) mkdirSync(join(project, stage.dir), { recursive: true });
  const data = {
    name: args.value.name || slug,
    lifecycle,
    platforms: (args.value.platforms || "wechat,douyin,alipay").split(",").map((item) => item.trim()).filter(Boolean),
    code_dir: args.value.code || "",
    created: now(),
    stages: Object.fromEntries(STAGES.map((stage) => [stage.id, { state: "todo", at: "", note: "" }])),
    decisions: [],
    assumptions: [],
  };
  save(project, data);
  console.log(`已新建项目 ${data.name}：${project}`);
  console.log(`周期阶段：${LIFECYCLES[lifecycle]}`);
  console.log("下一步：立项选品（concept）");
  process.exit(0);
}

// ---------- 没给目录时列出所有项目 ----------
if (!target && (command === "status" || !command)) {
  if (!existsSync(base)) {
    console.log(`还没有项目。在 ${base} 下新建：init ${ROOT_NAME}/<项目目录> --name "<游戏名>"`);
    process.exit(0);
  }
  const projects = readdirSync(base).filter((name) => existsSync(join(base, name, "project.json")));
  if (!projects.length) {
    console.log(`还没有项目。在 ${base} 下新建：init ${ROOT_NAME}/<项目目录> --name "<游戏名>"`);
    process.exit(0);
  }
  for (const name of projects) {
    const data = load(join(base, name));
    const doneCount = required.filter((stage) => data.stages[stage.id]?.state === "done").length;
    console.log(`${data.name}  ${name}  ${data.lifecycle}  已完成 ${doneCount}/${required.length}  ${data.code_dir ? `代码：${data.code_dir}` : "还没有生成代码"}`);
  }
  process.exit(0);
}

if (!command || !target) fail([USAGE]);
const project = resolve(target);
const data = load(project);
data.stages ??= {};
data.decisions ??= [];
data.assumptions ??= [];

// ---------- status ----------
if (command === "status") {
  const next = required.find((stage) => data.stages[stage.id]?.state !== "done");
  console.log(`${data.name}  ${project}`);
  console.log(`周期阶段：${data.lifecycle}（${LIFECYCLES[data.lifecycle] ?? "未知阶段"}）`);
  console.log(`目标平台：${(data.platforms ?? []).join("、") || "未定"}    代码目录：${data.code_dir || "未生成"}`);
  console.log("");
  for (const stage of STAGES) {
    const state = data.stages[stage.id]?.state ?? "todo";
    const missing = missingOf(project, stage);
    const note = data.stages[stage.id]?.note ? `  备注：${data.stages[stage.id].note}` : "";
    console.log(`[${state === "done" ? "x" : " "}] ${stage.id.padEnd(10)} ${stage.name}${stage.optional ? "（可选）" : ""}  ${stateText[state] ?? state}${missing.length && state !== "skipped" ? `  缺：${missing.join("、")}` : ""}${note}`);
  }
  console.log("");
  if (next) {
    console.log(`下一步：${next.name}（${next.id}）`);
    console.log(`过线条件：${next.gate}`);
  } else console.log("必做的七个环节都完成了。接下来是长线运营（operate）和每周复盘。");
  if (data.decisions.length) {
    console.log("");
    console.log("已拍板的决策：");
    for (const item of data.decisions) console.log(`- ${item.at}  ${item.note}`);
  }
  if (data.assumptions.length) {
    console.log("");
    console.log("待用户确认的假设：");
    for (const item of data.assumptions) console.log(`- ${item.at}  ${item.note}`);
  }
  process.exit(0);
}

// ---------- done / reopen ----------
if (command === "done" || command === "reopen") {
  const stage = stageOf(extra);
  if (!stage) fail([`不认识的环节：${extra}。可用：${STAGES.map((item) => item.id).join("、")}`]);
  if (command === "done") {
    const missing = missingOf(project, stage);
    if (missing.length && !args.bool["allow-missing"]) {
      fail([`${stage.name} 还缺这些文件：${missing.join("、")}。`, '确实做不出来时用 done <项目> <环节> --allow-missing --note "<原因>"'], "不能标记完成：");
    }
    data.stages[stage.id] = { state: "done", at: now(), note: args.value.note || (missing.length ? `缺 ${missing.join("、")}，按「产物待补」标记完成` : "") };
    save(project, data);
    const next = required.find((item) => data.stages[item.id]?.state !== "done");
    console.log(`${stage.name} 已标记完成。${next ? `下一步：${next.name}（${next.id}）` : "必做的七个环节都完成了。"}`);
  } else {
    data.stages[stage.id] = { state: "todo", at: now(), note: "重新打开" };
    const affected = STAGES.filter((item) => STAGES.indexOf(item) > STAGES.indexOf(stage) && data.stages[item.id]?.state === "done");
    for (const item of affected) {
      data.stages[item.id] = { ...data.stages[item.id], state: "stale", at: now() };
    }
    save(project, data);
    console.log(`${stage.name} 已改回待办。${affected.length ? `受影响、需要重做：${affected.map((item) => item.name).join("、")}` : "后面的环节都还没完成，不受影响。"}`);
  }
  process.exit(0);
}

// ---------- lifecycle ----------
if (command === "lifecycle" || command === "phase") {
  if (!(extra in LIFECYCLES)) fail([`周期阶段不认识：${extra}。可用：${Object.keys(LIFECYCLES).join("、")}`]);
  data.lifecycle = extra;
  save(project, data);
  console.log(`周期阶段改为：${LIFECYCLES[extra]}`);
  process.exit(0);
}

// ---------- decide / assume ----------
if (command === "decide" || command === "assume") {
  if (!args.value.note) fail(['用 --note "<内容>" 写下要记录的话。']);
  const list = command === "decide" ? data.decisions : data.assumptions;
  list.push({ at: now(), note: args.value.note });
  save(project, data);
  console.log(`已记录${command === "decide" ? "决策" : "假设"}：${args.value.note}`);
  process.exit(0);
}

// ---------- code ----------
if (command === "code") {
  data.code_dir = extra || args.value.code;
  save(project, data);
  console.log(`代码目录记为：${data.code_dir}`);
  process.exit(0);
}

// ---------- gate ----------
if (command === "gate") {
  const stage = stageOf(extra);
  if (!stage) fail([`不认识的环节：${extra}。可用：${STAGES.map((item) => item.id).join("、")}`]);
  console.log(`${stage.name}（${stage.id}）`);
  console.log(`过线条件：${stage.gate}`);
  console.log(`产物：${stage.artifacts.length ? stage.artifacts.map((name) => `${stage.dir}/${name}`).join("、") : "每次复盘写一篇 08-operate/<日期>-review.md"}`);
  process.exit(0);
}

fail([`不认识的命令：${command}。`, USAGE]);
