#!/usr/bin/env node
// 按尺码表选码：成衣尺寸减身体尺寸得到放松量，对照各类单品的经验放松量挑最合适的码，并说清哪里紧、哪里松、该改哪里。
// 再把吊牌上的号型（160/84A）翻成身体尺寸，看它和实际身材差在哪。
// 零依赖，需要 Node.js 18 及以上。
//
//   node size-fit.mjs pick --type top --chart "S:92,66,94;M:96,70,98;L:100,74,102" --bust 86 --waist 68 --hip 93
//                          [--belly 78] [--stretch] [--ease "4,10"] [--fields bust,waist,hip] [--chart-type garment|body] [--json]
//   node size-fit.mjs pick --type bottom --chart-file 尺码表.json --waist 70 --hip 94
//   node size-fit.mjs tag 160/84A --bust 88 --waist 70 [--height 162] [--sex f|m] [--type top|bottom] [--json]
//   node size-fit.mjs ease-table
//   node size-fit.mjs --help
//
// 尺码表一项写成「码:尺寸」，项与项之间用分号。三个数依次是胸围、腰围、臀围；不是三个数时用 --fields 说明顺序。
// 默认尺码表给的是成衣尺寸（平铺量的）；给的是「适合的净体尺寸」时加 --chart-type body。
// 放松量是梭织单品的经验值，弹性面料加 --stretch，也可以用 --ease 直接指定主尺寸的放松量范围。
// 各品牌的尺码表口径不一，结果以实物试穿为准。

import { readFile } from "node:fs/promises";
import { fail, num, optNum, out, parseArgs, readJson, round, width } from "./lib/cli.mjs";

// 各类单品的经验放松量（厘米）：[最小, 最大]。梭织、里面不套厚衣服的口径。
const EASE = {
  top: { label: "上衣、衬衫、针织衫", primary: "bust", bust: [4, 10], waist: [6, 14], hip: [6, 14] },
  bottom: { label: "长裤、短裤", primary: "waist", waist: [0.5, 2.5], hip: [4, 10] },
  skirt: { label: "半裙", primary: "hip", waist: [0.5, 2.5], hip: [4, 10] },
  dress: { label: "连衣裙", primary: "bust", bust: [4, 8], waist: [4, 10], hip: [6, 12] },
  outer: { label: "西装外套、大衣（里面要穿衣服）", primary: "bust", bust: [10, 18], waist: [12, 22], hip: [10, 20] },
};
const FIELDS = ["bust", "waist", "hip"];
const FIELD_CN = { bust: "胸围", waist: "腰围", hip: "臀围", belly: "腹围" };
const STRETCH = 3; // 弹性面料的放松量整体往小挪这么多

// 号型里的体型代号按胸腰差分档（厘米）。分档范围按通行教材，未核验标准原文。
const BODY_CODE = {
  f: { Y: [19, 24], A: [14, 18], B: [9, 13], C: [4, 8] },
  m: { Y: [17, 22], A: [12, 16], B: [7, 11], C: [2, 6] },
};
const CODE_CN = { Y: "偏瘦", A: "正常", B: "偏胖", C: "胖" };

const HELP = `按尺码表选码

  node size-fit.mjs pick --type top --chart "S:92,66,94;M:96,70,98;L:100,74,102" --bust 86 --waist 68 --hip 93
                        [--belly 78] [--stretch] [--ease "4,10"] [--fields bust,waist,hip] [--chart-type garment|body]
  node size-fit.mjs pick --type bottom --chart-file 尺码表.json --waist 70 --hip 94
  node size-fit.mjs tag 160/84A --bust 88 --waist 70 [--height 162] [--sex f|m] [--type top|bottom]
  node size-fit.mjs ease-table
  node size-fit.mjs --help

  --type        top 上衣 | bottom 长裤短裤 | skirt 半裙 | dress 连衣裙 | outer 西装外套、大衣
  --chart       尺码表：「码:尺寸」，项之间用分号；三个数依次是胸围、腰围、臀围
  --chart-file  尺码表的 JSON 文件：[{ "size": "S", "bust": 92, "waist": 66, "hip": 94 }, …]
  --fields      尺码表里的数不是三个时，说明顺序，如 waist,hip
  --chart-type  garment（默认）成衣尺寸 | body 适合的净体尺寸
  --bust --waist --hip --belly   身体的净体尺寸（厘米）
  --stretch     弹性面料：放松量范围整体往小挪 ${STRETCH} 厘米
  --ease        自己指定主尺寸的放松量范围，如 "4,10"
  加 --json 输出 JSON。`;

