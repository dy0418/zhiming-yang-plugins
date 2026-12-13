#!/usr/bin/env node
// 持有成本计算：买价只是第一笔钱。把能耗、耗材、保养、订阅和最后的残值算进去，
// 折成持有期内每年花多少、每用一次花多少，再算贵的那台靠省出来的运行费几年回本。
// 零依赖，需要 Node.js 18 及以上。
//
//   node own-cost.mjs <成本数据.json> [--json] [--out <结果.json>]
//
// 数据从文件读，路径写 - 时从标准输入读。--json 输出 JSON；--out 把结果另存一份。
// 不写 --out 时只打印，不写任何文件。字段说明见 references/scripts-guide.md。
// 结尾会列出需要回头检查的事：寿命短于持有期要再买一次、被全面压制的候选、认不出的字段。

import {
  checkKeys,
  fail,
  finish,
  isObject,
  listOf,
  money,
  num,
  parseArgs,
  parseJson,
  pct,
  rate,
  readInput,
  round,
  runMain,
  text,
  writeText,
} from "./lib/common.mjs";

const HELP = `持有成本计算：买价 + 能耗 + 耗材保养 + 订阅 - 残值，折成年均成本和单位成本。

用法：
  node own-cost.mjs <成本数据.json> [--json] [--out <结果.json>]

数据从文件读，路径写 - 时从标准输入读。--json 输出 JSON；--out 把结果另存一份。
不写 --out 时只打印，不写任何文件。字段说明见 references/scripts-guide.md。
电价、油价、能耗都按用户当地的实际数字填，不内置。`;

const TOP_KEYS = ["currency", "years", "discountRateAnnual", "usagePerYear", "usageUnit", "items"];
const ITEM_KEYS = [
  "id",
  "name",
  "purchase",
  "life",
  "energy",
  "recurring",
  "residual",
  "usagePerYear",
  "usageUnit",
  "note",
];
const ENERGY_KEYS = [
  "kwhPerYear",
  "watts",
  "hoursPerDay",
  "daysPerYear",
  "distancePerYear",
  "kwhPer100km",
  "litersPer100km",
  "pricePerKwh",
  "pricePerLiter",
];
const RECURRING_KEYS = ["name", "price", "everyYears", "lastYear", "skipFirst"];
const RESIDUAL_KEYS = ["value", "rate", "annualLossRate"];

const r6 = (value) => round(value, 6);

// 能耗：四种写法，按出现的字段判断是哪一种。返回每年的电量和钱数。
function yearlyEnergy(e, label, notes) {
  if (!isObject(e)) fail(`${label}的 energy 需要是对象`);
  checkKeys(e, ENERGY_KEYS, `${label}的 energy`, notes);
  const modes = [
    ["annual", e.kwhPerYear !== undefined],
    ["appliance", e.watts !== undefined],
    ["electric", e.kwhPer100km !== undefined],
    ["fuel", e.litersPer100km !== undefined],
  ].filter(([, on]) => on);
  if (modes.length !== 1) {
    fail(
      `${label}的 energy 要写且只写一种：kwhPerYear（每年多少度电）、watts（电器功率）、kwhPer100km（电车百公里电耗）或 litersPer100km（油车百公里油耗）`,
    );
  }
  const mode = modes[0][0];
  if (mode === "annual") {
    const kwh = num(e.kwhPerYear, `${label}的 kwhPerYear`, { min: 0 });
    const price = num(e.pricePerKwh, `${label}的 pricePerKwh`, { min: 0 });
    return { mode, label: "每年用电", perYear: r6(kwh), kwhPerYear: kwh, costPerYear: r6(kwh * price), unit: "度" };
  }
  if (mode === "appliance") {
    const watts = num(e.watts, `${label}的 watts`, { min: 0 });
    const hoursPerDay = num(e.hoursPerDay, `${label}的 hoursPerDay`, { min: 0 });
    const daysPerYear = num(e.daysPerYear, `${label}的 daysPerYear`, { min: 0, optional: true }) || 365;
    const price = num(e.pricePerKwh, `${label}的 pricePerKwh`, { min: 0 });
    const kwh = (watts * hoursPerDay * daysPerYear) / 1000;
    return {
      mode,
      label: "电器用电",
      perYear: r6(kwh),
      kwhPerYear: kwh,
      costPerYear: r6(kwh * price),
      unit: "度",
      hoursPerDay,
      daysPerYear,
    };
  }
  const distance = num(e.distancePerYear, `${label}的 distancePerYear`, { min: 0 });
  if (mode === "electric") {
    const per100 = num(e.kwhPer100km, `${label}的 kwhPer100km`, { min: 0 });
    const price = num(e.pricePerKwh, `${label}的 pricePerKwh`, { min: 0 });
    const kwh = (distance / 100) * per100;
    return {
      mode,
      label: "电车用电",
      perYear: r6(kwh),
      kwhPerYear: kwh,
      costPerYear: r6(kwh * price),
      unit: "度",
      per100,
      distancePerYear: distance,
    };
  }
  const per100 = num(e.litersPer100km, `${label}的 litersPer100km`, { min: 0 });
  const price = num(e.pricePerLiter, `${label}的 pricePerLiter`, { min: 0 });
  const liters = (distance / 100) * per100;
  return {
    mode,
    label: "燃油",
    perYear: r6(liters),
    kwhPerYear: null,
    costPerYear: r6(liters * price),
    unit: "升",
    per100,
    distancePerYear: distance,
  };
}

