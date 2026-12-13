#!/usr/bin/env node
// 衣橱工具：审计一件件单品能和多少件互相搭、按场合排几天的穿法、算成本每次穿着。
// 零依赖，需要 Node.js 18 及以上。
//
//   node capsule-plan.mjs audit <衣橱.json> [--json]
//   node capsule-plan.mjs plan <衣橱.json> --days 5 [--needs "3:4,5:5"] [--reuse-gap 2] [--season winter] [--outer] [--json]
//   node capsule-plan.mjs cpw --price 899 --wears 20 [--years 3] [--target 30]
//   node capsule-plan.mjs --help
//
// 衣橱文件写法见 references/scripts-guide.md 和 references/wardrobe.example.json。
// 单品没写 pairs（标明和谁搭）时，脚本按正式度、季节、颜色估谁能和谁搭，结果标「估的」。
// 估得对不对，没有人自己试过算数。

import { readFile } from "node:fs/promises";
import { nearestName, parseHex, rgbToHsl } from "./lib/color.mjs";
import { COLOR_NAMES } from "./lib/color-names.mjs";
import { colorOf, fail, num, out, parseArgs, readJson, round, width } from "./lib/cli.mjs";

const CATS = { top: "上装", bottom: "下装", dress: "连体（连衣裙、连体裤）", outer: "外套", shoe: "鞋", bag: "包", accessory: "配饰" };
// 哪些类别之间算「搭得上」
const PAIRS_WITH = { top: ["bottom", "outer"], bottom: ["top", "outer", "shoe"], dress: ["outer", "shoe"], outer: ["top", "bottom", "dress"], shoe: ["bottom", "dress"], bag: [], accessory: [] };
const SEASONS = ["spring", "summer", "autumn", "winter"];
const SEASON_CN = { spring: "春", summer: "夏", autumn: "秋", winter: "冬" };
const NEUTRAL_GROUPS = ["中性", "冷调中性", "暖调中性"];
const OK = 0.5; // 搭配分不低于它算搭得上

const HELP = `衣橱工具

  node capsule-plan.mjs audit <衣橱.json>                      审计：每件搭得上几件、颜色构成、缺口、成本每次穿着
  node capsule-plan.mjs plan <衣橱.json> --days 5              排 5 天的穿法
                                 [--needs "3:4,5:5"]          某几天要的正式度（天:正式度，1 到 5）
                                 [--reuse-gap 2]              同一件至少隔几天再穿，默认 2
                                 [--season winter]            只用适合这个季节的单品：spring summer autumn winter
                                 [--outer]                    每天都配一件外套
  node capsule-plan.mjs cpw --price 899 --wears 20 [--years 3] [--target 30]   成本每次穿着
  node capsule-plan.mjs --help

正式度：1 居家运动，2 日常休闲，3 商务休闲，4 商务正装，5 礼服。
加 --json 输出 JSON。`;

const pad = (s, n) => s + " ".repeat(Math.max(1, n - width(String(s))));
const hueDiff = (h1, h2) => {
  const d = Math.abs(h1 - h2);
  return Math.min(d, 360 - d);
};

