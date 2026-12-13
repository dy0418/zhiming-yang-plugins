#!/usr/bin/env node
// 穿搭用的颜色工具：一个颜色的属性和叫法、配色关系、一身颜色的搭配体检、个人明度对比、季型参考色盘。
// 零依赖，需要 Node.js 18 及以上。
// 脚本算的是颜色的数值属性；谁穿了气色好，最后由人和自然光下的试色决定。
//
//   node color-tools.mjs info <颜色> [<颜色> …]
//   node color-tools.mjs harmony <颜色>
//   node color-tools.mjs outfit <颜色> [<颜色> …] [--season <季型>] [--names <名1,名2,…>]
//   node color-tools.mjs contrast --hair <颜色> --skin <颜色> [--eyes <颜色>]
//   node color-tools.mjs palette [<季型>]
//   node color-tools.mjs --help
//
// 颜色写 #RRGGBB，或色名表里的中文名（藏青、驼色、雾霾蓝、黑色、纯白）。
// 季型写 浅春型、暖春型、亮春型、浅夏型、冷夏型、柔夏型、柔秋型、暖秋型、深秋型、深冬型、冷冬型、亮冬型。
// 加 --json 输出 JSON。

import { chroma, contrastRatio, deltaE2000, harmonies, nearestName, parseHex, rgbToHsl, rgbToLab, temperature, toneOf } from "./lib/color.mjs";
import { COLOR_NAMES } from "./lib/color-names.mjs";
import { SEASONS, PALETTES } from "./lib/palette.mjs";
import { colorOf, fail, out, parseArgs, round, width } from "./lib/cli.mjs";

// 加 --json 时不打印说明文字，只输出 JSON
let buffer = null;
const say = (s = "") => {
  if (buffer) buffer.push(s);
  else out(s);
};

// 色盘预先换算成 Lab
const LABS = {};
for (const s of SEASONS) LABS[s.id] = PALETTES[s.id].map(([name, hex]) => ({ name, hex, lab: rgbToLab(parseHex(hex)) }));

const NEUTRAL_GROUPS = ["中性", "冷调中性", "暖调中性"];
const IN_PALLETTE = 10; // 到参考色盘里最近颜色的色差，不超过它算在色盘内
const NEAR_PALLETTE = 18; // 不超过它算接近

const HELP = `穿搭用的颜色工具

  node color-tools.mjs info <颜色> [<颜色> …]                 一个颜色的属性、叫法、按色调最接近的季型
  node color-tools.mjs harmony <颜色>                        五种配色关系的色组
  node color-tools.mjs outfit <颜色> [<颜色> …]              一身颜色的搭配体检
                                  [--season <季型>]          对照季型参考色盘，给出不在色盘内的颜色的替代色
                                  [--names <名1,名2,…>]     给每块颜色起名，如 大衣,内搭,裤子,鞋
  node color-tools.mjs contrast --hair <颜色> --skin <颜色>  头发和皮肤的明度差（个人对比度）
  node color-tools.mjs palette [<季型>]                      打印一个或全部季型的参考色盘
  node color-tools.mjs --help

颜色：#RRGGBB，或色名表里的中文名（藏青、驼色、雾霾蓝、黑色、纯白）。
outfit 的颜色按「贴脸 → 外层 → 下装 → 鞋包」的顺序写，脚本按这个顺序看相邻两块的关系。
加 --json 输出 JSON。`;

function seasonOf(value) {
  const raw = value === true ? "" : String(value).trim();
  const key = raw.toLowerCase().replace(/\s+/g, "");
  const hit =
    SEASONS.find((s) => s.id === key || s.name === raw || s.en.toLowerCase().replace(/\s+/g, "") === key) ||
    (raw.length >= 2 ? SEASONS.find((s) => s.name.includes(raw) || s.id.startsWith(key)) : undefined);
  if (!hit) fail(`认不出季型「${raw}」，可选：${SEASONS.map((s) => s.name).join("、")}`);
  return hit;
}

// 离哪些季型的参考色盘最近，由近到远。same 记录明度相近（Lab 明度差不超过 25）的颜色里最近的一个，用来找替代色。
function seasonRank(hex) {
  const lab = rgbToLab(parseHex(hex));
  const rank = SEASONS.map((s) => {
    let best = null;
    let same = null;
    for (const sw of LABS[s.id]) {
      const d = deltaE2000(lab, sw.lab);
      if (!best || d < best.d) best = { d, name: sw.name, hex: sw.hex };
      if (Math.abs(sw.lab.L - lab.L) <= 25 && (!same || d < same.d)) same = { d, name: sw.name, hex: sw.hex };
    }
    return { id: s.id, name: s.name, d: best.d, swatch: best.name, swatchHex: best.hex, same };
  });
  return rank.sort((a, b) => a.d - b.d);
}

