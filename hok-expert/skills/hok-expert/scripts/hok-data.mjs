#!/usr/bin/env node
// 王者荣耀官方公开数据取数（pvp.qq.com 及其公开 JSON 接口）。零依赖，需要 Node.js 18 及以上。
//
//   node hok-data.mjs heroes   [--role 对抗路|中路|发育路|游走|打野|战士|法师|坦克|刺客|射手|辅助] [--kw 关键词] [--json]
//   node hok-data.mjs hero     <英雄名|id> [--fresh] [--json]
//   node hok-data.mjs items    [--type 攻击|法术|防御|鞋|打野|游走] [--kw 关键词] [--json]
//   node hok-data.mjs build    <装备名[,装备名…]>
//   node hok-data.mjs mings    [--type 红|蓝|绿] [--grade 1-5] [--kw 关键词] [--json]
//   node hok-data.mjs summoners [--json]
//   node hok-data.mjs skins    <英雄名|id> [--json]
//   node hok-data.mjs news     [--chan 公告|新闻|赛事|活动] [--limit 10] [--json]
//
// 数据口径：
//   英雄注册表  https://pvp.qq.com/web201605/js/herolist.json（英雄名/称号/职业/皮肤名）
//   英雄与皮肤  https://pvp.qq.com/zlkdatasys/heroskinlist.json（上线日期/分路/皮肤全集）
//   英雄详情页  https://pvp.qq.com/web201605/herodetail/<id>.shtml（技能、加点、铭文与出装建议、英雄关系；GBK 编码）
//               覆盖约 117/140 个英雄，2024 年后的部分新英雄没有详情页，hero 命令会如实说明
//   局内道具    https://pvp.qq.com/web201605/js/item.json（官方未说明 price 与 total_price 的精确口径，仅原样给出）
//   铭文        https://pvp.qq.com/web201605/js/ming.json
//   召唤师技能  https://pvp.qq.com/web201605/js/summoner.json
//   官网资讯    https://apps.game.qq.com/cmc/cross（签名算法取自官网 api.js，仅用于读取列表标题）
//
// 注意：接口是官网前台使用的公开数据，不是面向第三方的正式服务；数值以游戏内为准，改版后的
// 数值变动以「版本更新公告」为准（news 命令可列出公告标题，正文用联网检索王者营地/官网获取）。
// 退出码：0 成功；1 用法错误；2 网络或接口故障；3 没有找到。

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

const UA = "hok-expert-plugin/0.1.0 (Cursor plugin; low-volume official data lookup)";
const CACHE_DIR = join(tmpdir(), "hok-expert-cache");
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_INTERVAL_MS = Math.max(300, Number(process.env.HOK_DATA_MIN_INTERVAL_MS) || 0);
const NEWS_SERVICE_ID = 18;
const NEWS_TOKEN_PC = "234ce0aef3020cb83887883877b64869";
const NEWS_EXCLUSIVE_CHANNEL = 4;
const NEWS_CHANNELS = { 热门: 1760, 新闻: 1761, 公告: 1762, 活动: 1763, 赛事: 1764 };

const ROLE_NAMES = { 1: "对抗路", 2: "打野", 3: "中路", 4: "发育路", 5: "游走" };
const TYPE_NAMES = { 1: "战士", 2: "法师", 3: "坦克", 4: "刺客", 5: "射手", 6: "辅助" };
const ITEM_TYPE_NAMES = { 1: "攻击", 2: "法术", 3: "防御", 4: "鞋", 5: "打野", 7: "游走" };
const ITEM_TYPE_BY_NAME = Object.fromEntries(Object.entries(ITEM_TYPE_NAMES).map(([k, v]) => [v, Number(k)]));
const MING_TYPE_BY_NAME = { 红: "red", 蓝: "blue", 绿: "green", 黄: "yellow" };
const MING_TYPE_TEXT = { red: "红色", blue: "蓝色", green: "绿色", yellow: "黄色" };