// 耗材、保养、订阅：每 everyYears 年发生一次，默认每年一次；lastYear 之后不再发生。
function readRecurring(raw, label, years, notes) {
  return listOf(raw, `${label}的 recurring`).map((r, i) => {
    const w = `${label}的第 ${i + 1} 项周期性支出`;
    if (!isObject(r)) fail(`${w}需要是对象`);
    checkKeys(r, RECURRING_KEYS, w, notes);
    const everyYears = num(r.everyYears, `${w}的 everyYears`, { min: 0.01, optional: true }) || 1;
    const lastYear = num(r.lastYear, `${w}的 lastYear`, { min: 0, optional: true });
    const within = lastYear === undefined ? years : Math.min(years, lastYear);
    let skipFirst = false;
    if (r.skipFirst !== undefined) {
      if (typeof r.skipFirst !== "boolean") fail(`${w}的 skipFirst 请写 true 或 false`);
      skipFirst = r.skipFirst;
    }
    const price = num(r.price, `${w}的 price`, { min: 0 });
    // 持有 8 年、每 2 年一次 = 第 2、4、6、8 年各一次，共 4 次。skipFirst 表示随机附送了第一次。
    let times = Math.floor(within / everyYears + 1e-9);
    if (skipFirst && times > 0) times -= 1;
    return {
      name: text(r.name, `${w}的 name`, { optional: true }) || `周期性支出 ${i + 1}`,
      price,
      everyYears,
      lastYear: lastYear ?? null,
      skipFirst,
      times,
      total: r6(price * times),
    };
  });
}

function readResidual(raw, label, notes) {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw)) fail(`${label}的 residual 需要是对象`);
  checkKeys(raw, RESIDUAL_KEYS, `${label}的 residual`, notes);
  const value = num(raw.value, `${label} residual 的 value`, { min: 0, optional: true });
  const r = rate(raw.rate, `${label} residual 的 rate`, { optional: true });
  const loss = rate(raw.annualLossRate, `${label} residual 的 annualLossRate`, { optional: true });
  const ways = [value, r, loss].filter((v) => v !== undefined).length;
  if (ways !== 1) fail(`${label}的残值要在 value（持有期末还值多少钱）、rate（买价的几成）、annualLossRate（每年贬值几成）里写一个，只写一个`);
  return { mode: value !== undefined ? "value" : r !== undefined ? "rate" : "annualLossRate", value: value ?? null, rate: r ?? null, annualLossRate: loss ?? null };
}

