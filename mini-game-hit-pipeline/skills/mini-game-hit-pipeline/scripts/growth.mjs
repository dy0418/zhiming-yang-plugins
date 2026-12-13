// 日活推演：按买量预算、单用户成本、自然量和裂变、留存曲线，逐日推算日活、收入、花费和累计现金，
// 算出达到目标日活要多少天、多少钱，并估算守住目标需要的量级和服务端容量。所有参数都来自输入。
// 用法：node growth.mjs <growth.json> [--out 输出前缀] [--json]
import { bullets, fail, fixed, flags, int, loadJson, money as moneyText, pct, reader, table, today, wan, writeText } from "./lib/cli.mjs";
import { fitRetention, retentionSeries } from "./lib/retention.mjs";

const USAGE = "用法：node growth.mjs <growth.json> [--out 输出前缀] [--json]";
const TABLE_ROWS = 14;

const args = flags(process.argv.slice(2), { usage: USAGE, value: ["out"], bool: ["json"] });
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const [file] = args.positionals;
if (!file) fail(["缺少推演 JSON 文件。", USAGE]);
const input = loadJson(file);
const r = reader();
const currency = String(input.currency ?? "¥").trim() || "¥";
// 负数写成 -¥1,234，而不是 ¥-1,234
const cash = (v, digits = 0) => (Number.isFinite(v) ? `${v < 0 ? "-" : ""}${currency}${moneyText(Math.abs(v), digits)}` : "—");

// ---------- 基本参数 ----------
const target = r.get(input, "target_dau", { name: "目标日活", def: 10000000, min: 1 });
const horizon = Math.round(r.get(input, "horizon_days", { name: "推演天数", def: 365, min: 30, max: 1825 }));
const startDau = r.get(input, "start_dau", { name: "起始日活", def: 0, min: 0 });
const curve = fitRetention(input.retention, { warn: r.warn });
if (curve.error) fail([curve.error]);
const series = retentionSeries(curve, horizon);
const fullLt = series.reduce((sum, value) => sum + value, 0);

// 买量成本：按周上浮，到上限为止。放量越多，人群越接近饱和，成本通常越高。
const cpiBase = r.need(input, "cpi", { name: "单用户获取成本 CPI", min: 0.0001 });
const cpiDrift = r.get(input, "cpi_weekly_drift", { name: "CPI 每周涨幅", def: 0, min: 0, max: 1, rate: true });
const cpiMax = r.get(input, "cpi_max", { name: "CPI 上限", def: Infinity, min: cpiBase });
const cpiAt = (day) => (cpiDrift > 0 ? Math.min(cpiMax, cpiBase * Math.pow(1 + cpiDrift, Math.floor((day - 1) / 7))) : cpiBase);

// 预算：一个数表示每天固定；或者分段 [{ from_day, daily }]
const budgetAt = (day) => {
  const raw = input.budget;
  if (Array.isArray(raw)) {
    let value = 0;
    for (const step of raw) if (Number(step?.from_day) <= day) value = Number(step.daily);
    return value;
  }
  return Number(raw) || 0;
};
const budgetSteps = Array.isArray(input.budget) ? input.budget.map((step) => ({ from: Number(step?.from_day), daily: Number(step.daily) })) : [{ from: 1, daily: budgetAt(1) }];
if (!budgetSteps.length || budgetSteps.some((step) => !Number.isFinite(step.daily) || step.daily < 0 || !Number.isFinite(step.from))) {
  fail(["budget 要么是一个每日预算数字，要么是 [{ from_day, daily }] 的分段列表。"]);
}
const lastBudget = budgetSteps[budgetSteps.length - 1].daily;
if (lastBudget <= 0) r.warn("最后一段的每日预算为 0，停投之后日活只会往下走");

const organicBase = r.get(input, "organic_daily", { name: "每天的自然新增", def: 0, min: 0 });
const organicGrowth = r.get(input, "organic_weekly_growth", { name: "自然新增每周涨幅", def: 0, min: 0, max: 1, rate: true });
const viral = r.get(input, "viral_coef", { name: "裂变系数（每个新用户再带来几个新用户）", def: 0, min: 0, max: 0.9, rate: true });
if (viral > 0.3) r.warn(`裂变系数 ${fixed(viral, 2)} 偏高：分享带来的新增通常远小于直接传播的估算，建议用后台的真实分享回流数据校准`);

