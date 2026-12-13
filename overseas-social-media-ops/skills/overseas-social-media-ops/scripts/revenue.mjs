// 收入与里程碑测算：按给定的口径算各项收入的高低两档、合计与占比，并按近期增速估算达到变现门槛的时间。
// 所有数字都来自输入，阈值和费率由使用者按核验过的平台规则填写；脚本只负责算术并把假设打印出来。
// 用法：node revenue.mjs <revenue.json> [--out 输出前缀]
import { fail, fixed, flags, int, loadJson, money as moneyText, pct, reader, table, today, writeText } from "./lib/cli.mjs";

const USAGE = "用法：node revenue.mjs <revenue.json> [--out 输出前缀]";

const STREAM_TYPES = {
  // 按播放量和每千次播放收益算
  views: "播放量 × RPM",
  sponsor: "合作条数 × 单条报价（按单条播放量 × CPM）",
  affiliate: "点击 × 转化率 × 客单价 × 佣金率",
  product: "销量 ×（单价 − 成本）− 渠道费",
  membership: "会员数 × 会费 ×（1 − 平台抽成）",
  fixed: "直接给金额",
};

const args = flags(process.argv.slice(2), { usage: USAGE, value: ["out"] });
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const [file] = args.positionals;
if (!file) fail(["缺少收入 JSON 文件。", USAGE]);
const input = loadJson(file);
const r = reader();
const currency = String(input.currency || "").trim();
const money = (v) => `${currency}${moneyText(v)}`;
const pair = (low, high) => (high === undefined || !Number.isFinite(high) ? [low, low] : [low, high]);
const range = (raw, { name, min = 0, max = Infinity, rate = false }) => {
  const list = Array.isArray(raw) ? raw : [raw, raw];
  const low = r.get({ v: list[0] }, "v", { name: `${name}（低档）`, min, max, rate });
  const high = Array.isArray(raw) ? r.get({ v: list[1] }, "v", { name: `${name}（高档）`, min, max, rate }) : low;
  return [low, high];
};
const scale = (list, factor) => (Number.isFinite(list[0]) ? [list[0] * factor, list[1] * factor] : [undefined, undefined]);
const addPair = (a, b) => [a[0] + (b[0] ?? 0), a[1] + (b[1] ?? 0)];
const fmt = ([low, high]) => (Number.isFinite(low) ? `${money(low)} – ${money(high)}` : "未计入");