const HELP = `王者荣耀官方公开数据取数（pvp.qq.com）

用法：
  node hok-data.mjs heroes    [--role 对抗路|中路|发育路|游走|打野|战士|法师|坦克|刺客|射手|辅助] [--kw 关键词] [--json]
  node hok-data.mjs hero      <英雄名|id> [--fresh] [--json]
  node hok-data.mjs items     [--type 攻击|法术|防御|鞋|打野|游走] [--kw 关键词] [--json]
  node hok-data.mjs build     <装备名[,装备名…]>
  node hok-data.mjs mings     [--type 红|蓝|绿] [--grade 1-5] [--kw 关键词] [--json]
  node hok-data.mjs summoners [--json]
  node hok-data.mjs skins     <英雄名|id> [--json]
  node hok-data.mjs news      [--chan 公告|新闻|赛事|活动] [--limit 10] [--json]

说明：
  heroes   英雄注册表：名称、称号、职业、分路、上线日期、最新皮肤。
  hero     一个英雄的完整资料。有官方详情页时给出技能原文（冷却/消耗）、铭文与出装建议、
           英雄关系；没有详情页的（多为新英雄）只给注册表与皮肤信息，并提示改用公告与联网检索。
  items    局内道具列表（含价格字段原样输出）。
  build    检查一组装备名称是否存在，给出各自价格字段与合计（估算口径）。
  mings    铭文列表（颜色、等级、属性）。
  summoners 召唤师技能列表。
  skins    一个英雄的皮肤列表（名称、上线日期、品质）。
  news     官网资讯列表（默认公告）。正文不在列表接口里，用联网检索「标题 + 王者营地」获取。

数值以游戏内为准；涉及具体数值时，先看 hero 的详情页原文，再用 news 核对该英雄/装备最近的
公告标题，不要凭记忆报数字。本地缓存目录：CACHE_DIR（七天有效，可用 --fresh 强制重新下载）。`;

// ---------- 基础 ----------

class Fail extends Error {
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}
const fail = (message, code = 2) => {
  throw new Fail(message, code);
};

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      flags[a.slice(2)] = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const out = (s = "") => process.stdout.write(s + "\n");
const err = (s = "") => process.stderr.write(s + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const clean = (s) => String(s ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const bare = (s) => String(s).replace(/[《》〈〉\s·]/g, "");
const hit = (hay, kw) => !kw || bare(hay).toLowerCase().includes(bare(kw).toLowerCase());

const dateText = (d) => (/^\d{8}$/.test(String(d)) ? `${String(d).slice(0, 4)}-${String(d).slice(4, 6)}-${String(d).slice(6, 8)}` : String(d || ""));

// ---------- 网络 ----------

let nextRequestAt = 0;

async function fetchRaw(url, { fresh = false, ttl = CACHE_TTL_MS, binary = false } = {}) {
  const key = createHash("sha1").update(url).digest("hex").slice(0, 32) + (url.endsWith(".shtml") ? ".html" : ".json");
  const file = join(CACHE_DIR, key);
  if (!fresh && existsSync(file) && Date.now() - statSync(file).mtimeMs < ttl) {
    return { text: readFileSync(file, "utf8"), cached: true };
  }
  const wait = nextRequestAt - Date.now();
  if (wait > 0) await sleep(wait);
  nextRequestAt = Date.now() + MIN_INTERVAL_MS;
  let res;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": UA, Referer: "https://pvp.qq.com/" },
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    fail(`请求失败：${url}（${e.name === "AbortError" ? "请求超时" : (e.cause && e.cause.code) || e.message}）`, 2);
  }
  if (!res.ok) fail(`接口返回 HTTP ${res.status}：${url}`, res.status === 404 ? 3 : 2);
  const buf = Buffer.from(await res.arrayBuffer());
  let text;
  if (binary || /\.shtml/i.test(url)) {
    text = new TextDecoder("gbk").decode(buf);
  } else {
    text = buf.toString("utf8");
  }
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(file, text);
  } catch {
    // 缓存写不进去不影响结果
  }
  return { text, cached: false };
}

async function fetchJson(url, { fresh = false } = {}) {
  const { text, cached } = await fetchRaw(url, { fresh });
  try {
    return { data: JSON.parse(text), cached };
  } catch {
    fail(`接口返回的不是合法 JSON：${url}`, 2);
  }
}