const arpdauAds = r.get(input, "arpdau_ads", { name: "广告 ARPDAU（到手）", def: 0, min: 0 });
const arpdauAdsDay0 = r.get(input, "arpdau_ads_day0", { name: "新增当天的广告 ARPDAU", def: arpdauAds, min: 0 });
const arpdauIap = r.get(input, "arpdau_iap", { name: "内购 ARPDAU（到手）", def: 0, min: 0 });
if (arpdauAds + arpdauIap === 0) r.warn("没有给 ARPDAU，推演里收入按 0 计算");
const creditRate = r.get(input.ad_credit, "rate", { name: "广告金比例", def: 0, min: 0, max: 1, rate: true });
const creditDays = Math.round(r.get(input.ad_credit, "days", { name: "广告金覆盖天数", def: 30, min: 0, max: horizon }));
const cap = input.capacity && typeof input.capacity === "object" ? input.capacity : {};
const peakRatio = r.get(cap, "peak_concurrency_ratio", { name: "高峰同时在线占日活的比例", def: 0.1, min: 0, max: 1, rate: true });
const requestsPerSession = r.get(cap, "requests_per_session", { name: "每次会话的请求数", def: 30, min: 0 });
const sessionMinutes = r.get(cap, "session_minutes", { name: "平均每次会话时长（分钟）", def: 5, min: 0.01 });
const sessionsPerDay = r.get(cap, "sessions_per_day", { name: "每个日活用户每天打开几次", def: 1.5, min: 0 });

// ---------- 逐日推演 ----------
// 每天的日活 = 起始用户的留存 + 之后每天的新增按天数衰减
const days = [];
const cohorts = []; // cohorts[i] = 第 i 天（从 1 起）的新增
for (let day = 1; day <= horizon; day += 1) {
  const cpi = cpiAt(day);
  const budget = budgetAt(day);
  const paid = budget / cpi;
  const organic = organicBase * Math.pow(1 + organicGrowth, (day - 1) / 7);
  const direct = paid + organic;
  // 裂变带来的新增会和直接新增一样继续裂变，所以总量是 direct ÷ (1 − k)
  const newUsers = direct / (1 - viral);
  const viralUsers = newUsers - direct;
  let dau = startDau > 0 ? startDau * series[Math.min(day, horizon)] : 0;
  let revenue = 0;
  let credit = 0;
  cohorts[day] = newUsers;
  for (let cohort = 1; cohort <= day; cohort += 1) {
    const age = day - cohort;
    const active = cohorts[cohort] * series[age];
    const ads = active * (age === 0 ? arpdauAdsDay0 : arpdauAds);
    dau += active;
    revenue += ads + active * arpdauIap;
    // 广告金只给买量带来的那部分用户
    if (creditRate > 0 && age < creditDays && paid > 0 && newUsers > 0) credit += (ads * creditRate * paid) / newUsers;
  }
  days.push({ day, paid, organic, viral: viralUsers, newUsers, dau, revenue, credit, spend: budget, net: revenue - budget, cpi });
}
let cumulative = 0;
let worst = { cash: 0, day: 0 };
for (const row of days) {
  cumulative += row.net;
  row.cumulative = cumulative;
  if (cumulative < worst.cash) worst = { cash: cumulative, day: row.day };
}

const reachDay = (level) => days.find((row) => row.dau >= level) ?? null;
let spent = 0;
for (const row of days) {
  spent += row.spend;
  row.cumulativeSpend = spent;
}
const milestones = [1000000, 5000000, target].filter((level, index, all) => all.indexOf(level) === index).map((level) => {
  const row = reachDay(level);
  return { level, day: row?.day ?? null, spend: row ? row.cumulativeSpend : null };
});
const peak = days.reduce((best, row) => (row.dau > best.dau ? row : best), days[0]);
const reached = milestones[milestones.length - 1];
const afterTarget = reached.day ? days.filter((row) => row.day > reached.day && row.dau < target) : [];
const maxWeeklyJump = (() => {
  let worstJump = 0;
  for (let i = 1; i < budgetSteps.length; i += 1) {
    const previous = budgetSteps[i - 1];
    const weeks = Math.max(1, (budgetSteps[i].from - previous.from) / 7);
    const jump = budgetSteps[i].daily / (previous.daily || 1) - 1;
    worstJump = Math.max(worstJump, jump / weeks);
  }
  return worstJump;
})();