const pad = (s, n) => s + " ".repeat(Math.max(1, n - width(String(s))));
const sexOf = (v) => (["m", "male", "男"].includes(String(v)) ? "m" : ["f", "female", "女"].includes(String(v)) ? "f" : null);

function easeTable() {
  out("经验放松量（厘米，梭织，成衣尺寸减净体尺寸）");
  for (const [type, e] of Object.entries(EASE)) {
    out(`${type.padEnd(8)}${e.label}`);
    for (const f of FIELDS) if (e[f]) out(`         ${FIELD_CN[f]} ${e[f][0]} 到 ${e[f][1]}${f === e.primary ? "（主尺寸）" : ""}`);
  }
  out(`弹性面料把范围整体往小挪 ${STRETCH} 厘米。都是经验值，用 --ease 可以覆盖。`);
}

// 一个数或一个范围 "84-88"
function rangeOf(s, where) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:[-~到]\s*(\d+(?:\.\d+)?))?\s*$/.exec(s);
  if (!m) fail(`${where} 里的「${s}」不是数字`);
  return [Number(m[1]), m[2] !== undefined ? Number(m[2]) : Number(m[1])];
}

function parseChart(str, fields, where) {
  const rows = [];
  for (const part of String(str).split(/;|；|\|/)) {
    const p = part.trim();
    if (!p) continue;
    const m = /^([^:：]+)[:：](.+)$/.exec(p);
    if (!m) fail(`${where} 的一项要写成「码:尺寸」，收到「${p}」`);
    const nums = m[2].split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (nums.length !== fields.length) fail(`${where} 的「${p}」有 ${nums.length} 个数，--fields 写了 ${fields.length} 个（${fields.join(",")}）`);
    const row = { size: m[1].trim() };
    fields.forEach((f, i) => (row[f] = rangeOf(nums[i], where)));
    rows.push(row);
  }
  if (!rows.length) fail(`${where} 是空的`);
  return rows;
}

