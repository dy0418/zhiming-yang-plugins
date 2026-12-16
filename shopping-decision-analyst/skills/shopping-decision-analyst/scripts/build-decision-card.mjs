#!/usr/bin/env node
// 决策卡片：把一份决策数据（JSON）排成一张能在手机和电脑上打开的网页。
// 结论卡、3 条下单链接、平台覆盖、候选打分、到手价对比、持有成本、时机与风险、可勾选的下单前清单、来源，都在一页里。
// 输出是单个 HTML 文件：样式和脚本都写在里面，离线可用，可以直接打印或另存为 PDF。
// 零依赖，需要 Node.js 18 及以上。
//
//   node build-decision-card.mjs <决策数据.json> [--out <输出.html>]
//
// 不写 --out 时输出到决策数据旁边：<名字>-decision.json → <名字>-decision.html（和报告、数据同名）；
// 别的名字 → <名字>-card.html。
// 所有文字都会转义，不会把数据里的内容当成网页代码执行；链接只放 http 和 https。
// 结尾会列出需要回头检查的事：缺候选价格、认不出的字段、缺来源。

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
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
} from "./lib/common.mjs";

const HELP = `决策卡片：把决策数据排成一张网页。

用法：
  node build-decision-card.mjs <决策数据.json> [--out <输出.html>]

不写 --out 时输出到决策数据旁边：<名字>-decision.json → <名字>-decision.html（和报告、数据同名）；
别的名字 → <名字>-card.html。
字段说明见 references/scripts-guide.md。`;

const TOP_KEYS = ["title", "subtitle", "date", "asOf", "budget", "currency", "scaleMax", "verdict", "weights", "names", "candidates", "priceTable", "ownCost", "timing", "risks", "checklist", "sources", "buyLinks", "platformCoverage"];
const VERDICT_KEYS = ["pick", "amount", "channel", "when", "confidence", "oneLine", "why", "switchIf", "runnerUp"];
const CANDIDATE_KEYS = ["id", "name", "status", "price", "listPrice", "total", "winRate", "scores", "pros", "cons", "constraints", "note"];
const CONSTRAINT_KEYS = ["name", "status", "note"];
const PRICE_KEYS = ["candidate", "channel", "price", "discounts", "subsidy", "tradeIn", "fees", "paid", "net", "installment", "source", "checkedAt", "grade"];
const OWN_KEYS = ["years", "usageUnit", "rows"];
const OWN_ROW_KEYS = ["name", "purchase", "energyTotal", "recurringTotal", "residualValue", "total", "annualized", "costPerUse"];
const SOURCE_KEYS = ["label", "url", "at", "grade"];
const BUY_LINK_KEYS = ["role", "channel", "amount", "url", "spec", "note"];
const COVERAGE_KEYS = ["platform", "status", "net", "reason", "url", "checkedAt", "grade"];
const REQUIRED_PLATFORMS = ["京东", "天猫", "淘宝", "拼多多", "品牌官网", "苏宁", "抖音电商", "快手电商", "唯品会"];
const BUY_ROLES = {
  "首选": "首选",
  pick: "首选",
  "备选": "备选",
  backup: "备选",
  "稳妥": "稳妥",
  safe: "稳妥",
  official: "稳妥",
};
const COVERAGE_STATUS = {
  quoted: ["quoted", "已报价"],
  missed: ["missed", "未拿到"],
  "n/a": ["n/a", "不适用"],
  na: ["n/a", "不适用"],
  "已报价": ["quoted", "已报价"],
  "未拿到": ["missed", "未拿到"],
  "不适用": ["n/a", "不适用"],
};
const STATUS = {
  "推荐": ["pick", "推荐"],
  pick: ["pick", "推荐"],
  "备选": ["backup", "备选"],
  backup: ["backup", "备选"],
  "否决": ["out", "否决"],
  excluded: ["out", "否决"],
  out: ["out", "否决"],
  "待确认": ["pending", "待确认"],
  pending: ["pending", "待确认"],
};

const esc = (value) =>
  String(value)
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");

// FNV-1a：给清单内容算一个短哈希，用来区分不同卡片的勾选状态。
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const safeUrl = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
};