async function load(path) {
  const data = await readJson(path, { readFile });
  const list = Array.isArray(data) ? data : data.items;
  if (!Array.isArray(list) || !list.length) fail("衣橱文件要是一个数组，或带 items 数组的对象");
  const items = [];
  const warns = [];
  const ids = new Set();
  list.forEach((raw, i) => {
    const catRaw = String(raw.cat || "").trim().toLowerCase();
    const it = { idx: i, id: raw.id !== undefined ? String(raw.id) : `${catRaw || "item"}-${i + 1}`, name: String(raw.name || raw.id || `第 ${i + 1} 件`), cat: catRaw };
    if (!CATS[it.cat]) {
      warns.push(`「${it.name}」的类别「${raw.cat}」认不出，按配饰处理（可用：${Object.keys(CATS).join(" ")}）`);
      it.cat = "accessory";
    }
    if (ids.has(it.id)) warns.push(`「${it.name}」和另一件的 id 都是「${it.id}」，把它改成不一样的`);
    ids.add(it.id);
    it.formality = raw.formality === undefined ? 3 : Number(raw.formality);
    if (!(it.formality >= 1 && it.formality <= 5)) {
      warns.push(`「${it.name}」的正式度要 1 到 5，按 3 算`);
      it.formality = 3;
    }
    it.seasons = Array.isArray(raw.seasons) && raw.seasons.length ? raw.seasons.map(String) : [...SEASONS];
    const colors = Array.isArray(raw.colors) ? raw.colors : typeof raw.color === "string" ? [raw.color] : [];
    it.colorInfo = colors.map((c) => {
      const hex = colorOf(c, `「${it.name}」的颜色`);
      const near = nearestName(hex, COLOR_NAMES);
      const hsl = rgbToHsl(parseHex(hex));
      return { hex, name: near.name, hue: Math.round(hsl.h), sat: hsl.s, neutral: NEUTRAL_GROUPS.includes(near.group) && near.d <= 14 };
    });
    it.hasColor = it.colorInfo.length > 0;
    it.pairs = Array.isArray(raw.pairs) ? raw.pairs.map(String) : null;
    it.price = raw.price === undefined ? undefined : Number(raw.price);
    it.wears = raw.wears === undefined ? undefined : Number(raw.wears);
    items.push(it);
  });
  for (const it of items) {
    if (it.pairs) for (const p of it.pairs) if (!ids.has(p)) warns.push(`「${it.name}」标注的搭配对象「${p}」不在衣橱里`);
  }
  return { items, warns };
}

// 两件搭不搭得上，分 0 到 1
function pairScore(a, b) {
  const explicit = (a.pairs && a.pairs.includes(b.id)) || (b.pairs && b.pairs.includes(a.id));
  if (!a.seasons.some((s) => b.seasons.includes(s))) return { score: 0, why: "季节不同" };
  const fdiff = Math.abs(a.formality - b.formality);
  if (fdiff >= 3) return { score: 0, why: "正式度差太多" };
  // 两边都有有彩色时，每一对色相都隔着 60 到 180 度，算对撞
  const chrom = (it) => it.colorInfo.filter((c) => !c.neutral && c.sat >= 0.15);
  const ca = chrom(a);
  const cb = chrom(b);
  const clash = ca.length > 0 && cb.length > 0 && ca.every((x) => cb.every((y) => hueDiff(x.hue, y.hue) >= 60 && hueDiff(x.hue, y.hue) <= 180));
  if (explicit) return clash ? { score: OK, why: "你标过的搭配（颜色上看有点对撞，以你为准）" } : { score: 1, why: "你标过的搭配" };
  if (clash) return { score: 0.3, why: "颜色对撞" };
  if (fdiff === 2) return { score: 0.3, why: "正式度差两级" };
  return { score: 0.6, why: "按正式度、季节、颜色估的" };
}

// 每件搭得上几件
function partnerMap(items) {
  const map = new Map();
  for (const a of items) {
    const list = [];
    for (const b of items) {
      if (a === b || !PAIRS_WITH[a.cat].includes(b.cat)) continue;
      const r = pairScore(a, b);
      if (r.score >= OK) list.push({ id: b.id, name: b.name, ...r });
    }
    map.set(a.id, list);
  }
  return map;
}

// 所有的「一身」：上装加下装加鞋，或连体加鞋；要外套时再加一件
function buildCombos(items, partners, wantOuter) {
  const by = (cat) => items.filter((it) => it.cat === cat);
  const scoreOf = (a, b) => {
    const hit = partners.get(a.id).find((p) => p.id === b.id);
    return hit ? hit.score : 0;
  };
  const combos = [];
  const push = (pieces) => {
    const formality = Math.min(...pieces.map((p) => p.formality));
    const pairs = [];
    for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) if (PAIRS_WITH[pieces[i].cat].includes(pieces[j].cat)) pairs.push([pieces[i], pieces[j]]);
    const scores = pairs.map(([a, b]) => scoreOf(a, b));
    if (scores.some((s) => s < OK)) return;
    // 每一对都是用户标过的搭配才算「按你标的」，否则算估的
    const estimated = !scores.every((s) => s === 1);
    combos.push({ pieces, formality, score: scores.reduce((x, y) => x + y, 0) / scores.length, ids: pieces.map((p) => p.id), key: pieces.reduce((s, p) => s + p.idx, 0), estimated });
  };
  for (const t of by("top"))
    for (const b of by("bottom"))
      for (const s of by("shoe")) {
        // 要外套时只留带外套的一身，保证每天都有一件
        if (wantOuter) for (const o of by("outer")) push([t, b, s, o]);
        else push([t, b, s]);
      }
  for (const d of by("dress"))
    for (const s of by("shoe")) {
      if (wantOuter) for (const o of by("outer")) push([d, s, o]);
      else push([d, s]);
    }
  return combos.sort((a, b) => a.key - b.key);
}