// ---------- 数据源 ----------

const REGISTRY_URL = "https://pvp.qq.com/web201605/js/herolist.json";
const SKINLIST_URL = "https://pvp.qq.com/zlkdatasys/heroskinlist.json";
const ITEM_URL = "https://pvp.qq.com/web201605/js/item.json";
const MING_URL = "https://pvp.qq.com/web201605/js/ming.json";
const SUMMONER_URL = "https://pvp.qq.com/web201605/js/summoner.json";
const DETAIL_URL = (id) => `https://pvp.qq.com/web201605/herodetail/${id}.shtml`;

async function loadRegistry({ fresh = false } = {}) {
  const { data, cached } = await fetchJson(REGISTRY_URL, { fresh });
  return { rows: data, cached };
}

async function loadSkinlist({ fresh = false } = {}) {
  const { data, cached } = await fetchJson(SKINLIST_URL, { fresh });
  const heroRows = (data.yxlb20_2489 || []).map((r) => ({
    id: r.yxid_a7,
    cname: r.yxmclb_9965,
    pinyin: r.yxpymc_4614,
    lane: r.fllb_2105 || "",
    release: dateText(r.sxsjlb_1516),
    intro: r.yjhjsl_5003 || "",
    tags: r.yxbq_3755 || "",
  }));
  const skinRows = (data.pflb20_3469 || []).map((r) => ({
    hero: r.yxmclb_9965,
    name: r.pfmclb_7523,
    date: dateText(r.sxsjlb_1516),
    quality: r.pfpzlb_3289 || "",
  }));
  return { heroRows, skinRows, cached };
}

// 注册表与皮肤库合并：以注册表 140 个为准，补上皮肤库的上线日期与分路。
async function mergedHeroes({ fresh = false } = {}) {
  const [{ rows }, skinlist] = await Promise.all([loadRegistry({ fresh }), loadSkinlist({ fresh })]);
  const byName = new Map(skinlist.heroRows.map((r) => [bare(r.cname), r]));
  const out = rows.map((r) => {
    const freshRow = byName.get(bare(r.cname)) || {};
    const lanes = String(r.roles || "")
      .split("|")
      .filter(Boolean)
      .map((n) => ROLE_NAMES[n] || `未知${n}`);
    return {
      id: r.ename,
      name: r.cname,
      title: r.title || "",
      type: TYPE_NAMES[r.hero_type] || String(r.hero_type),
      type2: r.hero_type2 ? TYPE_NAMES[r.hero_type2] || String(r.hero_type2) : "",
      lanes,
      laneTag: freshRow.lane || "",
      release: freshRow.release || "",
      latestSkin: String(r.skin_name || "").split("|").pop() || "",
      skinCount: String(r.skin_name || "").split("|").filter(Boolean).length,
    };
  });
  return { heroes: out };
}

function findHeroIndex(heroes, query) {
  const q = bare(query).toLowerCase();
  const byName = heroes.findIndex((h) => bare(h.name).toLowerCase() === q);
  if (byName >= 0) return byName;
  const byTitle = heroes.findIndex((h) => h.title && bare(h.title).toLowerCase() === q);
  if (byTitle >= 0) return byTitle;
  if (/^\d+$/.test(query)) {
    const byId = heroes.findIndex((h) => String(h.id) === String(query));
    if (byId >= 0) return byId;
  }
  const partial = heroes.findIndex((h) => h.name.toLowerCase().includes(q) || (h.title || "").toLowerCase().includes(q));
  if (partial >= 0) return partial;
  return -1;
}

// ---------- 英雄详情页解析 ----------

function stripTags(s) {
  return clean(String(s || ""));
}