// 守住目标日活需要什么
const keepInstalls = target / fullLt;
const keepCpi = cpiAt(horizon);
const keepBudget = (keepInstalls * (1 - viral) - organicBase * Math.pow(1 + organicGrowth, (horizon - 1) / 7)) * keepCpi;
const keepRevenue = target * (arpdauAds + arpdauIap);
const peakConcurrent = target * peakRatio;
const peakQps = (peakConcurrent * requestsPerSession) / (sessionMinutes * 60);
const dailyRequests = target * sessionsPerDay * requestsPerSession;

// ---------- 输出 ----------
const lines = [];
lines.push("# 日活推演（脚本生成）", "");
lines.push(`- 生成日期：${today()}；币种：${currency}；目标日活 ${int(target)}；推演 ${horizon} 天。`);
lines.push("- 这是在给定假设下的算术推演，不是预测。预算、CPI、留存、裂变任何一项变了，结论都会变；放量后要用真实数据替换假设重算。", "");

lines.push("## 一、结论", "");
if (reached.day) {
  lines.push(`按这套假设，第 ${reached.day} 天日活首次达到 ${wan(target)}，到那天累计买量花费 ${cash(reached.spend)}。`);
} else {
  lines.push(`按这套假设，${horizon} 天内达不到 ${wan(target)}：最高是第 ${peak.day} 天的 ${int(peak.dau)}，差 ${pct(1 - peak.dau / target, 1)}。`);
}
lines.push("");
lines.push(
  table(
    ["里程碑", "达到日期（第几天）", "累计买量花费", "当日日活"],
    milestones.map((mark) => [`日活 ${wan(mark.level)}`, mark.day ? `第 ${mark.day} 天` : `${horizon} 天内未达到`, mark.day ? cash(mark.spend) : "—", mark.day ? int(days[mark.day - 1].dau) : "—"]),
  ),
  "",
);
if (worst.cash < 0) lines.push(`现金最紧的是第 ${worst.day} 天：累计净额 ${cash(worst.cash)}。买量是先花钱后回本，这笔钱要提前备出来。`, "");
if (afterTarget.length) lines.push(`达到目标之后又有 ${afterTarget.length} 天跌回目标以下（最低 ${int(Math.min(...afterTarget.map((row) => row.dau)))}）：靠存量用户撑不住，要么持续买量，要么把留存做上去。`, "");
if (maxWeeklyJump > 0.5) lines.push(`预算爬坡偏猛：有的阶段一周内预算涨了 ${pct(maxWeeklyJump, 0)} 以上。买量模型需要时间学习，涨得太快容易把成本买高。`, "");

lines.push("## 二、守住目标日活每天需要什么", "");
lines.push(`稳态下每天的新增只要补上流失：日活 = 日新增 × 生命周期（本例 ${fixed(fullLt, 2)} 天）。`, "");
lines.push(
  table(
    ["项", "数值", "算法"],
    [
      ["每天需要的新增", `${int(keepInstalls)} 人`, `目标日活 ÷ ${fixed(fullLt, 2)} 天`],
      ["其中买量部分（扣除自然量和裂变）", `${int(Math.max(0, keepInstalls * (1 - viral) - organicBase * Math.pow(1 + organicGrowth, (horizon - 1) / 7)))} 人`, "新增 ×（1 − 裂变系数）− 自然新增"],
      ["按末期 CPI 的每日买量花费", cash(Math.max(0, keepBudget)), `买量新增 × ${cash(keepCpi, 2)}（末期 CPI）`],
      ["每日收入", cash(keepRevenue), `目标日活 × ARPDAU ${cash(arpdauAds + arpdauIap, 3)}`],
      ["每日净额", cash(keepRevenue - Math.max(0, keepBudget)), "收入 − 买量花费（不含人力和服务器）"],
      ["守住目标的每日买量花费是最后一段预算的几倍", lastBudget > 0 ? `${fixed(Math.max(0, keepBudget) / lastBudget, 2)} 倍` : "—", "守住目标的每日买量花费 ÷ 最后一段预算；小于 1 说明按这个预算稳态后会超过目标，大于 1 说明还补不够"],
    ],
  ),
  "",
);