const hostnameOf = (value) => {
  try {
    return new URL(value).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

const isMobileCommerceHost = (value) => {
  const host = hostnameOf(value);
  if (!host) return false;
  return host.startsWith("m.") || host.startsWith("mobile.") || host.includes(".m.");
};

const pddGoodsId = (value) => {
  try {
    const u = new URL(value);
    const id = u.searchParams.get("goods_id") || u.searchParams.get("goodsId");
    return id && /^\d{6,}$/.test(id) ? id : null;
  } catch {
    return null;
  }
};

/** 拼多多电脑网页版；手机站、H5 有 goods_id 时改写成这条。 */
const canonicalizeShopUrl = (value) => {
  if (!value) return value;
  const id = pddGoodsId(value);
  if (id) return `https://yangkeduo.com/goods.html?goods_id=${id}`;
  try {
    const u = new URL(value);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "mobile.yangkeduo.com" || host === "m.pinduoduo.com" || host === "mobile.pinduoduo.com") {
      const key = u.searchParams.get("search_key") || u.searchParams.get("keyword");
      if (key) return `https://yangkeduo.com/search_result.html?search_key=${encodeURIComponent(key)}`;
    }
    if (host === "item.m.jd.com") {
      const sku = (u.pathname.match(/\/(\d+)\.html$/u) || [])[1] || u.searchParams.get("sku");
      if (sku) return `https://item.jd.com/${sku}.html`;
    }
  } catch {
    return value;
  }
  return value;
};

function safeLinks(value) {
  return String(value)
    .replace(/\|/gu, "／")
    .replace(/\bhttps?:\/\/[^\s<>"'）)，。；]+/gu, (m) => {
      const url = safeUrl(m);
      return url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(m)}</a>` : esc(m);
    });
}

function strings(raw, name) {
  return listOf(raw, name).map((s) => (typeof s === "string" ? s : JSON.stringify(s)));
}

function bar(value, max, cls) {
  const width = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return `<div class="bar ${cls ?? ""}"><span style="width:${round(width, 2)}%"></span></div>`;
}

function chip(label, value) {
  return value === undefined || value === null || value === "" ? "" : `<span class="chip"><b>${esc(label)}</b>${esc(value)}</span>`;
}

function statusOf(raw) {
  const s = text(raw.status, "候选的 status", { optional: true }) ?? "";
  return STATUS[s] ?? ["backup", s || "备选"];
}

function analyze(input) {
  const notes = [];
  if (!isObject(input)) fail("决策数据需要是对象 { title, verdict, candidates, … }");
  checkKeys(input, TOP_KEYS, "决策数据", notes);
  const title = text(input.title, "title");
  const subtitle = text(input.subtitle, "subtitle", { optional: true }) ?? "";
  const date = text(input.date, "date", { optional: true }) ?? "";
  const asOf = text(input.asOf, "asOf", { optional: true }) ?? "";
  const budget = num(input.budget, "budget", { min: 0, optional: true });
  const currency = text(input.currency, "currency", { optional: true }) || "元";
  const scaleMax = num(input.scaleMax, "scaleMax", { min: 1, optional: true }) ?? 10;

  if (!isObject(input.verdict)) fail("缺少 verdict：结论卡 { pick, amount, channel, when, confidence, oneLine, why, switchIf, runnerUp }");
  checkKeys(input.verdict, VERDICT_KEYS, "verdict", notes);
  const v = input.verdict;
  const verdict = {
    pick: text(v.pick, "verdict 的 pick"),
    amount: num(v.amount, "verdict 的 amount", { min: 0, optional: true }),
    channel: text(v.channel, "verdict 的 channel", { optional: true }) ?? "",
    when: text(v.when, "verdict 的 when", { optional: true }) ?? "",
    confidence: text(v.confidence, "verdict 的 confidence", { optional: true }) ?? "",
    oneLine: text(v.oneLine, "verdict 的 oneLine", { optional: true }) ?? "",
    why: strings(v.why, "verdict 的 why"),
    switchIf: strings(v.switchIf, "verdict 的 switchIf"),
    runnerUp: text(v.runnerUp, "verdict 的 runnerUp", { optional: true }) ?? "",
  };
  if (verdict.why.length === 0) notes.push("verdict 没写 why：结论卡上只有结论没有理由");

  const weights = isObject(input.weights) ? input.weights : {};
  const keys = Object.keys(weights);
  const weightSum = keys.reduce((sum, k) => sum + (num(weights[k], `weights 的 ${k}`, { min: 0 }) ?? 0), 0);
  if (keys.length > 0 && weightSum <= 0) fail("weights 全是 0");
  const names = {};
  if (input.names !== undefined) {
    if (!isObject(input.names)) fail("names 需要是对象");
    for (const [k, value] of Object.entries(input.names)) names[k] = text(value, `names 的 ${k}`);
  }
  keys.forEach((k, i) => {
    if (names[k] === undefined) names[k] = k;
  });
  const palette = ["#0f7a5a", "#2563eb", "#d97706", "#7c3aed", "#0891b2", "#be185d"];
  const weightRows = keys.map((k, i) => ({ key: k, name: names[k], weight: weights[k], share: weightSum > 0 ? weights[k] / weightSum : 0, color: palette[i % palette.length] }));

  const rawCandidates = listOf(input.candidates, "candidates", { optional: false });
  if (rawCandidates.length === 0) fail("candidates 里一个候选都没有");
  const candidates = rawCandidates.map((raw, index) => {
    const where = `第 ${index + 1} 个候选`;
    if (!isObject(raw)) fail(`${where}需要是对象`);
    checkKeys(raw, CANDIDATE_KEYS, where, notes);
    const name = text(raw.name, `${where}的 name`, { optional: true }) || text(raw.id, `${where}的 id`);
    const price = num(raw.price, `${where}的 price`, { min: 0, optional: true });
    if (price === undefined) notes.push(`候选「${name}」没有 price，卡片上不显示到手价`);
    const listPrice = num(raw.listPrice, `${where}的 listPrice`, { min: 0, optional: true });
    if (listPrice !== undefined && price !== undefined && listPrice < price) notes.push(`候选「${name}」的 listPrice ${money(listPrice)} 低于 price ${money(price)}，确认是不是写反了`);
    const total = num(raw.total, `${where}的 total`, { min: 0, max: scaleMax, optional: true });
    const winRate = rate(raw.winRate, `${where}的 winRate`, { optional: true });
    const scores = {};
    if (raw.scores !== undefined) {
      if (!isObject(raw.scores)) fail(`${where}的 scores 需要是对象`);
      for (const [k, value] of Object.entries(raw.scores)) {
        if (keys.length > 0 && !keys.includes(k)) notes.push(`候选「${name}」的 scores 里的「${k}」不在 weights 里，照样显示`);
        scores[k] = num(value, `${where}的 scores.${k}`, { min: 0, max: scaleMax });
      }
    }
    const constraints = listOf(raw.constraints, `${where}的 constraints`).map((c, i) => {
      const w = `${where}的第 ${i + 1} 条硬约束`;
      if (!isObject(c)) fail(`${w}需要是对象 { name, status, note }`);
      checkKeys(c, CONSTRAINT_KEYS, w, notes);
      const given = text(c.status, `${w}的 status`);
      const status = given === "pass" || given === "fail" ? given : "unknown";
      return { name: text(c.name, `${w}的 name`), status, note: text(c.note, `${w}的 note`, { optional: true }) ?? "" };
    });
    const [statusClass, statusLabel] = statusOf(raw);
    return {
      id: text(raw.id, `${where}的 id`, { optional: true }) ?? `c${index + 1}`,
      name,
      statusClass,
      statusLabel,
      price,
      listPrice,
      total,
      winRate: winRate === undefined ? null : winRate,
      scores,
      pros: strings(raw.pros, `${where}的 pros`),
      cons: strings(raw.cons, `${where}的 cons`),
      constraints,
      note: text(raw.note, `${where}的 note`, { optional: true }) ?? "",
    };
  });

  const priceTable = listOf(input.priceTable, "priceTable").map((row, i) => {
    const w = `priceTable 的第 ${i + 1} 行`;
    if (!isObject(row)) fail(`${w}需要是对象`);
    checkKeys(row, PRICE_KEYS, w, notes);
    const cells = {};
    for (const k of ["candidate", "channel", "discounts", "subsidy", "tradeIn", "fees", "installment", "checkedAt", "grade"]) {
      cells[k] = text(row[k], `${w}的 ${k}`, { optional: true, allowEmpty: true }) ?? "";
    }
    for (const k of ["price", "paid", "net"]) cells[k] = num(row[k], `${w}的 ${k}`, { min: 0, optional: true });
    cells.source = text(row.source, `${w}的 source`, { optional: true, allowEmpty: true }) ?? "";
    if (cells.source === "") notes.push(`${w}没有 source：到手价必须能回溯到来源`);
    return cells;
  });

  let ownCost = null;
  if (input.ownCost !== undefined && input.ownCost !== null) {
    if (!isObject(input.ownCost)) fail("ownCost 需要是对象 { years, usageUnit, rows }");
    checkKeys(input.ownCost, OWN_KEYS, "ownCost", notes);
    const rows = listOf(input.ownCost.rows, "ownCost 的 rows").map((r, i) => {
      const w = `ownCost 的第 ${i + 1} 行`;
      if (!isObject(r)) fail(`${w}需要是对象`);
      checkKeys(r, OWN_ROW_KEYS, w, notes);
      const out = { name: text(r.name, `${w}的 name`) };
      for (const k of ["purchase", "energyTotal", "recurringTotal", "residualValue", "total", "annualized", "costPerUse"]) {
        out[k] = num(r[k], `${w}的 ${k}`, { min: 0, optional: true });
      }
      if (out.total === undefined) fail(`${w}缺少 total`);
      return out;
    });
    ownCost = { years: num(input.ownCost.years, "ownCost 的 years", { min: 0.25 }), usageUnit: text(input.ownCost.usageUnit, "ownCost 的 usageUnit", { optional: true }) ?? "", rows };
  }

  const timing = strings(input.timing, "timing");
  const risks = strings(input.risks, "risks");
  const checklist = strings(input.checklist, "checklist").map((s) => text(s, "checklist 的条目"));
  const sources = listOf(input.sources, "sources").map((s, i) => {
    const w = `sources 的第 ${i + 1} 条`;
    if (!isObject(s)) fail(`${w}需要是对象 { label, url, at, grade }`);
    checkKeys(s, SOURCE_KEYS, w, notes);
    const url = text(s.url, `${w}的 url`, { optional: true });
    const safe = url === undefined ? null : safeUrl(url);
    if (url !== undefined && safe === null) notes.push(`${w}的 url 不是 http 或 https 链接，卡片上只显示文字`);
    return { label: text(s.label, `${w}的 label`), url: safe, rawUrl: url ?? "", at: text(s.at, `${w}的 at`, { optional: true }) ?? "", grade: text(s.grade, `${w}的 grade`, { optional: true }) ?? "" };
  });
  if (priceTable.length > 0 && sources.length === 0) notes.push("有到手价表但没有 sources：报告和卡片都要能回溯到价格来源");

  const buyRaw = listOf(input.buyLinks, "buyLinks");
  if (buyRaw.length === 0) notes.push("没写 buyLinks：结论必须给出 3 条可点击的下单链接");
  else if (buyRaw.length !== 3) notes.push(`buyLinks 应恰好 3 条（首选、备选、稳妥），实际 ${buyRaw.length} 条`);
  const buyLinks = buyRaw.map((raw, i) => {
    const w = `buyLinks 的第 ${i + 1} 条`;
    if (!isObject(raw)) fail(`${w}需要是对象 { role, channel, amount, url, spec, note }`);
    checkKeys(raw, BUY_LINK_KEYS, w, notes);
    const roleRaw = text(raw.role, `${w}的 role`);
    const role = BUY_ROLES[roleRaw] ?? roleRaw;
    if (BUY_ROLES[roleRaw] === undefined) notes.push(`${w}的 role「${roleRaw}」应是 首选、备选 或 稳妥`);
    const urlText = text(raw.url, `${w}的 url`, { optional: true });
    const url = urlText === undefined || urlText === "" ? null : safeUrl(urlText);
    if (urlText === undefined || urlText === "") notes.push(`${w}没有 url：下单链接必须是 http 或 https`);
    else if (url === null) notes.push(`${w}的 url 不是 http 或 https 链接，卡片上不做成可点击链接`);
    return {
      role,
      channel: text(raw.channel, `${w}的 channel`, { optional: true }) ?? "",
      amount: num(raw.amount, `${w}的 amount`, { min: 0, optional: true }),
      url,
      spec: text(raw.spec, `${w}的 spec`, { optional: true }) ?? "",
      note: text(raw.note, `${w}的 note`, { optional: true }) ?? "",
    };
  });
  for (const link of buyLinks) {
    if (!link.url) continue;
    if (isMobileCommerceHost(link.url)) {
      notes.push(
        `${link.role} 用了手机站域名（${hostnameOf(link.url)}）。三条下单链接必须给电脑浏览器可打开的商品页：京东 item.jd.com/{sku}.html，天猫 detail.tmall.com/item.htm?id=，拼多多 https://yangkeduo.com/goods.html?goods_id=；卡片已改成电脑网页版`,
      );
    }
    link.url = canonicalizeShopUrl(link.url);
  }

  const coverRaw = listOf(input.platformCoverage, "platformCoverage");
  if (coverRaw.length === 0) notes.push("没写 platformCoverage：京东、天猫、淘宝、拼多多、品牌官网、苏宁、抖音电商、快手电商、唯品会都要有 quoted / missed / n/a");
  const platformCoverage = coverRaw.map((raw, i) => {
    const w = `platformCoverage 的第 ${i + 1} 行`;
    if (!isObject(raw)) fail(`${w}需要是对象 { platform, status, net, reason, url, checkedAt, grade }`);
    checkKeys(raw, COVERAGE_KEYS, w, notes);
    const statusRaw = text(raw.status, `${w}的 status`);
    const mapped = COVERAGE_STATUS[statusRaw];
    if (!mapped) notes.push(`${w}的 status「${statusRaw}」只能是 quoted、missed 或 n/a`);
    const urlText = text(raw.url, `${w}的 url`, { optional: true });
    const url = urlText === undefined || urlText === "" ? null : safeUrl(urlText);
    if (urlText && url === null) notes.push(`${w}的 url 不是 http 或 https 链接，卡片上只显示文字`);
    const net = num(raw.net, `${w}的 net`, { min: 0, optional: true });
    const reason = text(raw.reason, `${w}的 reason`, { optional: true, allowEmpty: true }) ?? "";
    const status = mapped ? mapped[0] : statusRaw;
    if (status === "quoted" && net === undefined && reason === "") notes.push(`${w}已报价但没有 net 或 reason`);
    if ((status === "missed" || status === "n/a") && reason === "") notes.push(`${w}状态是 ${status} 但没有写 reason`);
    return {
      platform: text(raw.platform, `${w}的 platform`),
      status,
      statusLabel: mapped ? mapped[1] : statusRaw,
      statusClass: status === "n/a" ? "na" : status,
      net,
      reason,
      url,
      rawUrl: urlText ?? "",
      checkedAt: text(raw.checkedAt, `${w}的 checkedAt`, { optional: true }) ?? "",
      grade: text(raw.grade, `${w}的 grade`, { optional: true }) ?? "",
    };
  });
  for (const row of platformCoverage) {
    if (row.url) row.url = canonicalizeShopUrl(row.url);
  }
  for (const source of sources) {
    if (source.url) source.url = canonicalizeShopUrl(source.url);
  }
  const seen = new Set(platformCoverage.map((row) => row.platform));
  const missing = REQUIRED_PLATFORMS.filter((name) => !seen.has(name));
  if (missing.length > 0) notes.push(`platformCoverage 缺少这些主流平台：${missing.join("、")}`);

  const CORE_PLATFORMS = ["京东", "天猫", "淘宝", "拼多多", "品牌官网"];
  const PRODUCT_PAGE =
    /item\.jd\.com|detail\.tmall\.com|item\.taobao\.com|yangkeduo\.com\/goods|m\.pinduoduo\.com\/m_goods-detail|pinduoduo\.com\/.+goods|goods\.html\?goods_id|apple\.com\.cn\/shop\/(buy|product)/i;
  const SEARCH_ONLY =
    /search\.jd\.com|s\.taobao\.com\/search|search_result\.html|search_key=|suning\.com\/search|douyin\.com\/search|kuaishou\.com\/search|category\.vip\.com\/suggest/i;
  const DEAD_PAGE = /下架|找不到该商品|商品不存在|已失效/;
  const UNAVAILABLE = /下架|找不到该商品|商品不存在|已失效|售罄|脱销|缺货|(?<!改)无货(?!改)/;
  for (const row of platformCoverage) {
    if (!CORE_PLATFORMS.includes(row.platform)) continue;
    if (row.status === "missed" && PRODUCT_PAGE.test(row.rawUrl || "") && !UNAVAILABLE.test(row.reason || "")) {
      notes.push(`${row.platform} 已经有商品页却标 missed：价格遮挡时用爆料或搜索摘要抽出 C 级报价，不能把更便宜的渠道从三条下单链接里拿掉`);
    }
    if (row.status === "quoted" && DEAD_PAGE.test(row.reason || "") && PRODUCT_PAGE.test(row.rawUrl || "") && !SEARCH_ONLY.test(row.rawUrl || "")) {
      notes.push(`${row.platform} 已下架却仍用商品详情 URL 标 quoted：搜索引擎会继续收录失效页。覆盖表改成搜索页或在售 SKU，三条链接不要用这条`);
    }
  }
  for (const link of buyLinks) {
    const blob = `${link.note || ""}${link.spec || ""}${link.channel || ""}`;
    if (!UNAVAILABLE.test(blob)) continue;
    if (!link.url || SEARCH_ONLY.test(link.url) || !PRODUCT_PAGE.test(link.url)) continue;
    notes.push(`${link.role} 标注了下架/售罄/无货，却仍用商品详情链接：有货才推荐，无货的页不能当三条下单链接`);
  }
  const pickLink = buyLinks.find((item) => item.role === "首选");
  if (pickLink && pickLink.amount !== undefined && pickLink.amount !== null) {
    const cheaperThreshold = Math.max(50, pickLink.amount * 0.02);
    for (const row of platformCoverage) {
      if (!CORE_PLATFORMS.includes(row.platform)) continue;
      if (row.net === undefined || row.net === null) continue;
      if (row.net >= pickLink.amount - cheaperThreshold) continue;
      if (UNAVAILABLE.test(row.reason || "")) continue;
      const inBuy = buyLinks.some((item) => {
        const blob = `${item.channel || ""}${item.note || ""}${item.spec || ""}`;
        const urlHit = Boolean(item.url && row.url && item.url === row.url);
        return urlHit || blob.includes(row.platform);
      });
      if (!inBuy) {
        notes.push(`platformCoverage 里「${row.platform}」净支出比首选便宜超过阈值，却没有进入 buyLinks`);
      }
    }
  }
  for (const link of buyLinks) {
    const href = link.url || "";
    if (!href || !SEARCH_ONLY.test(href)) continue;
    if (link.role === "稳妥") continue;
    notes.push(`${link.role} 的 url 是搜索入口：有货才推荐，三条链接必须是当前能下单的商品页，不能用搜索页凑数`);
    const platformHint =
      href.includes("jd.com") ? "京东" : href.includes("taobao") ? "天猫" : href.includes("yangkeduo") || href.includes("pinduoduo") ? "拼多多" : "";
    const quoted = platformCoverage.find(
      (row) =>
        row.status === "quoted" &&
        row.url &&
        PRODUCT_PAGE.test(row.rawUrl || "") &&
        !UNAVAILABLE.test(row.reason || "") &&
        (!platformHint || row.platform === platformHint),
    );
    if (quoted) {
      notes.push(`${link.role} 使用了搜索入口 URL，但 platformCoverage 里「${quoted.platform}」已有商品页：三条链接应优先给可直达 SKU/goods_id 的链接`);
    }
  }

  return {
    title,
    subtitle,
    date,
    asOf,
    budget,
    currency,
    scaleMax,
    verdict,
    weightRows,
    names,
    candidates,
    buyLinks,
    platformCoverage,
    priceTable,
    ownCost,
    timing,
    risks,
    checklist,
    sources,
    key: hash(title + "\n" + checklist.join("\n")),
    notes,
  };
}

