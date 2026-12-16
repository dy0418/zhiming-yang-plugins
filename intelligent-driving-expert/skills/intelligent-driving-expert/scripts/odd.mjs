#!/usr/bin/env node
// ODD（设计运行条件）描述与完备性检查。零依赖，Node.js ≥ 18。
//
//   node odd.mjs check <odd.json> [--md <输出.md>]     完备性检查 + 生成 ODD 声明
//   node odd.mjs template                              打印 odd.json 模板
//
// odd.json 字段（值为空或缺省视为缺项）：
//   level        目标 L 级（GB/T 40429 口径：1-5 或 L2/L3…）
//   road         道路类型数组（如 ["城市主干路","高架/快速路","高速公路"]）
//   area         地理范围（城市/园区/走廊；无图方案写覆盖策略）
//   speed        速度区间 [min_kmh, max_kmh]
//   weather      支持与不支持的天气（数组：rain_light、fog_heavy…）
//   lighting     光照条件（白天/夜间/隧道/逆光）
//   infrastructure 依赖的道路设施（清晰车道线、信号灯、高精地图版本…）
//   traffic      交通参与者和密度边界
//   takeover     接管/降级要求（TTC、接管时间、MRC）
//   exclusions   明确排除项（施工区、无信号灯路口、学校区域…）
// 退出码：0 完备；1 用法错误；3 有缺项（check 时），仍会写出报告。

import { parseArgs, fail, usage, saveMd, mdTable, readJson } from "./lib/cli.mjs";

const FIELDS = [
  { key: "level", name: "目标 L 级", why: "分级决定责任与验证口径（GB/T 40429-2021）" },
  { key: "road", name: "道路类型", why: "感知与规划能力按道路类别设计" },
  { key: "area", name: "地理范围/覆盖策略", why: "准入、保险、地图更新都按范围界定" },
  { key: "speed", name: "速度区间", why: "制动/感知距离随速度上界设计" },
  { key: "weather", name: "天气边界（支持与不支持）", why: "传感器物理极限在雨雾雪，必须写明不支持项" },
  { key: "lighting", name: "光照条件", why: "夜间与逆光直接影响摄像头链路" },
  { key: "infrastructure", name: "依赖的道路设施", why: "无图/有图、是否依赖信号灯识别" },
  { key: "traffic", name: "交通参与者与密度边界", why: "交互复杂度边界，决定预测能力要求" },
  { key: "takeover", name: "接管与降级要求", why: "L3 必须有可论证的接管时间与 MRC" },
  { key: "exclusions", name: "明确排除项", why: "排除项就是安全边界，须写进用户告知" },
];

function check(obj) {
  const missing = [];
  for (const f of FIELDS) {
    const v = obj[f.key];
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) missing.push(f);
  }
  const notes = [];
  const sp = obj.speed;
  if (sp !== undefined && !Array.isArray(sp)) notes.push("speed 建议写成 [min_kmh, max_kmh] 两位数组");
  if (Array.isArray(sp) && sp.length === 2) {
    const [lo, hi] = sp;
    if (!(Number(lo) >= 0 && Number(hi) > Number(lo))) notes.push("speed 区间不合法：应为 [min, max] 且 max > min ≥ 0");
  }
  const lv = String(obj.level || "");
  const m = /([1-5])/.exec(lv);
  if (m) {
    const n = Number(m[1]);
    if (n >= 3) {
      if (!obj.takeover || (typeof obj.takeover === "object" && !Array.isArray(obj.takeover) && Object.keys(obj.takeover).length === 0)) {
        notes.push("L3 及以上：takeover（接管时间与 MRC）必须给出可论证的数值");
      }
      if (String(obj.area || "").includes("全国")) {
        notes.push("L3 及以上声称全国范围：现行国内口径是试点限区域，需复核准入与地方条例");
      }
    }
    if (n === 2 && /自动(驾驶|泊车)/.test(JSON.stringify(obj))) {
      notes.push("L2 产品文案里出现了「自动驾驶」字样：违反 GB/T 40429 分级与工信部 2025-45 号通知的营销规范要求");
    }
  }
  return { missing, notes };
}