async function cmdPick({ flags }) {
  const type = flags.type === undefined ? "top" : String(flags.type);
  if (!EASE[type]) fail(`--type 写 ${Object.keys(EASE).join(" | ")}`);
  const bodyType = flags["chart-type"] === "body";
  const body = { bust: optNum(flags.bust, "bust", 50, 200), waist: optNum(flags.waist, "waist", 35, 200), belly: optNum(flags.belly, "belly", 40, 220), hip: optNum(flags.hip, "hip", 50, 220) };
  if (Object.values(body).every((v) => v === undefined)) fail("pick 需要至少一个身体尺寸：--bust --waist --hip");

  // 尺码表
  let rows;
  let fields;
  if (flags["chart-file"]) {
    const data = await readJson(String(flags["chart-file"]), { readFile });
    const list = Array.isArray(data) ? data : data.sizes || data.rows;
    if (!Array.isArray(list) || !list.length) fail("尺码表文件要是一个数组，或带 sizes 数组的对象");
    fields = flags.fields ? String(flags.fields).split(/[,，]/).map((s) => s.trim()) : FIELDS.filter((f) => list.some((r) => r[f] !== undefined));
    rows = list.map((r) => {
      if (r.size === undefined && r.name === undefined) fail("尺码表的每一项要有 size");
      const row = { size: String(r.size ?? r.name) };
      for (const f of fields) row[f] = r[f] === undefined ? null : rangeOf(String(r[f]), "尺码表文件");
      return row;
    });
  } else {
    if (!flags.chart) fail("pick 需要 --chart 或 --chart-file");
    if (flags.fields) fields = String(flags.fields).split(/[,，]/).map((s) => s.trim());
    else {
      const first = String(flags.chart).split(/;|；|\|/)[0];
      const count = (first.split(/[:：]/)[1] || "").split(/[,，]/).filter((s) => s.trim()).length;
      fields = count === 3 ? [...FIELDS] : count === 1 ? [EASE[type].primary] : count === 2 && (type === "bottom" || type === "skirt") ? ["waist", "hip"] : null;
      if (!fields) fail("尺码表里的数不是三个，用 --fields 说明顺序，如 --fields bust,length");
    }
    for (const f of fields) if (!FIELDS.includes(f)) fail(`--fields 只支持 ${FIELDS.join(",")}，收到「${f}」`);
    rows = parseChart(flags.chart, fields, "--chart");
  }

  // 放松量范围
  const ease = {};
  for (const f of FIELDS) if (EASE[type][f]) ease[f] = [...EASE[type][f]];
  if (flags.stretch) for (const f of FIELDS) if (ease[f]) ease[f] = [Math.max(-2, ease[f][0] - STRETCH), ease[f][1] - STRETCH];
  if (flags.ease) {
    const [lo, hi] = String(flags.ease).split(/[,，]/).map((s) => Number(s.trim()));
    if (!(lo < hi)) fail('--ease 写成 "最小,最大"');
    ease[EASE[type].primary] = [lo, hi];
  }
  if (bodyType) for (const f of FIELDS) if (ease[f]) ease[f] = [0, 0];

  // 逐码打分
  const primary = EASE[type].primary;
  const scored = rows.map((r) => {
    const detail = {};
    let penalty = 0;
    const problems = [];
    for (const f of fields) {
      if (body[f] === undefined || r[f] === null) continue;
      const [lo, hi] = bodyType ? r[f] : [r[f][0] - body[f], r[f][1] - body[f]];
      const e = (lo + hi) / 2;
      const [min, max] = ease[f] || [0, 0];
      let verdict;
      let p;
      if (bodyType) {
        verdict = body[f] >= lo - 0.01 && body[f] <= hi + 0.01 ? "合适" : body[f] < lo ? "松" : "紧";
        p = verdict === "合适" ? 0 : Math.min(Math.abs(body[f] - lo), Math.abs(body[f] - hi));
      } else if (e < min) {
        verdict = `紧 ${round(min - e)}`;
        p = (min - e) * 2;
      } else if (e > max) {
        verdict = `松 ${round(e - max)}`;
        p = (e - max) * 1;
      } else {
        verdict = "合适";
        p = Math.abs(e - (min + max) / 2) * 0.01;
      }
      detail[f] = { ease: e, verdict };
      penalty += p;
      if (p > 0.05) problems.push(`${FIELD_CN[f]}${verdict}`);
    }
    return { size: r.size, detail, penalty, problems, key: r[primary] ? (r[primary][0] + r[primary][1]) / 2 : undefined };
  });
  if (!scored.some((s) => Object.keys(s.detail).length)) fail("尺码表和身体尺寸没有对得上的项：检查 --fields 和给的尺寸");

  const best = scored.reduce((a, b) => (b.penalty < a.penalty ? b : a));
  const order = scored.filter((s) => s.key !== undefined).sort((a, b) => a.key - b.key);
  const at = order.indexOf(best);
  const smaller = at > 0 ? order[at - 1] : null;
  const bigger = at >= 0 && at < order.length - 1 ? order[at + 1] : null;
  const isTight = (v) => /^(紧)/.test(v);
  const isLoose = (v) => /^(松)/.test(v);
  const d = best.detail;
  const tight = fields.filter((f) => d[f] && isTight(d[f].verdict));
  const loose = fields.filter((f) => d[f] && isLoose(d[f].verdict));
  const tightOf = (s) => fields.filter((f) => s.detail[f] && isTight(s.detail[f].verdict)).map((f) => FIELD_CN[f]);
  const names = (list) => list.map((f) => FIELD_CN[f]).join("、");

  const advice = [];
  if (!tight.length && !loose.length) advice.push("这个码各个尺寸都在参考范围内。");
  else if (tight.length && loose.length) {
    const fix = "上衣、外套看肩线，肩线必须合适；腰身、裙腰、裤腰改小便宜，胸围和臀围改小贵。";
    advice.push(bigger ? `${names(tight)}紧而${names(loose)}松：按紧的部位选大一码（${bigger.size}），再把松的部位改小。${fix}` : `${names(tight)}紧而${names(loose)}松，上面没有更大的码：只能选 ${best.size}，${names(tight)}改不了就算合身，把${names(loose)}改小。${fix}`);
  }
  else if (tight.length) advice.push(`${names(tight)}紧：${bigger ? `选大一码（${bigger.size}）` : "没有更大的码了，换款或选弹性面料"}。`);
  else if (smaller && tightOf(smaller).length) advice.push(`${names(loose)}偏松，但小一码（${smaller.size}）会在${tightOf(smaller).join("、")}紧：选 ${best.size}，把${names(loose)}改小，或者接受这里宽松。`);
  else advice.push(`${names(loose)}偏松：${smaller ? `选小一码（${smaller.size}）` : "没有更小的码了"}。`);
  if (body.belly !== undefined && (type === "bottom" || type === "skirt" || type === "dress")) advice.push(`腹围 ${round(body.belly)}：中腰、低腰的下装腰头会卡在腹部，腰围那一项按 ${round(Math.max(body.waist ?? 0, body.belly))} 选。`);

  const result = { type, body, bodyType, stretch: !!flags.stretch, ease, rows: scored, best: best.size, advice };
  if (flags.json) return result;

  const e = EASE[type];
  out(`选码：${e.label}（${type}），${bodyType ? "尺码表是适合的净体尺寸" : "尺码表是成衣尺寸"}`);
  out("身体：" + Object.entries(body).filter(([, v]) => v !== undefined).map(([k, v]) => `${FIELD_CN[k]} ${round(v)}`).join("    "));
  if (!bodyType) out(`${flags.stretch ? "弹性面料，" : ""}放松量参考（经验值）：` + fields.filter((f) => ease[f]).map((f) => `${FIELD_CN[f]} ${round(ease[f][0])} 到 ${round(ease[f][1])}`).join("，"));
  out("");
  out(pad("码", 8) + fields.map((f) => pad(`${FIELD_CN[f]}${bodyType ? "" : "放松量"}`, 16)).join("") + "判定");
  for (const s of scored) {
    const cells = fields.map((f) => (s.detail[f] ? pad(bodyType ? s.detail[f].verdict : `${round(s.detail[f].ease)} ${s.detail[f].verdict}`, 16) : pad("—", 16)));
    out(pad(s.size, 8) + cells.join("") + (s.problems.length ? s.problems.join("；") : "都合适"));
  }
  out("");
  out(`→ 推荐 ${best.size}：` + fields.filter((f) => d[f]).map((f) => `${FIELD_CN[f]}${bodyType ? d[f].verdict : `放松量 ${round(d[f].ease)}（${d[f].verdict}）`}`).join("，"));
  for (const a of advice) out(`  ${a}`);
  const near = scored.filter((s) => s.size !== best.size && Math.abs(s.penalty - best.penalty) < 1.5);
  if (near.length) out(`  ${near.map((s) => s.size).join("、")} 的分数也接近：想要活动度选大的，想要利落选小的。`);
  out("  结果按尺码表算，各品牌口径不一，以试穿为准。试穿时做三件事：抬手、坐下、下蹲。");
  return result;
}