function parseDetail(html, nameById = new Map()) {
  // 章节锚点一律从 <body> 开始找：head 的 meta description 里也有同样的字样。
  // 页面里还有注释掉的旧版推荐数据，先剥掉注释再找属性。
  const bodyStart = html.indexOf("<body");
  const body = (bodyStart >= 0 ? html.slice(bodyStart) : html).replace(/<\!--[\s\S]*?-->/g, "");
  const noComments = body;

  const skills = [];
  const showStart = noComments.indexOf('<div class="skill-show">');
  if (showStart >= 0) {
    let showEnd = noComments.indexOf('<div class="sugg', showStart);
    if (showEnd < 0) showEnd = Math.min(noComments.length, showStart + 20000);
    for (const m of noComments.slice(showStart, showEnd).matchAll(/<div class="show-list"[^>]*>([\s\S]*?)(?=<div class="show-list"|$)/g)) {
      const seg = m[1];
      const name = (seg.match(/<p class="skill-name"><b>([^<]*)<\/b>/) || [])[1] || "";
      let cd = "";
      let cost = "";
      const nameLine = (seg.match(/<p class="skill-name">([\s\S]*?)<\/p>/) || [])[1] || "";
      for (const sp of nameLine.matchAll(/<span[^>]*>([^<]*)<\/span>/g)) {
        const s = stripTags(sp[1]);
        const cdM = s.match(/冷却值[:：]\s*(.*)/);
        const costM = s.match(/消耗[:：]\s*(.*)/);
        if (cdM) cd = clean(cdM[1]);
        if (costM) cost = clean(costM[1]);
      }
      const descM = seg.match(/<p class="skill-desc">([\s\S]*?)<\/p>/);
      const desc = descM ? stripTags(descM[1]) : "";
      if (!stripTags(name) && !desc) continue;
      skills.push({ name: stripTags(name), cooldown: cd, cost, desc });
    }
  }

  const text = noComments
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n");

  // 铭文搭配建议（data-ming，竖线分隔铭文 id）与出装建议（data-item，竖线分隔道具 id，每个属性一组）
  const mingIds = [];
  const suggIdx = noComments.indexOf("铭文搭配建议");
  if (suggIdx > 0) {
    const seg = noComments.slice(suggIdx, suggIdx + 4200);
    for (const m of seg.matchAll(/data-ming="([^"]+)"/g)) mingIds.push(...m[1].split(/[|,]/).filter(Boolean));
  }
  const itemGroups = [];
  const equipIdx = noComments.indexOf("出装建议");
  if (equipIdx > 0) {
    const seg = noComments.slice(equipIdx, equipIdx + 6000);
    for (const m of seg.matchAll(/data-item="([^"]+)"/g)) itemGroups.push(m[1].split(/[|,]/).filter(Boolean));
  }
  const tips = [...noComments.matchAll(/Tips[:：]([^<]{2,400})</g)].map((m) => clean(m[1]));

  // 英雄关系：三个 hero-f1 标签（最佳搭档/压制英雄/被压制英雄），头像链接给英雄 id，hero-list-desc 里给说明文字
  const relations = { bestPartner: [], counters: [], counteredBy: [] };
  const bucketByLabel = { 最佳搭档: "bestPartner", 压制英雄: "counters", 被压制英雄: "counteredBy" };
  const labelRe = /<div class="hero-f1[^"]*"[^>]*>(?:<i[^>]*><\/i>)?([\s\S]*?)<\/div>/g;
  const labelHits = [...noComments.matchAll(labelRe)].filter((m) => bucketByLabel[clean(m[1])]);
  labelHits.forEach((hitM, i) => {
    const start = hitM.index;
    // 关系区块之后是出装建议/英雄攻略/英雄故事，无论有多少个标签，段落都截到这里为止
    const caps = ["出装建议", "英雄攻略", "英雄故事", "历史上的"]
      .map((w) => noComments.indexOf(w, start + 10))
      .filter((x) => x > start);
    const nextLabel = i + 1 < labelHits.length ? labelHits[i + 1].index : noComments.length;
    const capEnd = caps.length ? Math.min(...caps) : noComments.length;
    const end = Math.min(nextLabel, capEnd, start + 15000);
    const seg = noComments.slice(start, end);
    const ids = [...seg.matchAll(/<a href="(\d+)\.shtml"/g)].map((m) => m[1]);
    const descs = [...seg.matchAll(/<p[^>]*>([^<]{4,300})<\/p>/g)].map((m) => clean(m[1]));
    const pairs = [];
    const n = Math.max(ids.length, descs.length);
    for (let k = 0; k < n; k++) {
      pairs.push({ name: ids[k] ? nameById.get(ids[k]) || `id${ids[k]}` : "", desc: descs[k] || "" });
    }
    relations[bucketByLabel[clean(hitM[1])]] = pairs.filter((p) => p.name || p.desc);
  });

  return { skills, mings: [...new Set(mingIds)], itemGroups, tips, relations };
}