function computeItem(raw, index, ctx, notes) {
  const where = `第 ${index + 1} 个候选`;
  if (!isObject(raw)) fail(`${where}需要是对象`);
  checkKeys(raw, ITEM_KEYS, where, notes);
  const id = text(raw.id, `${where}的 id`);
  const label = `${where}（${id}）`;
  const name = text(raw.name, `${label}的 name`, { optional: true }) || id;
  const { years, currency } = ctx;
  const purchase = num(raw.purchase, `${label}的 purchase`, { min: 0 });
  const life = num(raw.life, `${label}的 life`, { min: 0.01, optional: true });
  const usagePerYear = num(raw.usagePerYear, `${label}的 usagePerYear`, { min: 0, optional: true }) ?? ctx.usagePerYear;
  const usageUnit = text(raw.usageUnit, `${label}的 usageUnit`, { optional: true }) ?? ctx.usageUnit;
  const note = text(raw.note, `${label}的 note`, { optional: true }) ?? null;

  // 寿命：短于持有期就要再买几次
  const units = life === undefined ? 1 : Math.ceil(years / life - 1e-9);
  const replacements = units - 1;
  const ageAtEnd = life === undefined ? years : r6(years - replacements * life);
  const lines = [{ name: replacements > 0 ? `买价（共 ${units} 台）` : "买价", amount: r6(purchase * units) }];

  const energy = raw.energy === undefined || raw.energy === null ? null : yearlyEnergy(raw.energy, label, notes);
  const energyTotal = energy ? r6(energy.costPerYear * years) : 0;
  if (energy) lines.push({ name: `${energy.label}（${money(energy.perYear)} ${energy.unit}/年 × ${years} 年）`, amount: energyTotal });

  const recurring = readRecurring(raw.recurring, label, years, notes);
  const recurringTotal = r6(recurring.reduce((sum, r) => sum + r.total, 0));
  for (const r of recurring) {
    lines.push({ name: `${r.name}（${money(r.price)} × ${r.times} 次）`, amount: r.total });
  }

  let residual = readResidual(raw.residual, label, notes);
  let residualValue = 0;
  if (residual) {
    // 期末那台还剩多少寿命：按「持有期末值多少」给的残值按剩余寿命比例折算；按「每年贬值几成」的直接算到期末那台的年纪
    const remaining = life === undefined ? 1 : Math.min(1, ageAtEnd / life);
    residualValue =
      residual.mode === "value"
        ? r6(residual.value * remaining)
        : residual.mode === "rate"
          ? r6(purchase * residual.rate * remaining)
          : r6(purchase * Math.pow(1 - residual.annualLossRate, ageAtEnd));
    residual = { ...residual, remainingLifeShare: remaining, value: residualValue };
    lines.push({ name: "减：期末残值", amount: -residualValue });
  }

  const total = r6(purchase * units + energyTotal + recurringTotal - residualValue);
  const annualized = r6(total / years);
  const usage = usagePerYear !== undefined ? { perYear: usagePerYear, unit: usageUnit ?? "次", total: r6(usagePerYear * years) } : null;
  const costPerUse = usage ? (usage.total > 0 ? r6(total / usage.total) : null) : null;

  // 折现：每年的支出按年机会成本折回今天，再摊成等额年金。持有期不是整年时，零头按比例算在期末。
  let pvTotal = null;
  let pvAnnualized = null;
  if (ctx.discountRateAnnual !== undefined) {
    const d = ctx.discountRateAnnual;
    const at = (k) => Math.pow(1 + d, k);
    const isMultiple = (k, step) => Math.abs(k / step - Math.round(k / step)) < 1e-9;
    const whole = Math.floor(years + 1e-9);
    const fraction = r6(years - whole);
    const yearly = energy ? energy.costPerYear : 0;
    let pv = purchase;
    for (let k = 1; k <= whole; k++) {
      pv += yearly / at(k);
      if (life !== undefined && k < whole + 1 && isMultiple(k, life) && k !== years) pv += purchase / at(k);
      for (const r of recurring) {
        if (k <= (r.lastYear ?? years) && isMultiple(k, r.everyYears) && !(r.skipFirst && Math.round(k / r.everyYears) === 1)) pv += r.price / at(k);
      }
    }
    if (fraction > 0) pv += (yearly * fraction) / at(years);
    pv -= residualValue / at(years);
    const annuity = (1 - Math.pow(1 + d, -years)) / d;
    pvTotal = r6(pv);
    pvAnnualized = r6(pv / annuity);
  }

  if (replacements > 0) {
    notes.push(
      `${label}「${name}」的寿命约 ${life} 年，短于 ${years} 年的持有期：按同样价格再买 ${replacements} 次，期末残值按剩余寿命折算`,
    );
  }
  if (!energy && recurring.length === 0) {
    notes.push(`${label}「${name}」只填了买价，没有能耗和周期性支出：要么确实没有，要么是没查到，报告里要说明`);
  }

  return {
    id,
    name,
    note,
    purchase,
    life: life ?? null,
    units,
    replacements,
    ageAtEnd,
    energy,
    energyTotal,
    recurring,
    recurringTotal,
    residual,
    residualValue,
    total,
    annualized,
    usage,
    costPerUse,
    pvTotal,
    pvAnnualized,
    runningPerYear: r6((energy ? energy.costPerYear : 0) + (recurringTotal / years)),
    lines,
    currency,
  };
}