function cmdAudit({ items, warns }, asJson) {
  const partners = partnerMap(items);
  const count = {};
  for (const it of items) count[it.cat] = (count[it.cat] || 0) + 1;
  const rows = items.map((it) => {
    const p = partners.get(it.id) || [];
    const cpw = it.price !== undefined && it.wears !== undefined && it.wears > 0 ? it.price / it.wears : null;
    return { id: it.id, name: it.name, cat: it.cat, formality: it.formality, partners: p.length, estimated: p.filter((x) => x.why.startsWith("按")).length, cpw, seasons: it.seasons };
  });
  const core = rows.filter((r) => ["top", "bottom", "dress", "shoe"].includes(r.cat));
  const orphans = core.filter((r) => r.partners < 2);
  const hubs = rows.filter((r) => r.partners >= 5).sort((a, b) => b.partners - a.partners);

  const colored = items.filter((it) => it.hasColor);
  const neutrals = colored.filter((it) => it.colorInfo.every((c) => c.neutral)).length;
  const hueCount = {};
  for (const it of colored) for (const c of it.colorInfo) if (!c.neutral && c.sat >= 0.15) {
    const fam = c.hue < 15 || c.hue >= 345 ? "红" : c.hue < 45 ? "橙" : c.hue < 70 ? "黄" : c.hue < 165 ? "绿" : c.hue < 255 ? "蓝" : c.hue < 300 ? "紫" : "粉紫";
    hueCount[fam] = (hueCount[fam] || 0) + 1;
  }

  const combos = buildCombos(items, partners, false);
  const gaps = [];
  if (!count.top && !count.dress) gaps.push("没有上装也没有连衣裙，凑不出一身");
  if (count.top && !count.bottom) gaps.push("有上装没有下装");
  if (!count.shoe) gaps.push("没有鞋");
  for (const level of [2, 3, 4]) {
    if (!combos.some((c) => c.formality >= level)) gaps.push(`正式度 ${level} 的场合凑不齐一身（最正式的一身只有 ${combos.length ? Math.max(...combos.map((c) => c.formality)) : 0}）`);
  }
  for (const s of [...new Set(items.flatMap((it) => it.seasons))]) {
    if (combos.some((c) => c.pieces.every((p) => p.seasons.includes(s)))) continue;
    const has = (cat) => items.some((it) => it.cat === cat && it.seasons.includes(s));
    const need = [];
    if (!has("top") && !has("dress")) need.push("上装");
    if (has("top") && !has("bottom")) need.push("下装");
    if (!has("shoe")) need.push("鞋");
    gaps.push(`${SEASON_CN[s] || s}季凑不出一身：${need.length ? "缺" + need.join("、") : "单品都有，但正式度或颜色对不上"}`);
  }
  if (!count.outer) gaps.push("没有外套：温差大的天气和正式场合少一层");
  const cpwRows = rows.filter((r) => r.cpw !== null).sort((a, b) => b.cpw - a.cpw);

  const result = { total: items.length, count, combos: combos.length, estimated: combos.filter((c) => c.estimated).length, rows, orphans, hubs: hubs.map((h) => ({ id: h.id, name: h.name, partners: h.partners })), colors: { known: colored.length, neutralOnly: neutrals, hues: hueCount }, gaps, cpw: cpwRows, warns };
  if (asJson) return result;

  out(`衣橱审计：共 ${items.length} 件（` + Object.entries(count).map(([c, n]) => `${CATS[c].split("（")[0]} ${n}`).join("、") + "）");
  out(`能搭出的穿法：${combos.length} 身${combos.length ? `，其中 ${result.estimated} 身是按规则估的` : ""}`);
  out("");
  out("每件搭得上的件数（不含包和配饰）");
  for (const r of rows) out(`  ${pad(r.name, 16)}${pad(CATS[r.cat].split("（")[0], 6)}正式度 ${r.formality}    ${PAIRS_WITH[r.cat].length ? `搭得上 ${r.partners} 件${r.estimated && r.estimated === r.partners ? "（估的）" : ""}` : "不参与搭配打分"}`);
  out("");
  if (hubs.length) out("中心单品（搭得上 5 件以上）：" + hubs.map((h) => h.name).join("、"));
  out("");
  out(`颜色：写了颜色的 ${colored.length} 件，其中只有中性色的 ${neutrals} 件；有彩色按色族 ` + (Object.keys(hueCount).length ? Object.entries(hueCount).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join("、") : "没有"));
  out("");
  out("搭不上什么的（搭得上不到 2 件）");
  if (!orphans.length) out("  没有。");
  for (const o of orphans) out(`  · ${o.name}：只搭得上 ${o.partners} 件。考虑让它退场，或者补一件能和它搭的基础款。`);
  out("");
  out("缺口");
  if (!gaps.length) out("  没有发现结构性缺口。");
  for (const g of gaps) out(`  · ${g}`);
  out("");
  if (cpwRows.length) {
    out("成本每次穿着（从高到低，越高越不划算；按过去穿过的次数算）");
    for (const r of cpwRows) out(`  ${pad(r.name, 16)}${round(r.cpw)} 元一次`);
    out("");
  }
  if (warns.length) {
    out("需要回头检查的");
    for (const w of warns) out(`  · ${w}`);
  }
  return result;
}