async function loadHeroDetail(id, { fresh = false, nameById = new Map() } = {}) {
  try {
    const { text, cached } = await fetchRaw(DETAIL_URL(id), { fresh, binary: true, ttl: CACHE_TTL_MS });
    if (/您访问的页面找不回来|404/.test(text.slice(0, 2000))) return { detail: null, cached: false };
    return { detail: parseDetail(text, nameById), cached };
  } catch (e) {
    if (e instanceof Fail && e.code === 3) return { detail: null, cached: false };
    throw e;
  }
}

// ---------- news ----------

async function newsList(chanName, limit, { fresh = false } = {}) {
  const chanid = NEWS_CHANNELS[chanName];
  const ts = Math.floor(Date.now() / 1000);
  const sign = createHash("md5").update(NEWS_TOKEN_PC + "web_pc" + NEWS_SERVICE_ID + ts).digest("hex");
  const qs = new URLSearchParams({
    serviceId: String(NEWS_SERVICE_ID),
    filter: "channel",
    sortby: "sIdxTime",
    source: "web_pc",
    limit: String(limit),
    logic: "or",
    typeids: "1",
    withtop: "yes",
    chanid: String(chanid),
    start: "0",
    exclusiveChannel: String(NEWS_EXCLUSIVE_CHANNEL),
    exclusiveChannelSign: sign,
    time: String(ts),
  });
  const url = "https://apps.game.qq.com/cmc/cross?" + qs.toString();
  const wait = nextRequestAt - Date.now();
  if (wait > 0) await sleep(wait);
  nextRequestAt = Date.now() + MIN_INTERVAL_MS;
  let res;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": UA, Referer: "https://pvp.qq.com/" },
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    fail(`请求失败：${url}（${e.name === "AbortError" ? "请求超时" : (e.cause && e.cause.code) || e.message}）`, 2);
  }
  if (!res.ok) fail(`接口返回 HTTP ${res.status}：${url}`, 2);
  const j = await res.json().catch(() => fail("资讯接口返回的不是 JSON", 2));
  if (j.status !== 0) fail(`资讯接口返回异常：${j.msg || j.status}`, 2);
  const items = (j.data && j.data.items) || [];
  return {
    total: j.data.total,
    rows: items.map((it) => ({
      id: it.iId,
      title: it.sTargetTitle || it.sTitle || "",
      time: it.sIdxTime || "",
      tags: String(it.sTagInfo || "")
        .split(",")
        .filter(Boolean)
        .map((t) => t.replace(/^\d+\|/, ""))
        .filter((t) => t && !/^\d+$/.test(t)),
    })),
  };
}

// ---------- 输出 ----------

function printHeroes(list) {
  for (const h of list) {
    const lane = [h.lanes.join("/"), h.laneTag].filter(Boolean).join("（标签：") + (h.laneTag ? "）" : "");
    out(
      `${h.name}（${h.title}，id ${h.id}）｜职业 ${h.type}${h.type2 ? "+" + h.type2 : ""}｜分路 ${lane || "官方未标"}｜上线/重做 ${h.release || "?"}｜皮肤 ${h.skinCount} 款，最新「${h.latestSkin}」`
    );
  }
  out(`共 ${list.length} 个英雄。`);
}

function printItem(it, idx) {
  out(`${idx}. ${it.item_name}（type ${it.item_type}，item_id ${it.item_id}）`);
  out(`   属性：${stripTags(it.des1) || "-"}`);
  out(`   price=${it.price ?? "-"} total_price=${it.total_price ?? "-"}（官方字段原样，口径以游戏内为准）`);
}