function describe(input) {
  const hex = colorOf(input);
  const rgb = parseHex(hex);
  const hsl = rgbToHsl(rgb);
  const lab = rgbToLab(rgb);
  const tone = toneOf(hex);
  const near = nearestName(hex, COLOR_NAMES);
  const rank = seasonRank(hex);
  // 和第一名并列（色差相差不到 1）的季型一起列出
  const tied = rank.filter((r) => r.d - rank[0].d < 1).map((r) => r.name).join("、");
  return {
    hex,
    input: String(input),
    hsl: { h: Math.round(hsl.h), s: Math.round(hsl.s * 100), l: Math.round(hsl.l * 100) },
    lab: { L: lab.L, a: lab.a, b: lab.b },
    C: tone.C,
    value: tone.value,
    clarity: tone.clarity,
    temp: temperature(hex),
    name: near.name,
    nameHex: near.hex,
    nameD: near.d,
    group: near.group,
    neutral: NEUTRAL_GROUPS.includes(near.group) && near.d <= 14,
    nearestSeason: tied,
    seasons: rank.slice(0, 3).map((r) => ({ name: r.name, d: r.d, swatch: r.swatch })),
  };
}

// 两个色相的关系
function hueRelation(h1, h2) {
  const d = Math.abs(h1 - h2);
  const dd = Math.min(d, 360 - d);
  if (dd <= 15) return "同色";
  if (dd <= 45) return "邻近";
  if (dd <= 99) return "对比";
  if (dd <= 140) return "三角";
  if (dd <= 169) return "分裂互补";
  return "互补";
}

const colorsOf = (list) => list.map(describe);
const pad = (s, n) => s + " ".repeat(Math.max(1, n - width(s)));

function cmdInfo(list) {
  const items = colorsOf(list);
  for (const d of items) {
    say(`${d.hex}  ${d.name}${d.nameD > 12 ? "（最接近的叫法，实物有出入）" : ""}`);
    say(`  HSL ${d.hsl.h}° ${d.hsl.s}% ${d.hsl.l}%    Lab L ${round(d.lab.L)} a ${round(d.lab.a)} b ${round(d.lab.b)}    彩度 ${round(d.C)}`);
    say(`  明度 ${d.value} · 清浊 ${d.clarity} · 冷暖 ${d.temp}    色族 ${d.group}`);
    say(`  按色调最接近的季型：${d.seasons.map((s) => `${s.name}（色差 ${round(s.d)}）`).join("，")}`);
    say("");
  }
  return items;
}

function cmdHarmony(value) {
  const hex = colorOf(value);
  const h = harmonies(hex);
  const labels = {
    monochromatic: "单色：同一色相的深浅变化，最稳",
    analogous: "邻近：色相差 15 到 30 度，柔和",
    complementary: "互补：色相环对面，对色已降饱和，面积控制在 10 到 20%",
    "split-complementary": "分裂互补：对面的两侧，比互补柔和",
    triadic: "三角：三等分，最活泼，一次只用一个小面积",
  };
  const result = { base: hex, harmonies: {} };
  for (const [key, list] of Object.entries(h)) {
    say(labels[key]);
    const named = list.map((c) => {
      const n = nearestName(c, COLOR_NAMES);
      return { hex: c, name: n.name };
    });
    named.forEach((c, i) => say(`  ${pad(`${i + 1}. ${c.name}`, 16)}${c.hex}`));
    result.harmonies[key] = named;
    say("");
  }
  return result;
}