// ---------- 收入来源 ----------
const streams = [];
for (const raw of Array.isArray(input.streams) ? input.streams : []) {
  const name = String(raw.name ?? raw.type ?? "未命名").trim();
  const type = String(raw.type ?? "").trim();
  if (!(type in STREAM_TYPES)) {
    r.warn(`收入来源「${name}」的类型「${type}」不认识，已跳过。可用：${Object.keys(STREAM_TYPES).join("、")}`);
    continue;
  }
  let amount = [undefined, undefined];
  let basis = "";
  const num = (key, label, options = {}) => r.get(raw, key, { name: `${name} · ${label}`, min: 0, ...options });
  if (type === "views") {
    const views = num("views", "每月播放量");
    const rpm = range(raw.rpm, { name: `${name} · RPM` });
    amount = scale(rpm, views / 1000);
    basis = `${int(views)} 次播放，RPM ${money(rpm[0])} – ${money(rpm[1])}`;
  } else if (type === "sponsor") {
    const deals = num("deals", "每月合作条数");
    const views = num("views_per_deal", "单条播放量");
    const cpm = range(raw.cpm, { name: `${name} · CPM` });
    const rate = scale(cpm, views / 1000);
    amount = scale(rate, deals);
    basis = `${money(rate[0])} – ${money(rate[1])} / 条 × ${deals} 条（${int(views)} 次播放，CPM ${money(cpm[0])} – ${money(cpm[1])}）`;
  } else if (type === "affiliate") {
    const clicks = num("clicks", "每月点击");
    const cvr = num("cvr", "转化率", { rate: true, max: 1 });
    const orderValue = num("order_value", "客单价");
    const commission = num("commission", "佣金率", { rate: true, max: 1 });
    const orders = clicks * cvr;
    amount = [orders * orderValue * commission, orders * orderValue * commission];
    basis = `${int(orders)} 单 × 客单价 ${money(orderValue)} × 佣金 ${pct(commission)}（${int(clicks)} 次点击，转化 ${pct(cvr, 2)}）`;
  } else if (type === "product") {
    const units = num("units", "每月销量");
    const price = num("price", "单价");
    const cost = num("cost", "单位成本");
    const fee = num("fee_rate", "渠道费率", { rate: true, max: 1 });
    const gross = units * price;
    amount = [gross - units * cost - gross * fee, gross - units * cost - gross * fee];
    basis = `${int(units)} 件 ×（${money(price)} − ${money(cost)}）− 渠道费 ${pct(fee, 1)}`;
  } else if (type === "membership") {
    const members = num("members", "会员数");
    const price = num("price", "每月会费");
    const fee = num("platform_fee", "平台抽成", { rate: true, max: 1 });
    const monthly = members * price * (1 - fee);
    amount = [monthly, monthly];
    basis = `${int(members)} 名会员 × ${money(price)} ×（1 − 抽成 ${pct(fee)}）`;
  } else if (type === "fixed") {
    amount = range(raw.amount, { name: `${name} · 金额` });
    basis = "直接给定的金额";
  }
  if (!Number.isFinite(amount[0])) {
    r.warn(`收入来源「${name}」缺少必要数字，未计入`);
    continue;
  }
  streams.push({ name, type, basis, low: amount[0], high: amount[1] });
}
if (!streams.length) fail(["streams 里没有一项能算出来。检查 type 和必填字段，写法见 scripts-guide.md"], "没有可算的收入来源：");

let total = [0, 0];
for (const stream of streams) total = addPair(total, [stream.low, stream.high]);
for (const stream of streams) stream.share = total[1] > 0 ? stream.high / total[1] : NaN;
const concentration = streams.length ? Math.max(...streams.map((s) => s.share)) : NaN;

// ---------- 里程碑 ----------
const now = input.now ?? {};
const paceInput = input.pace ?? {};
const paceMonths = r.get(paceInput, "months", { name: "增速的统计月数", def: 1, min: 0.01 });
const pace = {};
for (const [key, value] of Object.entries(paceInput)) {
  if (key === "months") continue;
  const amount = r.get(paceInput, key, { name: `近 ${fixed(paceMonths, 1)} 个月的${key}增量`, def: 0 });
  pace[key] = amount / paceMonths;
}
const milestones = [];
const DAY = 86400000;
const MONTH_MS = 30.4375 * DAY;
for (const raw of Array.isArray(input.milestones) ? input.milestones : []) {
  const name = String(raw.name ?? "未命名里程碑").trim();
  const options = (Array.isArray(raw.any) ? raw.any : [raw.all ?? raw]).map((cond) => Object.entries(cond ?? {}));
  if (!options.length || options.every((cond) => !cond.length)) {
    r.warn(`里程碑「${name}」没有写条件，已跳过`);
    continue;
  }
  const alternatives = options.map((cond) => {
    const parts = [];
    let months = 0;
    let reachable = true;
    for (const [key, target] of cond) {
      const targetValue = Number(target);
      const current = Number(now[key] ?? 0);
      if (now[key] === undefined) r.warn(`里程碑「${name}」的指标「${key}」在 now 里没有当前值，按 0 计算`);
      if (pace[key] === undefined) r.warn(`里程碑「${name}」的指标「${key}」在 pace 里没有增量，按月增 0 计算；指标名要和 now、milestones 里写的一致`);
      const remaining = Math.max(0, targetValue - current);
      const rate = pace[key] ?? 0;
      const need = remaining <= 0 ? 0 : rate > 0 ? remaining / rate : Infinity;
      if (!Number.isFinite(need)) reachable = false;
      months = Math.max(months, need);
      parts.push({ key, target: targetValue, current: Number.isFinite(current) ? current : 0, remaining, rate, need });
    }
    return { parts, months: reachable ? months : Infinity };
  });
  const best = alternatives.reduce((a, b) => (b.months < a.months ? b : a));
  const label = (alt) => alt.parts.map((p) => `${p.key} ≥ ${int(p.target)}`).join(" 且 ");
  milestones.push({
    name,
    basis: alternatives.map(label).join("，或 "),
    best,
    months: best.months,
    date: Number.isFinite(best.months) ? new Date(Date.now() + best.months * MONTH_MS).toISOString().slice(0, 10) : "",
    already: best.months === 0,
  });
}