function printBuild(names, items) {
  const found = [];
  for (const n of names) {
    const it = items.find((x) => bare(x.item_name) === bare(n) || bare(x.item_name).includes(bare(n)));
    if (!it) {
      out(`✗ 「${n}」在官方道具表里找不到，请核对名称（items --kw 查询）。`);
      continue;
    }
    found.push(it);
    out(`✓ ${it.item_name}：${stripTags(it.des1) || "-"}`);
    out(`  price=${it.price ?? "-"} total_price=${it.total_price ?? "-"}`);
  }
  if (found.length === names.length) {
    const sumPrice = found.reduce((a, b) => a + (Number(b.price) || 0), 0);
    const sumTotal = found.reduce((a, b) => a + (Number(b.total_price) || 0), 0);
    out(`合计（估算口径）：price 合计 ${sumPrice}，total_price 合计 ${sumTotal}。`);
    out(`说明：total_price 含合成所用小件的花费，六神装合计会重复计入已持有小件，实际金币需求介于两者之间；以游戏内为准。`);
  }
}

function printMing(m) {
  out(`${m.ming_name}｜${MING_TYPE_TEXT[m.ming_type] || m.ming_type}｜${m.ming_grade}级｜${stripTags(m.ming_des)}`);
}

function printNews(rows) {
  for (const r of rows) out(`[${r.time}] ${r.title}（id ${r.id}${r.tags.length ? "；" + r.tags.join("/") : ""}）`);
  out(`共 ${rows.length} 条。正文不在列表接口：用联网检索「标题 + 王者营地」读取原文，引用时注明来源与日期。`);
}

// ---------- 命令 ----------

async function cmdHeroes(_pos, flags) {
  const { heroes } = await mergedHeroes({ fresh: flags.fresh === true });
  let list = heroes;
  if (flags.role) {
    const role = String(flags.role);
    list = list.filter((h) => h.type === role || h.type2 === role || h.lanes.includes(role) || h.laneTag === role);
    if (!list.length) fail(`没有按「${role}」筛到英雄；可用的职业：${Object.values(TYPE_NAMES).join("、")}；分路：${Object.values(ROLE_NAMES).join("、")}`, 3);
  }
  if (flags.kw) list = list.filter((h) => hit(h.name, flags.kw) || hit(h.title, flags.kw));
  if (!list.length) fail("没有符合条件的英雄。", 3);
  if (flags.json) return out(JSON.stringify(list, null, 2));
  printHeroes(list);
}