function cmdOutfit(list, { flags }) {
  if (list.length > 6) fail("一身最多写 6 块颜色");
  const items = colorsOf(list);
  const names = flags.names ? String(flags.names).split(/[,，]/).map((s) => s.trim()) : [];
  if (names.length && names.length !== items.length) fail(`--names 给了 ${names.length} 个名字，颜色有 ${items.length} 个`);
  items.forEach((it, i) => (it.label = names[i] || `第 ${i + 1} 块`));

  const chromatic = items.filter((it) => !it.neutral);
  const relations = [];
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      if (items[i].hsl.s < 15 || items[j].hsl.s < 15) continue;
      relations.push({ pair: [items[i].label, items[j].label], relation: hueRelation(items[i].hsl.h, items[j].hsl.h) });
    }
  const lValues = items.map((it) => it.lab.L);
  const range = Math.max(...lValues) - Math.min(...lValues);
  const adjacency = items.slice(1).map((it, i) => ({ pair: [items[i].label, it.label], d: Math.abs(it.lab.L - items[i].lab.L), contrast: contrastRatio(parseHex(items[i].hex), parseHex(it.hex)) }));

  const notes = [];
  if (chromatic.length > 3) notes.push(`有彩色有 ${chromatic.length} 种，超过三种。去掉一种，或者把其中一种换成中性色。`);
  if (chromatic.length >= 2) {
    const clear = chromatic.some((c) => c.clarity === "清");
    const soft = chromatic.some((c) => c.clarity === "浊");
    if (clear && soft) notes.push("有彩色里既有鲜亮的清色，又有灰调的浊色，风格会打架。留一种，或把另一种换小面积。");
  }
  if (items.length >= 2 && range < 12) notes.push(`几块颜色的明度挤在一起（最浅和最深只差 ${round(range)}）。整体会平，加一块明显更浅或更深的。`);
  if (items.length >= 2) {
    const face = adjacency[0];
    if (face.d >= 45) notes.push(`贴脸的两块（${face.pair[0]}、${face.pair[1]}）明度差 ${round(face.d)}，对比很强。长相对比度高的人压得住；对比度低的人会被人比下去，把其中一块换成中间明度。`);
    else if (face.d < 8) notes.push(`贴脸的两块（${face.pair[0]}、${face.pair[1]}）明度差只有 ${round(face.d)}，会连成一块。想显高就这样穿；想要层次就把其中一块换浅或换深。`);
    for (const a of adjacency.slice(1)) if (a.d < 8) notes.push(`${a.pair[0]}和${a.pair[1]}的明度差只有 ${round(a.d)}，会连成一块。想显高就这样穿；想要层次就把其中一块换浅或换深。`);
  }
  if (items.length === 1) notes.push("只给了一块颜色，看不出搭配关系。");

  let season = null;
  if (flags.season) {
    season = seasonOf(flags.season);
    for (const it of items) {
      const r = seasonRank(it.hex).find((x) => x.id === season.id);
      it.palette = {
        d: r.d,
        status: r.d <= IN_PALLETTE ? "在色盘内" : r.d <= NEAR_PALLETTE ? "接近" : "不在色盘内",
        swatch: r.swatch,
        swatchHex: r.swatchHex,
        // 替代色：明度相近的参考色里最近的一个；差得太远就当没有
        sub: r.same && r.same.d <= 26 ? r.same : null,
      };
    }
  }

  say("这一身的颜色（按贴脸 → 外层 → 下装 → 鞋包的顺序）");
  for (const it of items) say(`  ${pad(it.label, 10)}${pad(it.hex, 9)}${pad(it.name, 10)}明度 ${it.value} · 清浊 ${it.clarity} · 冷暖 ${it.temp}    ${it.neutral ? "中性色" : "有彩色"}`);
  say("");
  say(`有彩色 ${chromatic.length} 种，中性色 ${items.length - chromatic.length} 块`);
  if (relations.length) say("色相关系：" + relations.map((r) => `${r.pair[0]}–${r.pair[1]} ${r.relation}`).join("；"));
  if (items.length >= 2) {
    const lightest = items.reduce((a, b) => (a.lab.L > b.lab.L ? a : b));
    const darkest = items.reduce((a, b) => (a.lab.L < b.lab.L ? a : b));
    say(`明度：最浅 ${lightest.label} ${lightest.name}（L ${round(lightest.lab.L)}），最深 ${darkest.label} ${darkest.name}（L ${round(darkest.lab.L)}），跨度 ${round(range)}`);
    if (adjacency.length) say("相邻两块的明度差：" + adjacency.map((a) => `${a.pair[0]}–${a.pair[1]} ${round(a.d)}`).join("；"));
  }
  say("");
  say("体检：");
  if (!notes.length) say("  没有发现色彩结构上的问题。");
  for (const n of notes) say(`  · ${n}`);
  if (season) {
    say("");
    say(`对照${season.name}（${season.words}）的参考色盘：`);
    for (const it of items) {
      if (it.palette.status === "不在色盘内") {
        const sub = it.palette.sub;
        say(
          sub
            ? `  ${pad(it.label, 10)}${it.name} ${it.hex} 不在色盘内。替代色：${sub.name} ${sub.hex}（色差 ${round(sub.d)}）。贴脸的尽量换成替代色，${it.name}可以放到包、鞋、腰带。`
            : `  ${pad(it.label, 10)}${it.name} ${it.hex} 不在色盘内，色盘里也没有明度相近的替代色。换成${season.name}的中性色或强调色，${it.name}想留就放到包、鞋、腰带。`
        );
      } else say(`  ${pad(it.label, 10)}${it.name} ${it.hex} ${it.palette.status}（最近的是 ${it.palette.swatch}，色差 ${round(it.palette.d)}）`);
    }
    say("  色盘是按色调归纳的参考，不是鉴定结论；拿不准的，用实物在自然光下贴脸试。");
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  const clean = {
    items: items.map((it) => ({ ...it, lab: { L: r2(it.lab.L), a: r2(it.lab.a), b: r2(it.lab.b) }, C: r2(it.C), seasons: it.seasons.map((s) => ({ ...s, d: r2(s.d) })), palette: it.palette ? { ...it.palette, d: r2(it.palette.d), sub: it.palette.sub ? { ...it.palette.sub, d: r2(it.palette.sub.d) } : null } : null })),
    chromatic: chromatic.length,
    relations,
    range: r2(range),
    adjacency: adjacency.map((a) => ({ ...a, d: r2(a.d), contrast: r2(a.contrast) })),
    notes,
    season: season ? { id: season.id, name: season.name } : null,
  };
  return clean;
}

