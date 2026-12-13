#!/usr/bin/env node
// 形象手册：把一份形象方案（JSON）排成一张能在手机上打开、能勾选的网页。
// 输出是单个 HTML 文件：样式、脚本都写在里面，离线可用，可以直接打印。
// 色块用方案里的颜色画；勾选状态只存在打开它的那台设备的浏览器里，方案改了勾选自动清零。
// 零依赖，需要 Node.js 18 及以上。
//
//   node build-style-card.mjs <方案.json> [-o <输出.html>]
//
// 不写 -o 时输出到方案旁边：<名字>.json → <名字>-style-card.html（名字以 -style-plan 结尾时换成 -style-card.html）。
// 结尾会列出需要回头检查的事：缺色、慎用色没写替代色、公式没有层次、购买清单没写试穿查什么、认不出的字段（会猜你想写的是哪个）。

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { luminance, normalizeHex, parseHex } from "./lib/color.mjs";
import { fail, out, parseArgs } from "./lib/cli.mjs";

const FONT = "-apple-system,'PingFang SC','Microsoft YaHei','Noto Sans CJK SC','Segoe UI',sans-serif";
const INVALID = "#d9d4ca"; // 色值写错时的底色

// 出门十查，和 SKILL.md、references/method.md 一致
const TEN = [
  ["腰线", "分割线落在最细的地方了吗？上衣塞没塞、腰带系没系"],
  ["对比", "松紧、长短、繁简，至少有一组对比吗"],
  ["颜色", "有彩色不超过三种？有一块中性色压阵"],
  ["明度", "有深有浅，还是糊成一片"],
  ["贴脸", "贴脸的那块颜色，是气色好的那个颜色吗"],
  ["收尾", "裤脚和鞋：裤长堆没堆、鞋头形状和裤腿配不配"],
  ["露肤", "只强调一处吗"],
  ["配饰", "包和首饰的量感和你搭吗？金属色统一吗"],
  ["面料", "挺括的和柔垂的混搭，是故意的吗"],
  ["场合", "能坐下、抬手、走动吗？温度合适吗"],
];

const KNOWN = {
  方案: ["title", "subtitle", "date", "profile", "highlights", "color", "line", "formulas", "occasions", "shopping", "alter", "letGo", "grooming", "actions", "notes", "ten_checks"],
  profile: ["season", "contrast", "shape", "words", "notes"],
  color: ["neutrals", "mains", "accents", "metals", "avoid", "rule"],
  line: ["part", "do", "avoid", "why"],
  formulas: ["name", "layers", "occasion", "note", "adjust", "tags"],
  layers: ["item", "hex", "role"],
  occasions: ["occasion", "formality", "outfit", "avoid"],
  shopping: ["item", "priority", "budget", "check", "why"],
  alter: ["item", "todo", "cost"],
  letGo: ["item", "why"],
  actions: ["week", "tasks"],
};
const PRI = { 高: "hi", 中: "mid", 低: "lo" };

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]);
const str = (v) => (v === undefined || v === null ? "" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v));