function analyze(input) {
  const notes = [];
  if (!isObject(input)) fail("成本数据需要是对象 { currency, years, discountRateAnnual, usagePerYear, usageUnit, items }");
  checkKeys(input, TOP_KEYS, "成本数据", notes);
  const currency = text(input.currency, "currency", { optional: true }) || "元";
  const years = num(input.years, "years", { min: 0.25, max: 100 });
  const discountRateAnnual = rate(input.discountRateAnnual, "discountRateAnnual", { optional: true });
  const usagePerYear = num(input.usagePerYear, "usagePerYear", { min: 0, optional: true });
  const usageUnit = text(input.usageUnit, "usageUnit", { optional: true });
  const rawItems = listOf(input.items, "items", { optional: false });
  if (rawItems.length === 0) fail("items 里一个候选都没有");
  const ctx = { years, currency, discountRateAnnual, usagePerYear, usageUnit };
  const items = rawItems.map((raw, index) => computeItem(raw, index, ctx, notes));
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item.id)) fail(`候选 id「${item.id}」重复，每个候选的 id 要唯一`);
    seen.add(item.id);
  }
  const cheapest = [...items].sort((a, b) => a.annualized - b.annualized)[0];
  const cheapestPurchase = [...items].sort((a, b) => a.purchase - b.purchase)[0];
  for (const item of items) {
    item.extraPerYear = r6(item.annualized - cheapest.annualized);
    // 回本：买得贵、用得省的候选，靠每年省下的运行费多少年补回多花的买价
    item.payback = null;
    item.dominatedBy = [];
    if (items.length > 1 && item.replacements === 0 && cheapestPurchase.replacements === 0 && item !== cheapestPurchase) {
      const extraPurchase = r6(item.purchase - cheapestPurchase.purchase);
      const savedPerYear = r6(cheapestPurchase.runningPerYear - item.runningPerYear);
      if (extraPurchase > 0 && savedPerYear > 0) {
        const paybackYears = extraPurchase / savedPerYear;
        item.payback = {
          vs: cheapestPurchase.id,
          vsName: cheapestPurchase.name,
          extraPurchase,
          savedPerYear,
          years: round(paybackYears, 2),
          withinHorizon: paybackYears <= years,
          shortfall: paybackYears <= years ? 0 : r6(extraPurchase - savedPerYear * years),
        };
      }
    }
  }
  // 全面压制：另一个候选买价不更高、年均成本也更低
  for (const a of items) {
    for (const b of items) {
      if (a !== b && b.purchase <= a.purchase && b.annualized < a.annualized) a.dominatedBy.push(b.id);
    }
    if (a.dominatedBy.length > 0) {
      notes.push(`「${a.name}」在成本上被「${a.dominatedBy.map((x) => items.find((i) => i.id === x).name).join("」「")}」全面压制：买价不更贵，年均成本还更低。选它只能是因为成本以外的理由`);
    }
  }
  const ranked = [...items].sort((a, b) => a.annualized - b.annualized).map((i) => i.id);
  return { currency, years, discountRateAnnual: discountRateAnnual ?? null, usagePerYear: usagePerYear ?? null, usageUnit: usageUnit ?? null, items, ranked, cheapest: cheapest.id, cheapestPurchase: cheapestPurchase.id, notes };
}