function cmdPlan({ items, warns }, flags, asJson) {
  const days = num(flags.days, "--days", 1, 30);
  const gap = flags["reuse-gap"] === undefined ? 2 : num(flags["reuse-gap"], "--reuse-gap", 0, 30);
  const season = flags.season ? String(flags.season) : null;
  if (season && !SEASONS.includes(season)) fail(`--season 写 ${SEASONS.join(" ")}`);
  const needs = {};
  if (flags.needs) {
    for (const part of String(flags.needs).split(/[,，]/)) {
      const m = /^\s*(\d+)\s*[:：]\s*(\d)\s*$/.exec(part);
      if (!m || Number(m[1]) < 1 || Number(m[1]) > days || Number(m[2]) < 1 || Number(m[2]) > 5) fail('--needs 写成 "3:4,5:5"（天:正式度）');
      needs[Number(m[1])] = Number(m[2]);
    }
  }
  const pool = season ? items.filter((it) => it.seasons.includes(season)) : items;
  const partners = partnerMap(pool);
  const combos = buildCombos(pool, partners, !!flags.outer);
  if (flags.outer && !pool.some((it) => it.cat === "outer")) fail(`--outer 要每天都配外套，但${season ? SEASON_CN[season] + "季的单品里" : "衣橱里"}没有外套（cat 写 outer）`);
  if (!combos.length) fail("这个衣橱凑不出一身完整穿法：至少要有一件上装加一件下装加一双鞋，或一件连衣裙加一双鞋");

  const lastUsed = {};
  const uses = {};
  const plan = [];
  const flagsOut = [];
  const maxF = Math.max(...combos.map((c) => c.formality));
  for (let day = 1; day <= days; day++) {
    const target = needs[day] ?? Math.min(3, maxF);
    let cands = combos.filter((c) => c.formality >= target && c.formality <= target + 1);
    let note = "";
    if (!cands.length) {
      cands = combos.filter((c) => c.formality >= target - 1 && c.formality <= target + 1);
      note = cands.length ? `衣橱里凑不出正式度 ${target}，用正式度 ${cands[0].formality} 的凑` : "";
      flagsOut.push(`第 ${day} 天要正式度 ${target}：${note || "凑不出"}`);
    }
    if (!cands.length) {
      plan.push({ day, need: target, outfit: null });
      continue;
    }
    const fresh = (c) => c.ids.every((id) => lastUsed[id] === undefined || day - lastUsed[id] > gap);
    let poolC = cands.filter(fresh);
    if (!poolC.length) {
      poolC = cands;
      flagsOut.push(`第 ${day} 天：衣橱太小，没法保证同一件隔 ${gap} 天再穿`);
    }
    const rank = (c) => c.score + c.ids.reduce((s, id) => s + (uses[id] ? -0.4 * uses[id] : 0.3), 0);
    poolC.sort((a, b) => rank(b) - rank(a) || a.key - b.key);
    const pick = poolC[0];
    for (const id of pick.ids) {
      lastUsed[id] = day;
      uses[id] = (uses[id] || 0) + 1;
    }
    plan.push({ day, need: target, pieces: pick.pieces.map((p) => ({ id: p.id, name: p.name, cat: p.cat })), formality: pick.formality, score: pick.score, estimated: pick.estimated, note });
  }
  const unused = pool.filter((it) => ["top", "bottom", "dress", "shoe", "outer"].includes(it.cat) && !uses[it.id]).map((it) => it.name);
  const result = { days, gap, season, plan, used: Object.entries(uses).map(([id, n]) => ({ id, name: pool.find((it) => it.id === id).name, times: n })).sort((a, b) => b.times - a.times), unused, flags: flagsOut, warns };
  if (asJson) return result;

  out(`${days} 天的穿法${season ? `（只用${SEASON_CN[season]}季的单品）` : ""}：同一件至少隔 ${gap} 天再穿`);
  out("");
  out(pad("天", 5) + pad("要的正式度", 13) + "穿法");
  for (const p of plan) {
    const text = p.pieces ? p.pieces.map((x) => x.name).join(" + ") : "凑不出";
    out(pad(String(p.day), 5) + pad(String(p.need), 13) + text + (p.pieces ? `    （正式度 ${p.formality}${p.estimated ? "，按规则估的搭配" : "，按你标的搭配"}）` : ""));
  }
  out("");
  out("每件用几次：" + result.used.map((u) => `${u.name} ×${u.times}`).join("，"));
  if (unused.length) out(`没用上的：${unused.join("、")}`);
  out("");
  if (flagsOut.length) {
    out("需要留意的");
    for (const f of flagsOut) out(`  · ${f}`);
  }
  if (warns.length) for (const w of warns) out(`  · ${w}`);
  return result;
}