// ---------- 输出 ----------
const lines = [];
lines.push("# 收入与里程碑测算（脚本生成）", "");
lines.push(`- 生成日期：${today()}；币种：${currency || "未注明"}`);
lines.push("- 所有收入都是每月口径；高低两档来自输入里给的范围，不是预测区间。");
lines.push("- 门槛、费率、RPM 都是输入值，会随平台规则和市场变化，使用前按 platform-facts.md 的核验日期确认。", "");
lines.push("## 一、每月收入", "");
lines.push(
  table(
    ["收入来源", "计算口径", "低档", "高档", "占比（按高档）"],
    streams.map((s) => [s.name, s.basis, money(s.low), money(s.high), pct(s.share)]),
  ),
  "",
);
lines.push(`**合计：${money(total[0])} – ${money(total[1])} / 月，年化 ${money(total[0] * 12)} – ${money(total[1] * 12)}。**`, "");
if (Number.isFinite(concentration) && concentration >= 0.6) {
  const top = streams.find((s) => s.share === concentration);
  lines.push(`单一来源「${top.name}」占到 ${pct(concentration)}：平台政策一变，收入就会大起大落，优先补第二、第三条收入线。`, "");
}
lines.push("## 二、变现门槛进度", "");
if (!milestones.length) lines.push("没有给出 milestones，这次没有估算达成时间。", "");
else {
  lines.push(
    table(
      ["里程碑", "条件", "当前进度", "预计达成"],
      milestones.map((m) => [
        m.name,
        m.basis,
        m.best.parts.map((p) => `${p.key}：${int(p.current)} / ${int(p.target)}${p.remaining > 0 ? `（月增 ${int(p.rate)}）` : ""}`).join("；"),
        m.already ? "已达到" : m.date ? `约 ${m.date}（${fixed(m.months, 1)} 个月）` : "按当前增速达不到",
      ]),
    ),
    "",
  );
  lines.push("估算是把近期增速线性外推，前提是内容节奏和表现不变。滚动窗口指标（如近 12 个月观看时长）在账号不满一个窗口时才适合这样外推。", "");
}
if (r.assumptions.length || r.warnings.length) {
  lines.push("## 三、假设与提示", "");
  for (const note of r.assumptions) lines.push(`- 假设：${note}`);
  for (const note of r.warnings) lines.push(`- 提示：${note}`);
  lines.push("");
}

const outPrefix = args.value.out || `${file.replace(/\.[^./\\:]+$/, "")}-revenue`;
const written = [writeText(`${outPrefix}.md`, `${lines.join("\n")}\n`)];
console.log(`每月收入：${money(total[0])} – ${money(total[1])}；${streams.length} 项来源`);
for (const m of milestones) console.log(`${m.name}：${m.already ? "已达到" : m.date ? `约 ${m.date}` : "按当前增速达不到"}`);
for (const note of r.assumptions) console.log(`假设：${note}`);
for (const note of r.warnings) console.log(`提示：${note}`);
console.log(`已写入：${written.join("、")}`);