async function cmdHero(pos, flags) {
  const q = pos[0];
  if (!q) fail("用法：hero <英雄名|id>。", 1);
  const { heroes } = await mergedHeroes({ fresh: flags.fresh === true });
  const idx = findHeroIndex(heroes, q);
  if (idx < 0) fail(`注册表里找不到英雄「${q}」。`, 3);
  const h = heroes[idx];
  const nameById = new Map(heroes.map((x) => [String(x.id), x.name]));
  const skinRows = (await loadSkinlist({ fresh: flags.fresh === true })).skinRows.filter((s) => bare(s.hero) === bare(h.name));
  const { detail, cached } = await loadHeroDetail(h.id, { fresh: flags.fresh === true, nameById });
  let mingResolved = [];
  let itemResolved = [];
  if (detail && (detail.mings.length || detail.itemGroups.length)) {
    const mingRows = (await fetchJson(MING_URL, { fresh: flags.fresh === true })).data;
    const itemRows = (await fetchJson(ITEM_URL, { fresh: flags.fresh === true })).data;
    const mingMap = new Map(mingRows.map((m) => [String(m.ming_id), m]));
    const itemMap = new Map(itemRows.map((x) => [String(x.item_id), x]));
    mingResolved = detail.mings.map((id) => {
      const m = mingMap.get(String(id));
      return m ? `${m.ming_name}（${stripTags(m.ming_des)}）` : `铭文id${id}`;
    });
    itemResolved = detail.itemGroups.map((g) => g.map((id) => itemMap.get(String(id))?.item_name || `道具id${id}`));
  }

  if (flags.json) {
    return out(
      JSON.stringify(
        {
          fetchedAt: today(),
          hero: h,
          skins: skinRows,
          detailPage: detail
            ? {
                skills: detail.skills,
                mings: mingResolved,
                itemBuilds: itemResolved,
                tips: detail.tips,
                relations: detail.relations,
              }
            : null,
          detailNote: detail
            ? "技能文字取自官方详情页原文；页面可能滞后于当前版本，数值以游戏内为准。"
            : "该英雄没有官方详情页（多为新英雄），技能与数值请用版本公告与联网检索获取，或由用户提供游戏内截图/文字。",
        },
        null,
        2
      )
    );
  }

  out(`== ${h.name}（${h.title}）id ${h.id}｜${h.type}${h.type2 ? "+" + h.type2 : ""}｜分路 ${h.lanes.join("/")}${h.laneTag ? "（标签：" + h.laneTag + "）" : ""}｜上线/重做 ${h.release || "?"}`);
  if (skinRows.length) {
    const newest = skinRows.slice(-4).reverse().map((s) => `${s.name}（${s.date}）`);
    out(`皮肤 ${skinRows.length} 款，最新：${newest.join("、")}`);
  }
  if (!detail) {
    out("官方详情页不存在（多为较新英雄）。技能描述、数值、推荐出装请：");
    out("  1) 用 news --chan 公告 找这个英雄上线/调整的公告标题，再联网检索正文；");
    out("  2) 或请用户提供游戏内的技能文字/出装页；不要凭记忆报数值。");
    return;
  }
  out("");
  out("-- 技能（官方详情页原文，可能滞后于当前版本，以游戏内为准）--");
  detail.skills.forEach((s, i) => {
    out(`${i + 1}. ${s.name}｜冷却 ${s.cooldown || "?"}｜消耗 ${s.cost || "0"}`);
    out(`   ${s.desc}`);
  });
  if (mingResolved.length) out(`铭文建议：${mingResolved.join("、")}`);
  if (itemResolved.length) {
    itemResolved.forEach((g, i) => out(`推荐出装${i + 1}：${g.join(" → ")}`));
    out("  （官方详情页的推荐组合可能滞后于当前版本，引用前用 news --chan 公告 核对相关装备有没有调整。）");
  }
  const rel = detail.relations;
  const fmtRel = (pairs) => pairs.filter((p) => p.name || p.desc).map((p) => `${p.name || "?"}：${p.desc}`).join("；");
  if (rel.bestPartner.length) out(`最佳搭档：${fmtRel(rel.bestPartner)}`);
  if (rel.counters.length) out(`压制英雄：${fmtRel(rel.counters)}`);
  if (rel.counteredBy.length) out(`被压制英雄：${fmtRel(rel.counteredBy)}`);
  if (detail.tips.length) out(`官方 Tips：${detail.tips.join(" / ")}`);
  out(`（详情页取自 pvp.qq.com${cached ? "，本地缓存" : ""}；取数日期 ${today()}）`);
}

async function cmdItems(_pos, flags) {
  const { data, cached } = await fetchJson(ITEM_URL, { fresh: flags.fresh === true });
  let list = data;
  if (flags.type) {
    const t = ITEM_TYPE_BY_NAME[String(flags.type)];
    if (!t) fail(`道具类型只能是：${Object.keys(ITEM_TYPE_NAMES).map((k) => ITEM_TYPE_NAMES[k]).join("、")}。`, 1);
    list = list.filter((x) => Number(x.item_type) === t);
  }
  if (flags.kw) list = list.filter((x) => hit(x.item_name, flags.kw) || hit(x.des1, flags.kw));
  if (!list.length) fail("没有符合条件的道具。", 3);
  if (flags.json) return out(JSON.stringify(list, null, 2));
  for (const [i, it] of list.entries()) printItem(it, i + 1);
  out(`共 ${list.length} 件（数据 ${cached ? "来自本地缓存" : "取自官方接口"}，取数日期 ${today()}）。`);
}