function cmdCpw(flags, asJson) {
  const price = num(flags.price, "--price", 0, 1e7);
  const years = flags.years === undefined ? 3 : num(flags.years, "--years", 0.5, 30);
  if (flags.wears === undefined) fail("cpw 需要 --wears（预计每年穿几次）");
  const wears = num(flags.wears, "--wears", 0.5, 400);
  const target = flags.target === undefined ? undefined : num(flags.target, "--target", 0.1, 1e6);
  const cpw = price / (wears * years);
  const table = [5, 10, 20, 40].map((w) => ({ wears: w, cpw: price / (w * years) }));
  const need = target !== undefined ? Math.ceil(price / (target * years)) : undefined;
  const result = { price, wears, years, cpw, table, target, need };
  if (asJson) return result;
  out(`成本每次穿着：${round(price)} 元 ÷（每年 ${round(wears)} 次 × ${round(years)} 年）= ${round(cpw)} 元一次`);
  for (const t of table) out(`  每年穿 ${t.wears} 次：${round(t.cpw)} 元一次`);
  if (target !== undefined) out(`  想压到 ${round(target)} 元一次以内，每年至少穿 ${need} 次。`);
  out("  每年能穿几次，按已有的类似单品估，别按想象估。");
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || flags.h || !pos[0]) {
    out(HELP);
    return;
  }
  const json = !!flags.json;
  if (pos[0] === "cpw") {
    const r = cmdCpw(flags, json);
    if (json) out(JSON.stringify(r, null, 2));
    return;
  }
  if (!pos[1]) fail(`${pos[0]} 后面要写衣橱文件的路径\n\n${HELP}`);
  const data = await load(pos[1]);
  const r = pos[0] === "audit" ? cmdAudit(data, json) : pos[0] === "plan" ? cmdPlan(data, flags, json) : null;
  if (!r) fail(`认不出的命令「${pos[0]}」\n\n${HELP}`);
  if (json) out(JSON.stringify(r, null, 2));
}

main();
