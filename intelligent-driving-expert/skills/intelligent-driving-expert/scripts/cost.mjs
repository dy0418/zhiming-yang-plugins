#!/usr/bin/env node
// 成本与商业测算：单车 BOM、Robotaxi 回本、软件订阅收入。零依赖，Node.js ≥ 18。
// 所有输入都是用户给的价格假设，输出只做算术；价格未给时按 --fill 的假设价计算并全部标「假设」。
//
//   node cost.mjs bom <bom.csv> [--md <输出.md>]
//   node cost.mjs robotaxi --price <车价万> --daily-km <日均里程> --fare <每公里收入元>
//                          [--days <年运营天数=350>] [--ops <日运营成本元=400>] [--insurance <年保险元=15000>]
//                          [--conversion <改装成本万=10>] [--md <输出.md>]
//   node cost.mjs subscription --cars <年交付量> --attach <渗透率0-1> --monthly <月费元>
//                              [--months <年化月数=12>] [--md <输出.md>]
//   node cost.mjs template-bom
// 退出码：0 成功；1 用法错误。

import { parseArgs, fail, usage, saveMd, mdTable, todayStr } from "./lib/cli.mjs";
import { readCsv } from "./lib/csv.mjs";

const HELP = `成本与商业测算（cost.mjs）

用法：
  node cost.mjs bom <bom.csv> [--md <输出.md>]
  node cost.mjs robotaxi --price 20 --daily-km 300 --fare 2.0 [--days 350 --ops 400 --insurance 15000 --conversion 10 --md out.md]
  node cost.mjs subscription --cars 200000 --attach 0.3 --monthly 60 [--months 12 --md out.md]
  node cost.mjs template-bom

bom.csv 列：item,qty,unit_cost,note（unit_cost 单位：元）。`;

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

if (!cmd || flags.help) {
  usage(HELP);
  process.exit(0);
}

if (cmd === "template-bom") {
  console.log("item,qty,unit_cost,note");
  console.log("前视摄像头(8M),8,300,假设价");
  console.log("激光雷达(主),1,1800,假设价");
  console.log("角雷达,4,350,假设价");
  console.log("域控制器(算力xx TOPS),1,4000,假设价");
  console.log("组合导航,1,600,假设价");
  console.log("超声波雷达,12,40,假设价");
  process.exit(0);
}

if (cmd === "bom") {
  const file = pos[1];
  if (!file) fail("用法：cost.mjs bom <bom.csv>", 1);
  let rows;
  try {
    rows = readCsv(file);
  } catch (e) {
    fail("读不到 " + file + "：" + e.message, 2);
  }
  if (!rows.length) fail("bom.csv 没有数据行。列：item,qty,unit_cost,note", 1);
  const items = [];
  let total = 0;
  let assumed = 0;
  for (const r of rows) {
    const qty = Number(r.qty || 1);
    const cost = Number(r.unit_cost);
    if (!(qty > 0) || !(cost >= 0)) fail("行不合法（qty 要正数，unit_cost 要非负数）：" + JSON.stringify(r), 2);
    const line = qty * cost;
    total += line;
    const isAssumed = /假设|assumed/i.test(r.note || "");
    if (isAssumed) assumed += line;
    items.push({ ...r, line });
  }
  items.sort((a, b) => b.line - a.line);
  const table = mdTable(["item", "qty", "unit_cost(元)", "小计(元)", "note"], items.map((r) => [r.item, r.qty, r.unit_cost, r.line.toFixed(0), r.note || ""]));
  const top = items.slice(0, 3).map((r) => r.item + " " + ((r.line / total) * 100).toFixed(0) + "%").join("、");
  const body = [
    "## BOM 合计",
    "",
    "- 单车合计：**" + (total / 10000).toFixed(3) + " 万元**（" + total.toFixed(0) + " 元）。",
    "- 占比最高三项：" + top + "。降本先看它们：替换型号、减数量、改集成方案。",
    assumed > 0 ? "- 其中 " + (assumed / 10000).toFixed(3) + " 万元来自「假设价」行（note 含「假设」），量产询价前这些数只是占位。" : "",
    "",
    table,
  ].filter(Boolean).join("\n");
  if (flags.md) {
    saveMd(flags.md, "智驾 BOM 成本测算", body, { 输入: file });
    console.log("已写出 " + flags.md);
  }
  console.log(body);
  process.exit(0);
}