async function cmdBuild(pos, flags) {
  const raw = pos.join(",");
  const names = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  if (!names.length) fail("用法：build <装备名[,装备名…]>。", 1);
  const { data } = await fetchJson(ITEM_URL, { fresh: flags.fresh === true });
  printBuild(names, data);
}

async function cmdMings(_pos, flags) {
  const { data, cached } = await fetchJson(MING_URL, { fresh: flags.fresh === true });
  let list = data;
  if (flags.type) {
    const t = MING_TYPE_BY_NAME[String(flags.type)];
    if (!t) fail("铭文颜色：红/蓝/绿。", 1);
    list = list.filter((x) => x.ming_type === t);
  }
  if (flags.grade) list = list.filter((x) => String(x.ming_grade) === String(flags.grade));
  if (flags.kw) list = list.filter((x) => hit(x.ming_name, flags.kw) || hit(x.ming_des, flags.kw));
  if (!list.length) fail("没有符合条件的铭文。", 3);
  if (flags.json) return out(JSON.stringify(list, null, 2));
  for (const m of list) printMing(m);
  out(`共 ${list.length} 条（取数日期 ${today()}）。`);
}

async function cmdSummoners(_pos, flags) {
  const { data, cached } = await fetchJson(SUMMONER_URL, { fresh: flags.fresh === true });
  if (flags.json) return out(JSON.stringify(data, null, 2));
  for (const s of data) out(`${s.summoner_name}｜${s.summoner_rank || ""}｜${stripTags(s.summoner_description)}`);
  out(`共 ${data.length} 个（取数日期 ${today()}）。`);
}

async function cmdSkins(pos, flags) {
  const q = pos[0];
  if (!q) fail("用法：skins <英雄名|id>。", 1);
  const { heroes } = await mergedHeroes({ fresh: flags.fresh === true });
  const idx = findHeroIndex(heroes, q);
  if (idx < 0) fail(`注册表里找不到英雄「${q}」。`, 3);
  const name = heroes[idx].name;
  const { skinRows } = await loadSkinlist({ fresh: flags.fresh === true });
  let rows = skinRows.filter((s) => bare(s.hero) === bare(name));
  if (!rows.length) fail(`皮肤库里没有「${name}」的皮肤。`, 3);
  if (flags.json) return out(JSON.stringify(rows, null, 2));
  for (const s of rows) out(`${s.name}｜上线 ${s.date || "?"}${s.quality ? "｜" + s.quality : ""}`);
  out(`共 ${rows.length} 款（取数日期 ${today()}）。`);
}

async function cmdNews(_pos, flags) {
  const chan = String(flags.chan || "公告");
  const limit = Math.min(50, Math.max(1, Number(flags.limit) || 10));
  if (!NEWS_CHANNELS[chan]) fail(`频道只能是：${Object.keys(NEWS_CHANNELS).join("、")}。`, 1);
  const { rows, total } = await newsList(chan, limit);
  if (flags.json) return out(JSON.stringify({ total, rows }, null, 2));
  printNews(rows);
  out(`频道 ${chan} 共 ${total} 条，本次列出最新 ${rows.length} 条（取数日期 ${today()}）。`);
}

// ---------- 入口 ----------

async function main() {
  const argv = process.argv.slice(2);
  const [cmd, ...rest] = argv;
  const { pos, flags } = parseArgs(rest);
  if (!cmd || cmd === "--help" || cmd === "-h" || flags.help) {
    out(HELP);
    return;
  }
  const commands = { heroes: cmdHeroes, hero: cmdHero, items: cmdItems, build: cmdBuild, mings: cmdMings, summoners: cmdSummoners, skins: cmdSkins, news: cmdNews };
  const fn = commands[cmd];
  if (!fn) fail(`未知命令「${cmd}」。可用命令：${Object.keys(commands).join("、")}，或 --help。`, 1);
  await fn(pos, flags);
}

main().catch((e) => {
  if (e instanceof Fail) {
    err(`错误：${e.message}`);
    process.exit(e.code);
  }
  err(`意外错误：${e && e.stack ? e.stack : e}`);
  process.exit(2);
});
