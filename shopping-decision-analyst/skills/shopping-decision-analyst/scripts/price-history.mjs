#!/usr/bin/env node
// 价格史判读：现在的价格处在什么位置，促销是不是真的便宜，等下一个大促大概能省多少。
// 用用户给的价格记录（历史价格工具、订单记录、自己记的价）算分位，没有记录时如实说数据不足。
// 零依赖，需要 Node.js 18 及以上。
//
//   node price-history.mjs <价格数据.json> [--json] [--out <结果.json>]
//
// 数据从文件读，路径写 - 时从标准输入读。--json 输出 JSON；--out 把结果另存一份。
// 不写 --out 时只打印，不写任何文件。字段说明见 references/scripts-guide.md。
// 「先涨后降」「划线价虚高」的判定线和《明码标价和禁止价格欺诈规定》第十六、十七条对齐：
// 被比较的价格不应高于此前七日内的最低成交价，折价前不应临时显著提价。
// 结尾会列出需要回头检查的事：数据太少、重复的日期、认不出的字段。

import {
  checkKeys,
  dayMs,
  fail,
  finish,
  isoDate,
  isObject,
  listOf,
  localToday,
  money,
  num,
  parseArgs,
  parseDate,
  parseJson,
  pct,
  rate,
  readInput,
  round,
  runMain,
  text,
  writeText,
} from "./lib/common.mjs";

const HELP = `价格史判读：当前价格的分位、和窗口内高低价的差距、促销是否真实、等一等能省多少。

用法：
  node price-history.mjs <价格数据.json> [--json] [--out <结果.json>]

数据从文件读，路径写 - 时从标准输入读。--json 输出 JSON；--out 把结果另存一份。
不写 --out 时只打印，不写任何文件。字段说明见 references/scripts-guide.md。
脚本不联网，不内置任何商品的价格；没有历史记录时只说数据不足，不做估算。`;

const TOP_KEYS = ["current", "history", "windowDays", "claimed", "promo", "prePromoDays", "baselineDays", "expectedDiscount"];
const HISTORY_KEYS = ["date", "price", "note"];
const CURRENT_KEYS = ["price", "date"];
const CLAIMED_KEYS = ["listPrice", "label"];
const PROMO_KEYS = ["start", "end", "name"];

const LOW_LINE = 0.25; // 不高于窗口内 25% 分位算低位
const HIGH_LINE = 0.75; // 不低于窗口内 75% 分位算高位
const MIN_POINTS = 5; // 少于这么多条记录不下结论
const REAL_DISCOUNT = 0.02; // 比促前基准低 2% 以上才算真便宜
const RAISE_LINE = 0.05; // 促前短时间内高出基准 5% 以上算先涨后降
const FAKE_LINE = 1.3; // 被比较的价格高出促前基准 30% 以上算虚高
const SEVEN_DAYS = 7; // 《明码标价和禁止价格欺诈规定》第十六条：被比较价格不高于此前七日内最低成交价

// 线性插值分位（和常见的 type 7 一致）。sorted 必须已升序。
function quantile(sorted, q) {
  const n = sorted.length;
  if (n === 0) return null;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo), 6);
}

function stats(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    median: quantile(sorted, 0.5),
    p10: quantile(sorted, 0.1),
    p25: quantile(sorted, LOW_LINE),
    p75: quantile(sorted, HIGH_LINE),
    p90: quantile(sorted, 0.9),
    mean: round(sorted.reduce((sum, v) => sum + v, 0) / sorted.length, 6),
  };
}