// FNV-1a：给勾选状态做钥匙，方案改了勾选自动清零
function hash(strg) {
  let h = 0x811c9dc5;
  for (let i = 0; i < strg.length; i++) {
    h ^= strg.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

// 编辑距离：认不出的字段猜一下想写的是哪个
function edit(a, b) {
  const m = a.length;
  const n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
function nearest(key, list) {
  let best = null;
  for (const k of list) {
    const d = edit(key.toLowerCase(), k.toLowerCase());
    if (!best || d < best.d) best = { k, d };
  }
  return best && best.d <= Math.max(3, Math.floor(key.length / 2)) ? best.k : null;
}

function hexOf(v, warns, where) {
  if (v === undefined || v === null || v === "") return null;
  const hex = normalizeHex(str(v));
  if (!hex) {
    warns.push(`${where} 的色值「${str(v)}」认不出，画成了灰色`);
    return INVALID;
  }
  return hex;
}
// 色块上的字用黑还是白
const inkOn = (hex) => (luminance(parseHex(hex)) > 0.42 ? "#1c1c1e" : "#ffffff");

function swatch(c, i, warns, where) {
  const hex = hexOf(c.hex, warns, where) || INVALID;
  const name = str(c.name) || (c.hex ? "" : "没写颜色");
  return `<div class="swatch" style="background:${hex};color:${inkOn(hex)}"><b>${esc(name)}</b><small>${esc(c.hex ? str(c.hex).toUpperCase() : "")}</small></div>`;
}

const CSS = `
:root{--ink:#1c1c1e;--sub:#6b6b70;--line:#e6e3dc;--paper:#fbfaf7;--accent:#2f4a6e}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.65 ${FONT}}
.wrap{max-width:880px;margin:0 auto;padding:0 18px 60px}
header{padding:26px 0 14px}
header h1{font-size:26px;margin:0 0 4px}
.meta{color:var(--sub);font-size:14px}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 0}
.chip{border:1px solid var(--line);background:#fff;border-radius:999px;padding:3px 12px;font-size:14px}
section{margin-top:34px}
h2{font-size:19px;margin:0 0 12px;padding-left:10px;border-left:4px solid var(--accent)}
h3{font-size:15px;margin:16px 0 6px;color:var(--sub)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px}
.swatch{border-radius:10px;padding:12px 10px;min-height:78px;display:flex;flex-direction:column;justify-content:flex-end;word-break:break-all}
.swatch b{font-size:14px}.swatch small{font-size:12px;opacity:.85}
table{width:100%;border-collapse:collapse;background:#fff;font-size:14px}
th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}
th{background:#f2f0ea;font-weight:600;white-space:nowrap}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:12px}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px}
.layers{display:flex;flex-direction:column;gap:6px;margin:10px 0}
.layer{display:flex;align-items:center;gap:10px;font-size:14px}
.dot{width:22px;height:22px;border-radius:6px;border:1px solid rgba(0,0,0,.2);flex:none}
.tag{display:inline-block;font-size:12px;color:var(--sub);border:1px solid var(--line);border-radius:6px;padding:0 8px;margin:0 6px 4px 0}
.pair{display:grid;grid-template-columns:1fr auto 1fr;gap:10px;align-items:center;background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px;font-size:14px}
.pair .arrow{color:var(--sub)}
.check{display:flex;gap:10px;align-items:flex-start;background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:8px}
.check input{margin:5px 0 0;width:18px;height:18px;flex:none}
.check.done label{text-decoration:line-through;color:var(--sub)}
.check small{display:block;color:var(--sub)}
.pri{font-size:12px;border-radius:6px;padding:0 8px;margin-left:6px}
.pri-hi{background:#fbe3d6;color:#9a3b12}.pri-mid{background:#f6ecd0;color:#7a5a0f}.pri-lo{background:#e6ecf3;color:#34506e}
.toolbar{position:sticky;top:0;z-index:5;background:rgba(251,250,247,.95);border-bottom:1px solid var(--line)}
.toolbar .wrap{display:flex;gap:10px;align-items:center;font-size:14px;padding-top:10px;padding-bottom:10px}
.toolbar button{font:inherit;border:1px solid var(--accent);color:var(--accent);background:#fff;border-radius:8px;padding:3px 12px;cursor:pointer}
.toolbar span{color:var(--sub)}
.note{color:var(--sub);font-size:13px}
ul{margin:6px 0;padding-left:20px}
footer{margin-top:40px;color:var(--sub);font-size:13px}
@media print{.toolbar{display:none}body{background:#fff}section,.card,.check,.pair{break-inside:avoid}.wrap{padding:0}}
`;

function build(plan, warns) {
  const title = str(plan.title) || "形象手册";
  const profile = plan.profile && typeof plan.profile === "object" ? plan.profile : {};
  const color = plan.color && typeof plan.color === "object" ? plan.color : {};
  const chips = [
    ["季型", profile.season],
    ["对比度", profile.contrast],
    ["体态", profile.shape],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `<span class="chip">${esc(k)}：${esc(str(v))}</span>`)
    .join("");
  const words = arr(profile.words).map((w) => `<span class="chip">${esc(str(w))}</span>`).join("");

  const h = [];
  h.push(`<header><h1>${esc(title)}</h1>`);
  if (plan.subtitle) h.push(`<div class="meta">${esc(str(plan.subtitle))}</div>`);
  if (plan.date) h.push(`<div class="meta">${esc(str(plan.date))}</div>`);
  if (chips || words) h.push(`<div class="chips">${chips}${words}</div>`);
  h.push(`</header>\n`);
  if (arr(plan.highlights).length) {
    h.push(`<section><h2>先说亮点</h2><ul>`);
    for (const x of arr(plan.highlights)) h.push(`<li>${esc(str(x))}</li>`);
    h.push(`</ul></section>\n`);
  }

  // 色彩
  const groups = [
    ["核心中性色：大面积", arr(color.neutrals)],
    ["主色", arr(color.mains)],
    ["点缀色：小面积", arr(color.accents)],
  ];
  if (groups.some(([, g]) => g.length) || arr(color.avoid).length || color.rule) {
    h.push(`<section><h2>色彩</h2>`);
    groups.forEach(([label, list], gi) => {
      if (!list.length) return;
      const items = typeof list[0] === "object" ? list : list.map((c) => (typeof c === "string" && /^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c.trim()) ? { hex: c } : { name: c }));
      h.push(`<h3>${esc(label)}</h3><div class="grid">`);
      items.forEach((c, i) => h.push(swatch(c, i, warns, `色彩·${label} 第 ${i + 1} 个${c && c.name ? "「" + str(c.name) + "」" : ""}`)));
      h.push(`</div>`);
    });
    if (arr(color.avoid).length) {
      h.push(`<h3>慎用色 → 换成它</h3>`);
      arr(color.avoid).forEach((a, i) => {
        if (!a || typeof a !== "object") {
          warns.push(`慎用色第 ${i + 1} 个不是对象，跳过了`);
          return;
        }
        const hex = hexOf(a.hex, warns, `慎用色「${str(a.name)}」`) || INVALID;
        const alt = a.instead && typeof a.instead === "object" ? a.instead : null;
        const altHex = alt ? hexOf(alt.hex, warns, `「${str(a.name)}」的替代色`) || INVALID : null;
        h.push(`<div class="pair"><div><b>${esc(str(a.name) || "没写名字")}</b>${esc(a.why ? "：" + str(a.why) : "")}</div><div class="arrow">→</div>`);
        h.push(alt ? `<div><b style="color:${inkOn(altHex)};background:${altHex};border-radius:6px;padding:2px 8px">${esc(str(alt.name) || str(alt.hex))}</b>${esc(a.use ? "　" + str(a.use) : "")}</div>` : `<div class="note">没写替代色</div>`);
        h.push(`</div>`);
      });
    }
    if (arr(color.metals).length) h.push(`<h3>金属色</h3><div>${arr(color.metals).map((m) => `<span class="tag">${esc(str(m))}</span>`).join("")}</div>`);
    if (color.rule) h.push(`<p>${esc(str(color.rule))}</p>`);
    h.push(`</section>\n`);
  }

  // 廓形与线条
  if (arr(plan.line).length) {
    h.push(`<section><h2>廓形与线条</h2><table><tr><th>部位</th><th>要做的</th><th>要避免的</th><th>为什么</th></tr>`);
    arr(plan.line).forEach((r) => h.push(`<tr><td><b>${esc(str(r?.part))}</b></td><td>${esc(str(r?.do))}</td><td>${esc(str(r?.avoid))}</td><td class="note">${esc(str(r?.why))}</td></tr>`));
    h.push(`</table></section>\n`);
  }

  // 穿搭公式
  if (arr(plan.formulas).length) {
    h.push(`<section><h2>穿搭公式</h2><div class="cards">`);
    arr(plan.formulas).forEach((f) => {
      h.push(`<div class="card"><h3 style="margin:0 0 6px;color:var(--ink)">${esc(str(f?.name) || "没写名字")}</h3>`);
      arr(f?.tags).forEach((t) => h.push(`<span class="tag">${esc(str(t))}</span>`));
      if (f?.occasion) h.push(`<span class="tag">场合：${esc(str(f.occasion))}</span>`);
      h.push(`<div class="layers">`);
      arr(f?.layers).forEach((l, i) => {
        const hex = hexOf(l?.hex, warns, `公式「${str(f?.name)}」第 ${i + 1} 层`) || INVALID;
        h.push(`<div class="layer"><span class="dot" style="background:${hex}"></span><span>${esc(str(l?.item) || "没写单品")}${l?.role ? `<span class="note">　${esc(str(l.role))}</span>` : ""}</span></div>`);
      });
      h.push(`</div>`);
      if (f?.note) h.push(`<div>${esc(str(f.note))}</div>`);
      if (f?.adjust) h.push(`<div class="note">调整：${esc(str(f.adjust))}</div>`);
      h.push(`</div>`);
    });
    h.push(`</div></section>\n`);
  }

  // 场合
  if (arr(plan.occasions).length) {
    h.push(`<section><h2>场合</h2><table><tr><th>场合</th><th>正式度</th><th>穿法</th><th>避免</th></tr>`);
    arr(plan.occasions).forEach((o) => h.push(`<tr><td><b>${esc(str(o?.occasion))}</b></td><td>${esc(str(o?.formality))}</td><td>${esc(str(o?.outfit))}</td><td class="note">${esc(str(o?.avoid))}</td></tr>`));
    h.push(`</table><p class="note">正式度 1 到 5：1 居家运动，2 日常休闲，3 商务休闲，4 商务正装，5 礼服。</p></section>\n`);
  }

  // 衣橱
  const shop = arr(plan.shopping);
  const alter = arr(plan.alter);
  const letGo = arr(plan.letGo);
  if (shop.length || alter.length || letGo.length) {
    h.push(`<section><h2>衣橱</h2>`);
    if (shop.length) {
      h.push(`<h3>购买清单（买到打钩）</h3>`);
      shop.forEach((s, i) => {
        const p = PRI[str(s?.priority)] ? `<span class="pri pri-${PRI[str(s.priority)]}">${esc(str(s.priority))}优先</span>` : "";
        h.push(`<div class="check"><input type="checkbox" id="s${i}" data-k="s${i}"><label for="s${i}"><b>${esc(str(s?.item) || "没写单品")}</b>${p}`);
        if (s?.budget) h.push(`<span class="note">　预算 ${esc(str(s.budget))}</span>`);
        if (s?.why) h.push(`<small>为什么：${esc(str(s.why))}</small>`);
        if (s?.check) h.push(`<small>试穿查：${esc(str(s.check))}</small>`);
        h.push(`</label></div>`);
      });
    }
    if (alter.length) {
      h.push(`<h3>改衣（送改打钩）</h3>`);
      alter.forEach((a, i) => h.push(`<div class="check"><input type="checkbox" id="a${i}" data-k="a${i}"><label for="a${i}"><b>${esc(str(a?.item) || "没写单品")}</b>${a?.todo ? `：${esc(str(a.todo))}` : ""}${a?.cost ? `<span class="note">　${esc(str(a.cost))}</span>` : ""}</label></div>`));
    }
    if (letGo.length) {
      h.push(`<h3>放手</h3><ul>`);
      letGo.forEach((g) => h.push(`<li><b>${esc(str(g?.item) || "没写单品")}</b>${g?.why ? `：${esc(str(g.why))}` : ""}</li>`));
      h.push(`</ul>`);
    }
    h.push(`</section>\n`);
  }

  if (arr(plan.grooming).length) {
    h.push(`<section><h2>仪容与细节</h2><ul>`);
    for (const g of arr(plan.grooming)) h.push(`<li>${esc(str(g))}</li>`);
    h.push(`</ul></section>\n`);
  }

  // 行动
  const actions = arr(plan.actions);
  if (actions.length) {
    h.push(`<section><h2>行动</h2>`);
    actions.forEach((a, i) => {
      h.push(`<h3>${esc(str(a?.week) || `第 ${i + 1} 段`)}</h3>`);
      arr(a?.tasks).forEach((t, j) => h.push(`<div class="check"><input type="checkbox" id="w${i}-${j}" data-k="w${i}-${j}"><label for="w${i}-${j}">${esc(str(t))}</label></div>`));
    });
    h.push(`</section>\n`);
  }

  // 出门十查
  const ten = plan.ten_checks === false ? [] : Array.isArray(plan.ten_checks) && plan.ten_checks.length ? plan.ten_checks.map((t) => (Array.isArray(t) ? t : [ "", t ])) : TEN;
  if (ten.length) {
    h.push(`<section><h2>出门十查</h2>`);
    ten.forEach(([k, t], i) => h.push(`<div class="check"><input type="checkbox" id="c${i}" data-k="c${i}"><label for="c${i}"><b>${esc(str(k))}</b>${k ? "　" : ""}${esc(str(t))}</label></div>`));
    h.push(`</section>\n`);
  }

  if (arr(plan.notes).length) {
    h.push(`<section><h2>备注</h2><ul>`);
    for (const n of arr(plan.notes)) h.push(`<li>${esc(str(n))}</li>`);
    h.push(`</ul></section>\n`);
  }
  h.push(`<footer>色块按方案里写的色值画，实物颜色以布料为准。勾选只保存在这台设备的浏览器里。</footer>`);

  const key = hash(JSON.stringify(plan));
  const script = `(function(){
var KEY=${JSON.stringify("style-card:" + key)};
var store={};
try{store=JSON.parse(localStorage.getItem(KEY)||"{}")}catch(e){store={}}
var boxes=Array.prototype.slice.call(document.querySelectorAll('input[type=checkbox][data-k]'));
var bar=document.getElementById('bar');
var count=document.getElementById('count');
var reset=document.getElementById('reset');
var print=document.getElementById('print');
boxes.forEach(function(b){b.checked=!!store[b.getAttribute('data-k')]});
function paint(){boxes.forEach(function(b){b.checked?b.parentNode.classList.add('done'):b.parentNode.classList.remove('done')});count.textContent='已勾 '+boxes.filter(function(b){return b.checked}).length+' / '+boxes.length}
function save(){store={};boxes.forEach(function(b){if(b.checked)store[b.getAttribute('data-k')]=1});try{localStorage.setItem(KEY,JSON.stringify(store))}catch(e){}paint()}
boxes.forEach(function(b){b.addEventListener('change',save)});
if(reset)reset.addEventListener('click',function(){boxes.forEach(function(b){b.checked=false});save()});
if(print)print.addEventListener('click',function(){window.print()});
if(!boxes.length&&bar)bar.style.display='none';
paint();
})();`;
  // 整份文档只在这里拼一次
  const parts = [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${esc(title)}</title>`,
    `<style>${CSS}</style>`,
    "</head>",
    "<body>",
    '<div class="toolbar" id="bar">',
    '<div class="wrap">',
    '<button id="print" type="button">打印 / 存成 PDF</button>',
    '<button id="reset" type="button">清空勾选</button>',
    '<span id="count"></span>',
    "</div>",
    "</div>",
    '<div class="wrap">',
    ...h,
    "</div>",
    `<script>${script}</script>`,
    "</body>",
    "</html>",
    "",
  ];
  return parts.join("\n");
}

// 方案里的检查：缺什么、什么写错了
function review(plan, warns) {
  const color = (plan.color && typeof plan.color === "object" ? plan.color : {});
  if (!arr(color.neutrals).length) warns.push("色彩里没有写核心中性色（neutrals）");
  if (!arr(color.mains).length && !arr(color.accents).length) warns.push("色彩里没有写主色（mains）或点缀色（accents）");
  arr(color.avoid).forEach((a, i) => {
    if (a && typeof a === "object" && !(a.instead && a.instead.hex)) warns.push(`慎用色「${str(a.name) || i + 1}」没写替代色（instead）`);
  });
  arr(plan.formulas).forEach((f, i) => {
    if (!arr(f?.layers).length) warns.push(`公式「${str(f?.name) || i + 1}」没有层次（layers）`);
    else if (arr(f.layers).length < 2) warns.push(`公式「${str(f?.name) || i + 1}」只有一层，不成一套`);
    if (!f?.occasion) warns.push(`公式「${str(f?.name) || i + 1}」没写场合（occasion）`);
    if (!f?.adjust) warns.push(`公式「${str(f?.name) || i + 1}」没写体型或场景不同时怎么调整（adjust）`);
  });
  arr(plan.line).forEach((r, i) => {
    if (!r?.avoid) warns.push(`廓形第 ${i + 1} 行「${str(r?.part) || ""}」没写要避免的`);
    if (!r?.why) warns.push(`廓形第 ${i + 1} 行「${str(r?.part) || ""}」没写为什么`);
  });
  arr(plan.shopping).forEach((s, i) => {
    if (!PRI[str(s?.priority)]) warns.push(`购买清单「${str(s?.item) || i + 1}」的 priority 要写 高、中、低`);
    if (!s?.check) warns.push(`购买清单「${str(s?.item) || i + 1}」没写试穿时查什么（check）`);
  });
  arr(plan.actions).forEach((a, i) => {
    if (!arr(a?.tasks).length) warns.push(`行动第 ${i + 1} 段「${str(a?.week) || ""}」没有任务`);
  });
  if (arr(plan.actions).length && arr(plan.actions).length < 2) warns.push("行动只写了一段：至少分「先做什么、再做什么」两段");

  // 认不出的字段
  const unknown = (obj, listName, path) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
    for (const k of Object.keys(obj)) {
      if (KNOWN[listName].includes(k)) continue;
      const guess = nearest(k, KNOWN[listName]);
      warns.push(`字段 ${path}${k} 不认识${guess ? `，想写的是 ${guess} 吗` : ""}`);
    }
  };
  unknown(plan, "方案", "");
  unknown(plan.profile, "profile", "profile.");
  unknown(plan.color, "color", "color.");
  arr(plan.line).forEach((r, i) => unknown(r, "line", `line[${i}].`));
  arr(plan.formulas).forEach((f, i) => {
    unknown(f, "formulas", `formulas[${i}].`);
    arr(f?.layers).forEach((l, j) => unknown(l, "layers", `formulas[${i}].layers[${j}].`));
  });
  arr(plan.occasions).forEach((o, i) => unknown(o, "occasions", `occasions[${i}].`));
  arr(plan.shopping).forEach((s, i) => unknown(s, "shopping", `shopping[${i}].`));
  arr(plan.actions).forEach((a, i) => unknown(a, "actions", `actions[${i}].`));
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || flags.h || !pos[0]) {
    out("形象手册：把形象方案（JSON）排成能在手机上打开、能勾选的网页。\n\n  node build-style-card.mjs <方案.json> [-o <输出.html>]\n\n不写 -o 时输出到方案旁边：<名字>.json → <名字>-style-card.html。\n方案的字段见 references/scripts-guide.md，完整示例见 references/style-plan.example.json。");
    return;
  }
  const input = resolve(pos[0]);
  let text;
  try {
    text = await readFile(input, "utf8");
  } catch (e) {
    fail(`读不了文件 ${input}：${e.code === "ENOENT" ? "文件不存在" : e.message}`);
  }
  let plan;
  try {
    plan = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    fail(`${input} 不是合法的 JSON：${e.message}`);
  }
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) fail("方案要是一个 JSON 对象");

  const warns = [];
  review(plan, warns);
  const html = build(plan, warns);
  let output;
  if (flags.o && flags.o !== true) output = resolve(String(flags.o));
  else {
    const base = input.replace(/\.json$/i, "");
    output = /-style-plan$/i.test(base) ? base.replace(/-style-plan$/i, "-style-card.html") : base + "-style-card.html";
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, html, "utf8");

  out(`形象手册：${output}`);
  out(`  色彩 ${arr(plan.color?.neutrals).length + arr(plan.color?.mains).length + arr(plan.color?.accents).length} 个色块，公式 ${arr(plan.formulas).length} 条，场合 ${arr(plan.occasions).length} 个，购买清单 ${arr(plan.shopping).length} 项`);
  if (warns.length) {
    out("\n需要回头检查的事：");
    for (const w of [...new Set(warns)]) out(`  · ${w}`);
  } else out("\n没有需要回头检查的事。");
}

main();