function render(result) {
  const cur = result.currency;
  const out = [];
  out.push(`持有成本：${result.items.length} 个候选，持有 ${result.years} 年`);
  if (result.discountRateAnnual !== null) out.push(`折现按年机会成本 ${pct(result.discountRateAnnual)}，折现后摊成等额年金`);
  out.push("");
  for (const item of result.items) {
    out.push(`【${item.name}】${item.id}`);
    for (const line of item.lines) out.push(`    ${line.name}：${line.amount < 0 ? "-" + money(-line.amount) : "+" + money(line.amount)}`);
    out.push(`    ≈ 持有期总成本：${money(item.total)} ${cur}，年均 ${money(item.annualized)} ${cur}`);
    if (item.pvTotal !== null) out.push(`    折现后总成本 ${money(item.pvTotal)} ${cur}，折合每年 ${money(item.pvAnnualized)} ${cur}`);
    if (item.costPerUse !== null) out.push(`    每${item.usage.unit}成本：${money(item.costPerUse, 3)} ${cur}（每年 ${money(item.usage.perYear)} ${item.usage.unit}）`);
    if (item.extraPerYear > 0) out.push(`    比年均最低的候选每年多 ${money(item.extraPerYear)} ${cur}`);
    if (item.payback) {
      const p = item.payback;
      out.push(
        `    回本测算：比「${p.vsName}」买价贵 ${money(p.extraPurchase)}，每年省运行费 ${money(p.savedPerYear)}，${p.years} 年回本，${p.withinHorizon ? `在 ${result.years} 年持有期内` : `超出 ${result.years} 年的持有期，期内还差 ${money(p.shortfall)} ${cur} 回不了本`}`,
      );
    }
    if (item.dominatedBy.length > 0) out.push(`    成本上被压制于：${item.dominatedBy.join("、")}`);
    if (item.note) out.push(`    备注：${item.note}`);
    out.push("");
  }
  out.push("年均成本从低到高");
  result.ranked.forEach((id, i) => {
    const item = result.items.find((x) => x.id === id);
    out.push(`${i + 1}. ${item.name}：年均 ${money(item.annualized)} ${cur}，持有期共 ${money(item.total)} ${cur}`);
  });
  out.push("");
  out.push("Markdown 表（可直接贴进报告）");
  out.push("");
  const usageHead = result.usagePerYear !== null ? [`每${result.usageUnit ?? "次"}成本`] : [];
  const pvHead = result.discountRateAnnual !== null ? ["折现后年均"] : [];
  const header = ["候选", "买价", "能耗", "耗材保养", "残值", "持有期总成本", "年均", ...usageHead, ...pvHead, "比最低每年多"];
  out.push("| " + header.join(" | ") + " |");
  out.push("|" + header.map(() => "---").join("|") + "|");
  for (const item of result.items) {
    const row = [
      item.name,
      money(item.purchase * item.units),
      money(item.energyTotal),
      money(item.recurringTotal),
      money(item.residualValue),
      money(item.total),
      money(item.annualized),
      ...(item.costPerUse !== null ? [money(item.costPerUse, 3)] : []),
      ...(item.pvAnnualized !== null ? [money(item.pvAnnualized)] : []),
      money(item.extraPerYear),
    ];
    out.push("| " + row.join(" | ") + " |");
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
  const input = parseJson(await readInput(pos[0]), "成本数据");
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