function analyze(input) {
  const notes = [];
  if (!isObject(input)) fail("价格数据需要是对象 { current, history, … }");
  checkKeys(input, TOP_KEYS, "价格数据", notes);

  if (!isObject(input.current)) fail("缺少 current：{ price, date }，当前价格和看到的日期");
  checkKeys(input.current, CURRENT_KEYS, "current", notes);
  const currentPrice = num(input.current.price, "current 的 price", { min: 0 });
  const currentDate = parseDate(input.current.date, "current 的 date", { optional: true }) ?? parseDate(localToday());
  if (input.current.date === undefined) notes.push("current 没写 date，按今天处理；报告里请写明价格是哪天看到的");

  const rawHistory = listOf(input.history, "history");
  const byDate = new Map();
  let duplicates = 0;
  let future = 0;
  const historyNotes = new Map();
  rawHistory.forEach((h, i) => {
    const w = `history 的第 ${i + 1} 条`;
    if (!isObject(h)) fail(`${w}需要是对象 { date, price }`);
    checkKeys(h, HISTORY_KEYS, w, notes);
    const ms = parseDate(h.date, `${w}的 date`);
    const price = num(h.price, `${w}的 price`, { min: 0 });
    if (h.note !== undefined) historyNotes.set(ms, text(h.note, `${w}的 note`));
    if (ms > currentDate) {
      future++;
      return;
    }
    if (byDate.has(ms)) duplicates++;
    byDate.set(ms, price);
  });
  if (duplicates > 0) notes.push(`history 里有 ${duplicates} 个日期出现多次，按同一天最后一条算`);
  if (future > 0) notes.push(`history 里有 ${future} 条记录晚于当前日期，已忽略`);
  const series = [...byDate.entries()].map(([ms, price]) => ({ date: isoDate(ms), ms, price })).sort((a, b) => a.ms - b.ms);
  if (series.length === 0) notes.push("没有可用的历史价格记录，判不了贵贱：请让用户提供历史价格，或查比价工具后把记录填进 history");

  const windowDays = num(input.windowDays, "windowDays", { min: 1, max: 3650, optional: true }) ?? 90;
  const windowStart = currentDate - windowDays * dayMs;
  const inWindow = series.filter((p) => p.ms >= windowStart);
  const current = { date: isoDate(currentDate), price: currentPrice };
  const windowValues = [...inWindow.map((p) => p.price), currentPrice];
  const window = stats(windowValues);
  const full = stats(series.map((p) => p.price));
  const cheaper = windowValues.filter((v) => v > currentPrice).length;
  const costlier = windowValues.filter((v) => v < currentPrice).length;
  const cheaperShare = windowValues.length > 0 ? round(cheaper / windowValues.length, 4) : null;
  const costlierShare = windowValues.length > 0 ? round(costlier / windowValues.length, 4) : null;
  let level = "数据不足";
  if (window && window.n >= MIN_POINTS) {
    level = currentPrice <= window.p25 ? "低位" : currentPrice >= window.p75 ? "高位" : "中位";
  } else if (window) {
    notes.push(`近 ${windowDays} 天只有 ${window.n} 个价格点（含当前），少于 ${MIN_POINTS} 个，不下「高低位」的结论`);
  }

  // 促销真实性：促前一段时间的基准价 vs 促前短时间的最高价 vs 当前价
  let promo = null;
  if (input.promo !== undefined && input.promo !== null) {
    if (!isObject(input.promo)) fail("promo 需要是对象 { start, end, name }");
    checkKeys(input.promo, PROMO_KEYS, "promo", notes);
    const start = parseDate(input.promo.start, "promo 的 start");
    const end = parseDate(input.promo.end, "promo 的 end", { optional: true });
    const name = text(input.promo.name, "promo 的 name", { optional: true }) || "促销";
    const preDays = num(input.prePromoDays, "prePromoDays", { min: 0, max: 180, optional: true }) ?? 30;
    const baseDays = num(input.baselineDays, "baselineDays", { min: preDays + 1, max: 3650, optional: true }) ?? Math.max(90, preDays + 1);
    const inRange = (from, to) => series.filter((p) => p.ms >= from && p.ms < to).map((p) => p.price);
    const baseline = stats(inRange(start - baseDays * dayMs, start - preDays * dayMs));
    const pre = stats(inRange(start - preDays * dayMs, start));
    promo = {
      name,
      start: isoDate(start),
      startMs: start,
      end: end === undefined ? null : isoDate(end),
      prePromoDays: preDays,
      baselineDays: baseDays,
      baseline,
      pre,
      raisedBeforePromo: null,
      currentVsBaseline: null,
      realDiscount: null,
    };
    if (!baseline || baseline.n < 3) {
      notes.push(`促销开始前 ${baseDays} 到 ${preDays} 天之前只有 ${baseline ? baseline.n : 0} 个价格点，建不出促前基准价，判断不了促销是否真实`);
    } else if (!pre || pre.n === 0) {
      notes.push(`促销开始前 ${preDays} 天内没有价格记录，看不出有没有先涨价`);
    } else {
      promo.raisedBeforePromo = pre.max > baseline.median * (1 + RAISE_LINE);
      promo.preMaxVsBaseline = round(pre.max / baseline.median - 1, 6);
    }
    if (baseline && baseline.n >= 3) {
      promo.currentVsBaseline = round(currentPrice / baseline.median - 1, 6);
      promo.realDiscount = promo.currentVsBaseline <= -REAL_DISCOUNT;
    }
    if (currentDate < start) notes.push("当前日期早于促销开始日期：current 是促销前的价格，促销是否真实要等促销价出来再判");
  }

  // 被比较的价格（划线价、原价）。有促销就对比促销开始前七天的最低成交价，没有就对比当前日期前七天。
  let claimed = null;
  if (input.claimed !== undefined && input.claimed !== null) {
    if (!isObject(input.claimed)) fail("claimed 需要是对象 { listPrice, label }");
    checkKeys(input.claimed, CLAIMED_KEYS, "claimed", notes);
    const listPrice = num(input.claimed.listPrice, "claimed 的 listPrice", { min: 0 });
    const compareDate = promo ? promo.startMs : currentDate;
    const before7 = series.filter((p) => p.ms >= compareDate - SEVEN_DAYS * dayMs && p.ms < compareDate).map((p) => p.price);
    const lowestBefore7 = before7.length > 0 ? Math.min(...before7) : null;
    claimed = {
      listPrice,
      label: text(input.claimed.label, "claimed 的 label", { optional: true }) || "被比较价",
      claimedDiscount: round(1 - currentPrice / listPrice, 6),
      realDiscount:
        promo && promo.currentVsBaseline !== null
          ? round(-promo.currentVsBaseline, 6)
          : window && window.n >= MIN_POINTS
            ? round(1 - currentPrice / window.median, 6)
            : null,
      aboveWindowMax: window ? listPrice > window.max : null,
      aboveBaseline30: promo && promo.baseline && promo.baseline.n >= 3 ? listPrice > promo.baseline.median * FAKE_LINE : null,
      compareDate: isoDate(compareDate),
      lowestBefore7Days: lowestBefore7,
      aboveLowest7Days: lowestBefore7 === null ? null : listPrice > lowestBefore7,
    };
    if (listPrice <= currentPrice) notes.push(`被比较价 ${money(listPrice)} 不高于当前价 ${money(currentPrice)}，确认是不是写反了`);
  }

  const expectedDiscount = rate(input.expectedDiscount, "expectedDiscount", { optional: true });
  const expected = expectedDiscount === undefined ? null : { discount: expectedDiscount, price: round(currentPrice * (1 - expectedDiscount), 6), saving: round(currentPrice * expectedDiscount, 6) };

  return {
    current,
    windowDays,
    window,
    full,
    cheaperShare,
    costlierShare,
    level,
    promo,
    claimed,
    expected,
    series,
    notes,
  };
}