function cmdTag({ flags, pos }) {
  const m = /^\s*(\d{2,3})\s*\/\s*(\d{2,3})\s*([YABC])\s*$/i.exec(pos[1] || "");
  if (!m) fail(`号型要写成「160/84A」，收到「${pos[1] || ""}」`);
  const hao = Number(m[1]);
  const xing = Number(m[2]);
  const code = m[3].toUpperCase();
  const sex = sexOf(flags.sex);
  const type = flags.type === "bottom" ? "bottom" : "top";
  const bust = optNum(flags.bust, "bust", 50, 200);
  const waist = optNum(flags.waist, "waist", 35, 200);
  const height = optNum(flags.height, "height", 100, 250);
  const result = { tag: `${hao}/${xing}${code}`, hao, xing, code, type };
  if (!sex) fail("tag 需要 --sex f 或 m（男女的体型代号分档不同）");

  const means = type === "bottom" ? `下装：号 ${hao} 是身高，型 ${xing} 是净腰围` : `上装：号 ${hao} 是身高，型 ${xing} 是净胸围`;
  const range = BODY_CODE[sex][code];
  const lines = [`号型 ${hao}/${xing}${code}：${means}；代号 ${code} 是${CODE_CN[code]}体型，胸腰差 ${range[0]} 到 ${range[1]} 厘米。`];
  if (height) lines.push(`你的身高 ${round(height)}：号 ${hao} 一档管 5 厘米，${Math.abs(height - hao) <= 2.5 ? "在这个号的范围内" : `差 ${round(Math.abs(height - hao))} 厘米，${height > hao ? "衣长、袖长、裤长可能偏短" : "衣长、袖长、裤长可能偏长"}`}`);
  if (bust !== undefined && waist !== undefined) {
    const diff = bust - waist;
    const mine = Object.entries(BODY_CODE[sex]).find(([, r]) => diff >= r[0] && diff <= r[1]);
    const yourCode = mine ? mine[0] : diff > BODY_CODE[sex].Y[1] ? "比 Y 还瘦" : "比 C 还胖";
    lines.push(`你的胸腰差 ${round(diff)} 厘米，按分档属于 ${yourCode} 体型。`);
    if (mine && mine[0] === code) lines.push("和这件的代号一致：同一个号型下，版型大体对得上。");
    else {
      // 这件衣服按它的代号做的腰围
      const theirWaist = [xing - range[1], xing - range[0]];
      if (type === "top") lines.push(`这件是 ${code}，腰围大约在 ${theirWaist[0]} 到 ${theirWaist[1]} 厘米，你的腰围 ${round(waist)}：${waist < theirWaist[0] ? `会松 ${round(theirWaist[0] - waist)} 到 ${round(theirWaist[1] - waist)} 厘米，腰身可以改小，或者选收腰的版型` : waist > theirWaist[1] ? `会紧 ${round(waist - theirWaist[1])} 到 ${round(waist - theirWaist[0])} 厘米，选大一码再改胸肩，或者换弹性面料` : "在它的范围内"}`);
      else {
        lines.push(`下装的型 ${xing} 是净腰围，你的腰围 ${round(waist)}：${waist > xing ? `紧 ${round(waist - xing)} 厘米，选大一号腰围` : waist < xing - 2 ? `松 ${round(xing - waist)} 厘米，腰头可以改小或系腰带` : "合适"}`);
      }
    }
    result.diff = diff;
    result.yourCode = yourCode;
  }
  if (flags.json) {
    out(JSON.stringify({ ...result, sex, lines }, null, 2));
    return;
  }
  for (const l of lines) out(l);
  out("号型规则来自 GB/T 1335（男、女装 2008 版现行，2026-12-13 在国家标准全文公开系统核对）；代号分档范围按通行教材，未核验标准原文。");
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || flags.h || !pos[0]) {
    out(HELP);
    return;
  }
  if (pos[0] === "pick") {
    const r = await cmdPick({ flags });
    if (r && flags.json) out(JSON.stringify(r, null, 2));
  } else if (pos[0] === "tag") cmdTag({ flags, pos });
  else if (pos[0] === "ease-table") easeTable();
  else fail(`认不出的命令「${pos[0]}」\n\n${HELP}`);
}

main();