if (cmd === "robotaxi") {
  const price = Number(flags.price);
  const dailyKm = Number(flags["daily-km"]);
  const fare = Number(flags.fare);
  const days = Number(flags.days || 350);
  const ops = Number(flags.ops || 400);
  const insurance = Number(flags.insurance || 15000);
  const conversion = Number(flags.conversion || 10);
  if (!(price > 0) || !(dailyKm > 0) || !(fare >= 0)) {
    fail("用法：cost.mjs robotaxi --price <车价万> --daily-km <日均里程> --fare <每公里收入元> …", 1);
  }
  const revenueYear = dailyKm * fare * days;
  const opsYear = ops * days + insurance;
  const invest = (price + conversion) * 10000;
  const paybackYears = revenueYear > opsYear ? invest / (revenueYear - opsYear) : null;
  const fiveYear = revenueYear * 5 - opsYear * 5 - invest;
  const lines = [
    "## 输入（全部按你的假设，未给值用默认）",
    "",
    mdTable(["项", "值"], [
      ["整车价", price + " 万元"],
      ["改装/套件成本", conversion + " 万元"],
      ["日均运营里程", dailyKm + " km"],
      ["每公里收入", fare + " 元"],
      ["年运营天数", days + " 天"],
      ["日运营成本（安全员/电/清洁等）", ops + " 元/天"],
      ["年保险", insurance + " 元"],
    ]),
    "",
    "## 结果",
    "",
    "- 年收入：" + (revenueYear / 10000).toFixed(2) + " 万元；年运营成本：" + (opsYear / 10000).toFixed(2) + " 万元。",
    "- 初始投入（车+改装）：" + (invest / 10000).toFixed(2) + " 万元。",
    paybackYears === null
      ? "- 当前参数下**不回本**（收入低于运营成本）。要回本：提高收费里程占比/单价，或去掉安全员、压运营成本。"
      : "- 静态回本：**约 " + paybackYears.toFixed(1) + " 年**（不含车辆折旧残值、不含补贴）。",
    "- 5 年净现金流：" + (fiveYear / 10000).toFixed(2) + " 万元" + (fiveYear < 0 ? "（为负，模式不成立）" : "。"),
    "",
    "## 提醒",
    "",
    "- 安全员成本是 Robotaxi 经济性的最大变量：日运营成本里安全员占多少、多大车队规模才能 1:N 远程监管，要先论证再谈回本。",
    "- 收入不是跑出来的全部里程都付费：空驶率、错峰、维修停运都会压低收入，参数里没算，输出偏乐观。",
    "- 各地对无人化运营、收费经营的许可不同（如深圳、北京条例口径），商业化前提是先拿到资质。",
  ].join("\n");
  if (flags.md) {
    saveMd(flags.md, "Robotaxi 单车经济测算", lines, { 参数: "车价" + price + "万 日均" + dailyKm + "km 单价" + fare + "元" });
    console.log("已写出 " + flags.md);
  }
  console.log(lines);
  process.exit(0);
}

if (cmd === "subscription") {
  const cars = Number(flags.cars);
  const attach = Number(flags.attach);
  const monthly = Number(flags.monthly);
  const months = Number(flags.months || 12);
  if (!(cars > 0) || !(attach >= 0 && attach <= 1) || !(monthly >= 0)) {
    fail("用法：cost.mjs subscription --cars <年交付量> --attach <渗透率0-1> --monthly <月费元>", 1);
  }
  const buyers = cars * attach;
  const revenue = buyers * monthly * months;
  const lines = [
    "## 输入",
    "",
    "- 年交付 " + cars.toLocaleString() + " 台，功能订阅渗透率 " + (attach * 100).toFixed(0) + "%，月费 " + monthly + " 元，年化 " + months + " 个月。",
    "",
    "## 结果",
    "",
    "- 付费用户：" + Math.round(buyers).toLocaleString() + " 台。",
    "- 年订阅收入：**" + (revenue / 10000).toFixed(0) + " 万元**。",
    "- 渗透率每提高 5 个百分点，收入增加 " + ((revenue / attach) * 0.05 / 10000).toFixed(0) + " 万元（线性外推，渗透率低时更准，高时偏乐观）。",
    "",
    "## 提醒",
    "",
    "- 订阅渗透率对「买断 vs 订阅」的定价结构、功能价值感知和用车周期都很敏感；把 attach 当假设，别当事实。",
    "- 买断制把收入前置到卖车，订阅制平滑收入但需持续 OTA 价值交付（对应工信部 2025-45 号通知的 OTA 备案合规义务）。",
  ].join("\n");
  if (flags.md) {
    saveMd(flags.md, "智驾功能订阅收入测算", lines, { 参数: cars + "台 渗透" + attach + " 月费" + monthly });
    console.log("已写出 " + flags.md);
  }
  console.log(lines);
  process.exit(0);
}

usage(HELP);
process.exit(1);