function cmdContrast({ flags }) {
  if (flags.hair === undefined || flags.skin === undefined) fail("需要 --hair <颜色> --skin <颜色>");
  const hair = describe(flags.hair);
  const skin = describe(flags.skin);
  const eyes = flags.eyes ? describe(flags.eyes) : null;
  const dL = Math.abs(hair.lab.L - skin.lab.L);
  const level = dL >= 45 ? "高" : dL >= 30 ? "中" : "低";
  const advice = {
    高: "强对比压得住：黑配白、深色配亮色。全身一个明度反而显得人没精神。",
    中: "一深一浅最稳。强对比能穿，但更靠配饰和妆发托住。",
    低: "同明度的柔和过渡更协调（深配中深、浅配中浅）。强对比会盖过本人，对比留给发色和小面积配饰。",
  }[level];
  say(`头发 ${hair.hex} ${hair.name}（L ${round(hair.lab.L)}）    皮肤 ${skin.hex} ${skin.name}（L ${round(skin.lab.L)}）`);
  if (eyes) say(`眼睛 ${eyes.hex} ${eyes.name}（L ${round(eyes.lab.L)}）`);
  say(`头发和皮肤的明度差 ${round(dL)} → 个人对比度：${level}`);
  say(`  ${advice}`);
  say("  界值：45 以上高，30 到 45 中，30 以下低（本插件的经验值）。");
  say("  颜色取自照片时，先确认照片没有偏色：旁边放一张白纸拍，白色仍是白色才可用。");
  return { hair, skin, eyes, dL, level, advice };
}

function cmdPalette(value) {
  const list = value ? [seasonOf(value)] : SEASONS;
  const result = {};
  for (const s of list) {
    say(`${s.name} ${s.en} — ${s.words}    金属：${s.metal.join("、")}    慎用：${s.avoid}`);
    const swatches = PALETTES[s.id];
    for (let i = 0; i < swatches.length; i += 4) {
      say("  " + swatches.slice(i, i + 4).map(([name, hex]) => pad(`${name} ${hex}`, 22)).join("").trimEnd());
    }
    say("");
    result[s.id] = { name: s.name, en: s.en, words: s.words, metal: s.metal, swatches: PALETTES[s.id].map(([name, hex]) => ({ name, hex })) };
  }
  if (!value) say("色盘是按色调归纳的参考色，不是哪家机构的原版色卡。");
  return result;
}

function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || flags.h || (!pos[0] && !flags.season && Object.keys(flags).every((k) => k === "json"))) {
    say(HELP);
    return;
  }
  const json = !!flags.json;
  if (json) buffer = [];
  let result;
  if (pos[0] === "info") {
    if (pos.length < 2) fail("info 后面至少写一个颜色");
    result = cmdInfo(pos.slice(1));
  } else if (pos[0] === "harmony") {
    if (!pos[1]) fail("harmony 后面要写一个颜色");
    result = cmdHarmony(pos[1]);
  } else if (pos[0] === "outfit") {
    if (pos.length < 2) fail("outfit 后面至少写一个颜色");
    result = cmdOutfit(pos.slice(1), { flags });
  } else if (pos[0] === "contrast") result = cmdContrast({ flags });
  else if (pos[0] === "palette") result = cmdPalette(pos[1]);
  else fail(`认不出的命令「${pos[0] || ""}」\n\n${HELP}`);
  if (json) {
    buffer = null;
    out(JSON.stringify(result, null, 2));
  }
}

main();