function toText(o) {
  const arr = (v) => Array.isArray(v) ? v.join("、") : typeof v === "object" && v !== null ? Object.entries(v).map(([k, x]) => k + "：" + (Array.isArray(x) ? x.join("、") : x)).join("；") : String(v ?? "");
  return arr(o);
}

const HELP = `ODD 描述与完备性检查（odd.mjs）

用法：
  node odd.mjs check <odd.json> [--md <输出.md>]
  node odd.mjs template

字段：${FIELDS.map((f) => f.key).join("、")}。`;

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

if (!cmd || flags.help) {
  usage(HELP);
  process.exit(0);
}

if (cmd === "template") {
  const tpl = {
    level: "L2（组合驾驶辅助，责任主体为驾驶人）",
    road: ["城市主干路", "高架/快速路"],
    area: "示例市行政区域内高快速路网；无图方案写「BEV 感知 + 导航地图匹配」的覆盖策略",
    speed: [0, 100],
    weather: { 支持: ["晴", "小到中雨", "小雾"], 不支持: ["暴雨", "大雪", "浓雾能见度<100m"] },
    lighting: ["白天", "夜间有路灯", "隧道"],
    infrastructure: ["清晰车道线（或 BEV 重建可用）", "导航地图版本 ≥ xxx"],
    traffic: "机动车与非机动车混行；不承诺安全通过大型手术式施工区",
    takeover: "L2：驾驶人全程监管，系统 1s 内发出脱手预警",
    exclusions: ["施工区", "无车道线窄路", "学校区域上下学时段"],
  };
  console.log(JSON.stringify(tpl, null, 2));
  process.exit(0);
}

if (cmd === "check") {
  const file = pos[1];
  if (!file) fail("用法：odd.mjs check <odd.json>", 1);
  const obj = readJson(file);
  const { missing, notes } = check(obj);
  const rows = FIELDS.map((f) => [f.key, f.name, missing.some((m) => m.key === f.key) ? "缺" : "有", toText(obj[f.key]) || ""]);
  const body = [
    "## ODD 字段检查",
    "",
    mdTable(["字段", "名称", "状态", "内容"], rows),
    "",
    "## 缺项与提示",
    "",
    missing.length
      ? missing.map((m) => "- **缺 " + m.key + "**（" + m.name + "）：" + m.why).join("\n")
      : "无缺项。",
    notes.length ? "\n补充提示：\n" + notes.map((n) => "- " + n).join("\n") : "",
    "",
    "## ODD 声明（草案，供文件引用）",
    "",
    "本系统设计运行条件为：目标等级 " + toText(obj.level) + "；道路 " + toText(obj.road) + "；范围 " + toText(obj.area) + "；速度 " + toText(obj.speed) + "；天气 " + toText(obj.weather) + "；光照 " + toText(obj.lighting) + "；依赖设施 " + toText(obj.infrastructure) + "；交通边界 " + toText(obj.traffic) + "；接管要求 " + toText(obj.takeover) + "。明确排除：" + toText(obj.exclusions) + "。",
    "",
    "注：ODD 是安全与准入的边界文件，任何字段变更都要走变更评估，并同步到 HARA、用户手册与营销材料。",
  ].join("\n");
  const meta = { 输入: file, 缺项数: String(missing.length) };
  if (flags.md) {
    saveMd(flags.md, "ODD 检查报告", body, meta);
    console.log("已写出 " + flags.md);
  }
  console.log(missing.length ? "有 " + missing.length + " 项缺失：" + missing.map((m) => m.key).join("、") : "ODD 字段完备。");
  for (const n of notes) console.log("提示：" + n);
  process.exit(missing.length ? 3 : 0);
}

usage(HELP);
process.exit(1);