lines.push("## 三、服务端容量量级", "");
lines.push("这是量级估算，用来提前和后端对齐扩容计划；真实峰值压测为准。", "");
lines.push(
  table(
    ["项", "数值", "算法"],
    [
      ["高峰同时在线", int(peakConcurrent), `目标日活 × ${pct(peakRatio, 0)}`],
      ["高峰每秒请求数", int(peakQps), `同时在线 × 每次会话 ${fixed(requestsPerSession, 0)} 个请求 ÷（${fixed(sessionMinutes, 0)} 分钟 × 60）`],
      ["每天请求总数", int(dailyRequests), `目标日活 × 每天 ${fixed(sessionsPerDay, 1)} 次 × 每次 ${fixed(requestsPerSession, 0)} 个请求`],
    ],
  ),
  "",
);

lines.push(`## 四、逐日推演（每隔若干天取一行，里程碑当天一定列出）`, "");
const marks = new Set(milestones.map((mark) => mark.day).filter(Boolean));
const step = Math.max(1, Math.floor(horizon / TABLE_ROWS));
const sampled = days.filter((row, index) => index % step === 0 || marks.has(row.day) || row.day === horizon || row.day === peak.day);
lines.push(
  table(
    ["天", "日新增", "其中买量 / 自然 / 裂变", "日活", "日收入", "日花费", "当日净额", "累计净额"],
    sampled.map((row) => [
      `${row.day}${marks.has(row.day) ? " ★" : ""}`,
      int(row.newUsers),
      `${int(row.paid)} / ${int(row.organic)} / ${int(row.viral)}`,
      int(row.dau),
      cash(row.revenue),
      cash(row.spend),
      cash(row.net),
      cash(row.cumulative),
    ]),
  ),
  "",
);
lines.push("★ 是达到里程碑的那一天。", "");
if (creditRate > 0) {
  const totalCredit = days.reduce((sum, row) => sum + row.credit, 0);
  lines.push(`买量用户贡献的广告金合计 ${cash(totalCredit)}，只能用于投放，没有计入上面的收入和净额。`, "");
}

if (r.assumptions.length || r.warnings.length) {
  lines.push("## 五、假设与提示", "");
  lines.push(...bullets([...r.assumptions.map((note) => `假设：${note}`), ...r.warnings.map((note) => `提示：${note}`)]), "");
}

const outPrefix = args.value.out || file.replace(/\.[^./\\:]+$/, "");
const written = [writeText(`${outPrefix}.md`, `${lines.join("\n")}\n`)];
if (args.bool.json) {
  written.push(
    writeText(
      `${outPrefix}.json`,
      `${JSON.stringify(
        {
          generated: today(),
          currency,
          target_dau: target,
          horizon_days: horizon,
          lifetime_days: fullLt,
          reached: Boolean(reached.day),
          reached_day: reached.day ?? null,
          spend_to_reach: reached.day ? reached.spend : null,
          peak_dau: peak.dau,
          peak_day: peak.day,
          worst_cash: worst,
          keep: { installs_per_day: keepInstalls, budget_per_day: Math.max(0, keepBudget), revenue_per_day: keepRevenue },
          capacity: { peak_concurrent: peakConcurrent, peak_qps: peakQps, daily_requests: dailyRequests },
          milestones,
          daily: days.map((row) => ({ day: row.day, new_users: row.newUsers, dau: row.dau, revenue: row.revenue, spend: row.spend, cumulative: row.cumulative })),
        },
        null,
        2,
      )}\n`,
    ),
  );
}
if (reached.day) console.log(`第 ${reached.day} 天达到目标日活，累计买量花费 ${cash(reached.spend)}`);
else console.log(`${horizon} 天内达不到目标：最高第 ${peak.day} 天 ${int(peak.dau)}`);
console.log(`守住目标：每天新增 ${int(keepInstalls)} 人，每日买量约 ${cash(Math.max(0, keepBudget))}，每日收入 ${cash(keepRevenue)}`);
for (const note of r.assumptions) console.log(`假设：${note}`);
for (const note of r.warnings) console.log(`提示：${note}`);
console.log(`已写入：${written.join("、")}`);