function render(data) {
  const cur = data.currency;
  const h = [];
  const o = (s) => h.push(s);
  const priceText = (n) => (n === undefined || n === null ? "" : `${money(n)} ${cur}`);

  o("<!DOCTYPE html>");
  o('<html lang="zh-CN">');
  o("<head>");
  o('<meta charset="utf-8">');
  o('<meta name="viewport" content="width=device-width, initial-scale=1">');
  o(`<title>${esc(data.title)}</title>`);
  o("<style>");
  o(STYLE);
  o("</style>");
  o("</head>");
  o("<body>");
  o('<main class="page">');
  o("<header>");
  o(`<h1>${esc(data.title)}</h1>`);
  if (data.subtitle) o(`<p class="sub">${esc(data.subtitle)}</p>`);
  const meta = [chip("截至", data.asOf), chip("预算", data.budget === undefined ? "" : `${money(data.budget)} ${cur}`)];
  if (meta.join("") !== "") o(`<div class="chips">${meta.join("")}</div>`);
  o("</header>");

  const v = data.verdict;
  o('<section class="card verdict">');
  o(`<div class="verdict-head"><span class="lead">推荐</span><span class="pickname">${esc(v.pick)}</span>${v.amount !== undefined ? `<span class="amount">${money(v.amount)} <small>${esc(cur)}</small></span>` : ""}</div>`);
  const vchips = [chip("在哪买", v.channel), chip("何时买", v.when), chip("把握", v.confidence)];
  if (vchips.join("") !== "") o(`<div class="chips">${vchips.join("")}</div>`);
  if (v.oneLine) o(`<p class="oneline">${esc(v.oneLine)}</p>`);
  if (v.why.length > 0) {
    o('<div class="cols">');
    o(`<div><h3>为什么是它</h3><ol>${v.why.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></div>`);
    o(`<div><h3>什么情况下改选</h3>${v.switchIf.length > 0 ? `<ul class="switch">${v.switchIf.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "<p class=dim>没有给出改选条件，结论的适用范围不明</p>"}${v.runnerUp ? `<p class="runner"><b>备选</b>${esc(v.runnerUp)}</p>` : ""}</div>`);
    o("</div>");
  } else if (v.switchIf.length > 0 || v.runnerUp) {
    o(`<h3>什么情况下改选</h3><ul class="switch">${v.switchIf.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`);
    if (v.runnerUp) o(`<p class="runner"><b>备选</b>${esc(v.runnerUp)}</p>`);
  }
  o("</section>");

  if (data.buyLinks.length > 0) {
    o('<section class="card buy">');
    o("<h2>照着下单（3 个链接）</h2>");
    o('<ol class="buylinks">');
    for (const link of data.buyLinks) {
      const href = link.url
        ? `<a href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.url)}</a>`
        : '<span class="dim">没有可用的 http(s) 链接</span>';
      o("<li>");
      o(`<div class="buy-head"><span class="tag">${esc(link.role)}</span>${link.channel ? `<b>${esc(link.channel)}</b>` : ""}${link.amount !== undefined ? `<span class="amount">${money(link.amount)} <small>${esc(cur)}</small></span>` : ""}</div>`);
      o(`<p class="buy-url">${href}</p>`);
      if (link.spec) o(`<p class="spec">${esc(link.spec)}</p>`);
      if (link.note) o(`<p class="dim">${esc(link.note)}</p>`);
      o("</li>");
    }
    o("</ol>");
    o('<p class="fine">链接是采集时点的商品页。促销、库存和补贴随时会变，下单前按结算页核对规格和净支出。</p>');
    o("</section>");
  }

  if (data.platformCoverage.length > 0) {
    o('<section class="card table-card">');
    o("<h2>平台覆盖</h2>");
    o('<div class="table-wrap"><table class="cover">');
    o("<thead><tr><th>平台</th><th>状态</th><th>最低净支出或原因</th><th>链接</th><th>采集时间</th><th>可信度</th></tr></thead><tbody>");
    for (const row of data.platformCoverage) {
      const detail = [
        row.net !== undefined ? money(row.net) : "",
        row.reason,
      ]
        .filter(Boolean)
        .join(" · ");
      const href = row.url
        ? `<a href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">${esc(row.url)}</a>`
        : row.rawUrl
          ? esc(row.rawUrl)
          : "";
      o(`<tr><td>${esc(row.platform)}</td><td><span class="cov ${esc(row.statusClass)}">${esc(row.statusLabel)}</span></td><td class="wrap">${esc(detail)}</td><td class="wrap">${href}</td><td class="nowrap">${esc(row.checkedAt)}</td><td>${row.grade ? `<span class="grade">${esc(row.grade)}</span>` : ""}</td></tr>`);
    }
    o("</tbody></table></div>");
    o('<p class="fine">quoted 已报价，missed 搜过但没拿到可核验商品页，n/a 本任务不适用。没搜过不能标 n/a。</p>');
    o("</section>");
  }

  if (data.weightRows.length > 0) {
    o('<section class="card">');
    o("<h2>怎么比：各维度的权重</h2>");
    o(`<div class="stack">${data.weightRows.map((w) => `<span style="width:${round(w.share * 100, 2)}%;background:${w.color}" title="${esc(w.name)} ${pct(w.share, 0)}"></span>`).join("")}</div>`);
    o(`<div class="legend">${data.weightRows.map((w) => `<span><i style="background:${w.color}"></i>${esc(w.name)} ${pct(w.share, 0)}</span>`).join("")}</div>`);
    o("</section>");
  }

  o('<section class="cands">');
  for (const c of data.candidates) {
    o(`<article class="card cand ${c.statusClass}">`);
    o(`<div class="cand-head"><span class="tag">${esc(c.statusLabel)}</span><h2>${esc(c.name)}</h2></div>`);
    if (c.price !== undefined) {
      o(`<p class="price">${money(c.price)} <small>${esc(cur)}</small>${c.listPrice !== undefined ? ` <s>${money(c.listPrice)}</s>` : ""}</p>`);
    }
    if (c.total !== undefined) {
      o(`<div class="score-row"><span>综合得分</span><b>${round(c.total, 2)}</b><span class="dim">/ ${data.scaleMax}</span></div>`);
      o(bar(c.total, data.scaleMax, "score"));
    }
    if (c.winRate !== null) {
      o(`<div class="score-row"><span>扰动模拟下的胜率</span><b>${pct(c.winRate)}</b></div>`);
      o(bar(c.winRate, 1, "win"));
    }
    const sk = Object.keys(c.scores);
    if (sk.length > 0) {
      o('<ul class="dims">');
      for (const k of sk) {
        const w = data.weightRows.find((x) => x.key === k);
        o(`<li><span class="l">${esc(w ? w.name : k)}</span>${bar(c.scores[k], data.scaleMax)}<span class="v">${round(c.scores[k], 1)}</span></li>`);
      }
      o("</ul>");
    }
    if (c.pros.length > 0) o(`<h3>优点</h3><ul class="pros">${c.pros.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`);
    if (c.cons.length > 0) o(`<h3>短板</h3><ul class="cons">${c.cons.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`);
    if (c.constraints.length > 0) {
      o('<h3>硬约束</h3><ul class="rules">');
      for (const r of c.constraints) {
        const mark = r.status === "pass" ? "✓" : r.status === "fail" ? "✗" : "?";
        o(`<li class="${r.status}"><b>${mark}</b>${esc(r.name)}${r.note ? `<span class="dim">${esc(r.note)}</span>` : ""}</li>`);
      }
      o("</ul>");
    }
    if (c.note) o(`<p class="note">${esc(c.note)}</p>`);
    o("</article>");
  }
  o("</section>");

  if (data.priceTable.length > 0) {
    o('<section class="card table-card">');
    o("<h2>到手价怎么来的</h2>");
    // 固定列宽（像素），来源列不设宽度，吃掉剩余空间并换行
    const widths = [48, 96, 64, 84, 104, 104, 60, 64, 72, 84];
    o('<div class="table-wrap"><table class="fixed">');
    o(`<colgroup>${widths.map((w) => `<col style="width:${w}px">`).join("")}<col></colgroup>`);
    // 第二项为 1 的列允许换行（文字列），为 0 的列不换行（数字）
    const head = [
      ["候选", 0],
      ["渠道", 1],
      ["页面价", 0],
      ["优惠", 1],
      ["补贴", 1],
      ["以旧换新", 1],
      ["费用", 1],
      ["实付", 0],
      ["净支出", 0],
      ["分期", 1],
      ["来源（可信度，采集时间）", 1],
    ];
    o(`<thead><tr>${head.map(([x]) => `<th>${x}</th>`).join("")}</tr></thead><tbody>`);
    for (const r of data.priceTable) {
      const source = [
        r.grade ? `<span class="grade">${esc(r.grade)}</span>` : "",
        safeLinks(r.source),
        r.checkedAt ? `<span class="dim">${esc(r.checkedAt)}</span>` : "",
      ]
        .filter(Boolean)
        .join(" ");
      const cells = [
        r.candidate,
        r.channel,
        r.price === undefined ? "" : money(r.price),
        r.discounts,
        r.subsidy,
        r.tradeIn,
        r.fees,
        r.paid === undefined ? "" : money(r.paid),
        r.net === undefined ? "" : money(r.net),
        r.installment,
        { html: source },
      ];
      o(`<tr>${cells.map((x, i) => `<td class="${head[i][1] === 1 ? "wrap" : "nowrap"}${i === 8 ? " strong" : ""}">${typeof x === "string" ? safeLinks(x) : x.html}</td>`).join("")}</tr>`);
    }
    o("</tbody></table></div>");
    o('<p class="fine">页面价、实付、净支出单位是' + esc(cur) + "。净支出 = 实付 − 返现的实际价值，有旧机时按更划算的那条路算。表格较宽，手机上可以左右滑动。</p>");
    o("</section>");
  }

  if (data.ownCost) {
    o('<section class="card table-card">');
    o(`<h2>持有 ${data.ownCost.years} 年一共花多少</h2>`);
    o('<div class="table-wrap"><table class="own">');
    const head = ["候选", "买价", "能耗", "耗材保养", "期末残值", "总成本", "年均", ...(data.ownCost.rows.some((r) => r.costPerUse !== undefined) ? [`每${data.ownCost.usageUnit || "次"}成本`] : [])];
    o(`<thead><tr>${head.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>`);
    for (const r of data.ownCost.rows) {
      const cells = [r.name, r.purchase, r.energyTotal, r.recurringTotal, r.residualValue, r.total, r.annualized].map((x) => (x === undefined ? "" : money(x)));
      if (head.length > 7) cells.push(r.costPerUse === undefined ? "" : money(r.costPerUse, 3));
      o(`<tr>${cells.map((x, i) => `<td${i === 0 ? "" : ' class="num"'}>${esc(x)}</td>`).join("")}</tr>`);
    }
    o("</tbody></table></div>");
    o(`<p class="fine">单位是${esc(cur)}。年均 = 总成本 ÷ ${data.ownCost.years} 年；买价用到手净价，能耗按用户当地的电价或油价。</p>`);
    o("</section>");
  }

  if (data.timing.length > 0 || data.risks.length > 0) {
    o('<section class="card"><div class="cols">');
    if (data.timing.length > 0) o(`<div><h2>现在买还是等</h2><ul>${data.timing.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>`);
    if (data.risks.length > 0) o(`<div><h2>渠道与风险</h2><ul>${data.risks.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>`);
    o("</div></section>");
  }

  if (data.checklist.length > 0) {
    o('<section class="card" id="check">');
    o(`<h2>下单前核对 <span class="count">已勾 <b id="tick-count">0</b> / ${data.checklist.length}</span></h2>`);
    o('<ul class="checklist">');
    data.checklist.forEach((item, i) => {
      o(`<li><label><input type="checkbox" data-i="${i}"><span>${esc(item)}</span></label></li>`);
    });
    o("</ul>");
    o('<p class="fine">勾选状态只保存在打开这张卡片的设备浏览器里。<button type="button" id="tick-reset">清空勾选</button></p>');
    o("</section>");
  }

  if (data.sources.length > 0) {
    o('<section class="card">');
    o("<h2>来源</h2>");
    o('<ol class="sources">');
    for (const s of data.sources) {
      const body = s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.label)}</a>` : esc(s.label);
      const meta = [s.grade ? `可信度 ${s.grade}` : "", s.at ? `查于 ${s.at}` : ""].filter(Boolean).join("，");
      o(`<li>${body}${meta ? `<span class="dim">${esc(meta)}</span>` : ""}${!s.url && s.rawUrl ? `<span class="dim">${esc(s.rawUrl)}</span>` : ""}</li>`);
    }
    o("</ol>");
    o("</section>");
  }

  o('<footer class="fine">价格是采集时点的页面信息，促销和补贴随时会变，下单前请逐项复核。评分和权重是判断，不是测量。</footer>');
  o("</main>");
  o("<script>");
  o(("(function(){var KEY=%KEY%;var boxes=Array.prototype.slice.call(document.querySelectorAll('input[data-i]'));" +
    "try{var saved=JSON.parse(localStorage.getItem(KEY)||'{}');boxes.forEach(function(b){b.checked=!!saved[b.getAttribute('data-i')];});}catch(e){}" +
    "function save(){var s={};boxes.forEach(function(b){s[b.getAttribute('data-i')]=b.checked;});try{localStorage.setItem(KEY,JSON.stringify(s));}catch(e){}}" +
    "function update(){var d=boxes.filter(function(b){return b.checked;}).length;var el=document.getElementById('tick-count');if(el)el.textContent=d;}" +
    "boxes.forEach(function(b){b.addEventListener('change',function(){save();update();});});" +
    "var r=document.getElementById('tick-reset');if(r)r.addEventListener('click',function(){boxes.forEach(function(b){b.checked=false;});save();update();});" +
    "update();})();").replace("%KEY%", JSON.stringify(`shopping-decision-card:${data.key}`)));
  o("</script>");
  o("</body>");
  o("</html>");
  return h.join("\n");
}

const STYLE = `
:root{--ink:#141414;--muted:#5b6472;--line:#e3e7ee;--bg:#f4f6f8;--card:#ffffff;--accent:#0f7a5a;--warn:#b45309;--bad:#b42318;--blue:#2563eb}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.65 -apple-system,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC","Segoe UI",sans-serif}
.page{max-width:1080px;margin:0 auto;padding:20px}
header h1{margin:0 0 6px;font-size:24px;line-height:1.3}
header .sub{margin:0 0 10px;color:var(--muted)}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}
.chip{display:inline-flex;gap:6px;align-items:baseline;padding:3px 10px;border:1px solid var(--line);border-radius:999px;background:#fff;font-size:13px}
.chip b{color:var(--muted);font-weight:500}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:14px 0;break-inside:avoid}
.card h2{margin:0 0 10px;font-size:17px}
.card h3{margin:12px 0 4px;font-size:14px;color:var(--muted);font-weight:600}
.card ul,.card ol{margin:0;padding-left:20px}
.card li{margin:3px 0}
.buylinks{list-style:none;padding:0;margin:0}
.buylinks li{padding:12px 0;border-bottom:1px solid var(--line)}
.buylinks li:last-child{border-bottom:0}
.buy-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;margin-bottom:4px}
.buy-head .tag{background:#dcf3ea;color:var(--accent)}
.buy-head .amount{margin-left:auto;font-weight:700}
.buy-url{margin:0;word-break:break-all}
.spec{margin:4px 0 0;font-size:13px;color:var(--muted)}
.cov{display:inline-block;padding:0 6px;border-radius:4px;font-size:12px;font-weight:600}
.cov.quoted{background:#dcf3ea;color:var(--accent)}
.cov.missed{background:#fdf1df;color:var(--warn)}
.cov.na{background:#eef1f5;color:var(--muted)}
table.cover{min-width:720px}
.verdict{border-left:5px solid var(--accent)}
.verdict-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:10px}
.verdict-head .lead{color:var(--accent);font-weight:700}
.verdict-head .pickname{font-size:26px;font-weight:700}
.verdict-head .amount{font-size:22px;font-weight:700;margin-left:auto}
.verdict-head small,.price small{font-size:13px;color:var(--muted);font-weight:400}
.oneline{margin:10px 0 0;font-size:16px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:18px}
.switch li{list-style:"\\21bb  "}
.runner{margin:10px 0 0;color:var(--muted)}
.runner b{color:var(--ink);margin-right:8px}
.stack{display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--line)}
.stack span{display:block;height:100%}
.legend{display:flex;flex-wrap:wrap;gap:12px;margin-top:8px;font-size:13px;color:var(--muted)}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}
.cands{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin:14px 0}
.cands .card{margin:0}
.cand-head{display:flex;align-items:center;gap:8px;margin-bottom:4px}
.cand-head h2{margin:0}
.tag{padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;background:#eef1f5;color:var(--muted)}
.pick .tag{background:#dcf3ea;color:var(--accent)}
.out .tag{background:#fdeceb;color:var(--bad)}
.pending .tag{background:#fdf1df;color:var(--warn)}
.pick{box-shadow:inset 0 0 0 2px var(--accent)}
.price{margin:2px 0 10px;font-size:22px;font-weight:700}
.price s{font-size:13px;color:var(--muted);font-weight:400}
.score-row{display:flex;align-items:baseline;gap:8px;font-size:13px;color:var(--muted);margin-top:10px}
.score-row b{font-size:16px;color:var(--ink)}
.score-row .dim{font-size:12px}
.bar{height:8px;border-radius:4px;background:var(--line);overflow:hidden;margin:3px 0 6px}
.bar span{display:block;height:100%;background:var(--accent)}
.bar.win span{background:var(--blue)}
ul.dims{list-style:none;padding:0;margin:8px 0 0}
ul.dims li{display:grid;grid-template-columns:88px 1fr 30px;align-items:center;gap:8px;font-size:13px}
ul.dims .l{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
ul.dims .v{text-align:right}
ul.rules{list-style:none;padding:0}
ul.rules li{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
ul.rules b{font-weight:700}
ul.rules li.pass b{color:var(--accent)}
ul.rules li.fail b{color:var(--bad)}
ul.rules li.unknown b{color:var(--warn)}
.dim{color:var(--muted);font-size:13px}
.note{margin:10px 0 0;padding:8px 10px;background:#f6f8fa;border-radius:8px;font-size:13px}
.table-wrap{overflow-x:auto}
table{width:100%;min-width:640px;border-collapse:collapse;font-size:13px}
th,td{padding:6px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:#f6f8fa;font-weight:600;white-space:nowrap}
td.num{text-align:right;font-variant-numeric:tabular-nums}
td.nowrap{white-space:nowrap}
table.fixed{table-layout:fixed;min-width:760px}
table.own{width:auto;min-width:0}
td.strong{font-weight:700}
.grade{display:inline-block;min-width:18px;padding:0 5px;border:1px solid var(--line);border-radius:4px;font-size:12px;font-weight:600;text-align:center;margin-right:4px}
a{color:var(--blue);text-decoration:none;word-break:break-all}
a:hover{text-decoration:underline}
ul.checklist{list-style:none;padding:0}
ul.checklist li{margin:0;border-bottom:1px solid var(--line)}
ul.checklist li:last-child{border-bottom:0}
ul.checklist label{display:flex;gap:10px;align-items:flex-start;padding:9px 0;cursor:pointer}
ul.checklist input{width:18px;height:18px;margin:3px 0 0;flex:none;accent-color:var(--accent)}
.count{font-size:13px;color:var(--muted);font-weight:400;margin-left:8px}
ol.sources li{margin:6px 0}
ol.sources .dim{display:block;margin-left:16px}
button{font:inherit;font-size:13px;color:var(--muted);background:#fff;border:1px solid var(--line);border-radius:8px;padding:3px 10px;cursor:pointer;margin-left:8px}
.fine{color:var(--muted);font-size:13px;margin:10px 0 0}
footer.fine{text-align:center;padding:10px 0 20px}
@media (max-width:520px){.page{padding:12px}header h1{font-size:20px}.verdict-head .pickname{font-size:22px}.verdict-head .amount{margin-left:0;width:100%}}
@media print{
@page{size:A4;margin:12mm}
body{background:#fff;font-size:11px}
.page{max-width:none;padding:0}
.card,.cands .card{box-shadow:none;break-inside:avoid;margin:8px 0;padding:10px 12px}
.cands{grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin:8px 0}
/* 纸比屏幕窄：表格不再固定列宽，按页面宽度自适应，所有列都允许换行，行不跨页，表头每页重复 */
.table-card{break-inside:auto}
.table-wrap{overflow:visible}
table{min-width:0}
table.fixed{table-layout:auto}
table.fixed col{width:auto !important}
td.nowrap{white-space:normal}
tr{break-inside:avoid}
thead{display:table-header-group}
a{color:inherit}
}
`;

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help === true) {
    console.log(HELP);
    return;
  }
  if (pos.length !== 1 || (flags.out !== undefined && (typeof flags.out !== "string" || flags.out === ""))) {
    console.error(HELP);
    process.exitCode = 1;
    return;
  }
  const input = parseJson(await readInput(pos[0]), "决策数据");
  const data = analyze(input);
  const html = render(data);
  let outPath;
  if (typeof flags.out === "string") {
    outPath = resolve(flags.out);
  } else {
    if (pos[0] === "-") fail("从标准输入读数据时必须用 --out 指定输出文件");
    // 决策数据叫 <名字>-decision.json 时，卡片叫 <名字>-decision.html，和报告、数据同名；别的名字加 -card
    const base = resolve(pos[0]).replace(/\.json$/iu, "");
    outPath = /-decision$/iu.test(base) ? `${base}.html` : `${base}-card.html`;
  }
  try {
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, html, "utf8");
  } catch (error) {
    fail(`写不了文件 ${outPath}：${error.message}`, 2);
  }
  console.log(`已写入 ${outPath}`);
  finish(data.notes);
}

runMain(main);