function render(result) {
  const out = [];
  const { current, window: w, full, level } = result;
  out.push(`价格史判读：当前 ${money(current.price)} 元（${current.date}），历史记录 ${result.series.length} 条`);
  out.push("");
  if (w) {
    out.push(`近 ${result.windowDays} 天（含当前 ${w.n} 个价格点）`);
    out.push(`  最低 ${money(w.min)}，P25 ${money(w.p25)}，中位 ${money(w.median)}，P75 ${money(w.p75)}，最高 ${money(w.max)}`);
    out.push(`  当前价比窗口内 ${pct(result.cheaperShare)} 的记录便宜，比 ${pct(result.costlierShare)} 的记录贵`);
    out.push(`  比中位价${w.median - current.price >= 0 ? "低" : "高"} ${money(Math.abs(w.median - current.price))} 元（${pct(Math.abs(current.price / w.median - 1))}），比最低价高 ${money(current.price - w.min)} 元`);
    out.push(`  位置：${level}`);
  }
  if (full && full.n > 0 && w && w.n < full.n) {
    out.push(`全部历史（${full.n} 个价格点）：最低 ${money(full.min)}，中位 ${money(full.median)}，最高 ${money(full.max)}`);
  }
  out.push("");
  const p = result.promo;
  if (p) {
    out.push(`促销「${p.name}」（${p.start} 开始）`);
    if (p.baseline) out.push(`  促前基准价（开始前 ${p.baselineDays} 到 ${p.prePromoDays} 天之前的中位价）：${money(p.baseline.median)} 元，${p.baseline.n} 个价格点`);
    if (p.pre && p.pre.n > 0) out.push(`  促销前 ${p.prePromoDays} 天内最高 ${money(p.pre.max)} 元，中位 ${money(p.pre.median)} 元`);
    out.push(p.raisedBeforePromo === null ? "  先涨后降：数据不足，判断不了" : p.raisedBeforePromo ? `  先涨后降：促销前 ${p.prePromoDays} 天内价格高出促前基准 ${pct(p.preMaxVsBaseline)}，有先涨价的迹象` : "  先涨后降：没有迹象");
    if (p.currentVsBaseline !== null) {
      out.push(`  当前价比促前基准${p.currentVsBaseline <= 0 ? "低" : "高"} ${money(Math.abs(current.price - p.baseline.median))} 元（${pct(Math.abs(p.currentVsBaseline))}），${p.realDiscount ? "是真便宜" : "算不上比平时便宜"}`);
    }
    if (p.lowestBefore7Days !== undefined) out.push(`  促销开始前 ${SEVEN_DAYS} 天内的最低成交价：${money(p.lowestBefore7Days)} 元`);
  }
    out.push("");
    const c = result.claimed;
    if (c) {
      out.push(`被比较价（${c.label}）：${money(c.listPrice)} 元，页面上相当于便宜了 ${pct(c.claimedDiscount)}`);
      if (c.realDiscount === null) out.push("  没有足够的促前或窗口数据，算不出实际便宜了多少");
      else if (c.realDiscount >= 0) out.push(`  和促前基准（或窗口中位价）比，实际只便宜 ${pct(c.realDiscount)}，和页面标的差 ${pct(c.claimedDiscount - c.realDiscount)}`);
      else out.push(`  和促前基准（或窗口中位价）比，当前价还贵了 ${pct(-c.realDiscount)}，根本谈不上便宜`);
      if (c.aboveWindowMax) out.push(`  这个被比较价比窗口内实际出现过的最高价 ${money(w.max)} 元还高`);
      if (c.aboveBaseline30) out.push("  这个被比较价比促前基准价高出三成以上，多半是无从比较的虚高价");
      if (c.lowestBefore7Days !== null) out.push(`  ${c.compareDate} 之前 ${SEVEN_DAYS} 天内的最低成交价：${money(c.lowestBefore7Days)} 元`);
      if (c.aboveLowest7Days === true) out.push(`  这个被比较价高于 ${c.compareDate} 前 ${SEVEN_DAYS} 天内的最低成交价，按《明码标价和禁止价格欺诈规定》第十六条不合规`);
      if (c.aboveLowest7Days === null) out.push(`  ${c.compareDate} 前 ${SEVEN_DAYS} 天内没有价格记录，没法按第十六条核对被比较价`);
    }
  if (result.expected) {
    const e = result.expected;
    out.push("");
    out.push(`等一等（纯算术）：若下个大促能便宜 ${pct(e.discount)}，预计到手约 ${money(e.price)} 元，比现在少 ${money(e.saving)} 元。值不值得等，还要看急不急、会不会缺货、补贴会不会到期`);
  }
  out.push("");
  out.push("Markdown 表（可直接贴进报告）");
  out.push("");
  if (w) {
    const header = ["当前价", `${result.windowDays} 天最低`, "P25", "中位", "P75", "最高", "位置"];
    out.push("| " + header.join(" | ") + " |");
    out.push("|" + header.map(() => "---").join("|") + "|");
    out.push(`| ${[money(current.price), money(w.min), money(w.p25), money(w.median), money(w.p75), money(w.max), level].join(" | ")} |`);
  }
  return out.join("\n");
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help === true) {
    console.log(HELP);
    return;
  }
  if (pos.length !== 1 || typeof flags.out === "boolean") {
    console.error(HELP);
    process.exitCode = 1;
    return;
  }
  const input = parseJson(await readInput(pos[0]), "价格数据");
  const result = analyze(input);
  if (flags.json === true) {
    console.log(JSON.stringify(result, null, 2));
    finish(result.notes, (line) => console.error(line));
  } else {
    console.log(render(result));
    finish(result.notes);
  }
  if (typeof flags.out === "string") {
    await writeText(flags.out, JSON.stringify(result, null, 2) + "\n");
    console.error(`已写入 ${flags.out}`);
  }
}

runMain(main);
