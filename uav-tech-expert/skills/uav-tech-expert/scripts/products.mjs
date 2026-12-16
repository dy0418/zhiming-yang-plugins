#!/usr/bin/env node
// 产品登记表：全产品的形态分类、查询、对比、登记与体检。
//
//   node products.mjs forms                                   列出产品形态
//   node products.mjs list [--form <形态>] [--kind aircraft] [--evidence verified] [--country CN] [--max-usd 13500] [--q <关键词>]
//   node products.mjs show <产品 id>
//   node products.mjs compare <产品 id> [<产品 id>...] [--out 文件.md] [--strict] [--stale-days 90]
//   node products.mjs add <products.json> [--replace] [--root <工作区>]
//   node products.mjs check [--root <工作区>] [--stale-days 90]
//
// 内置登记表在 data/products.json；工作区 uav/registry/products.json 里的同名条目优先。
// 证据标记：verified 核（对过官方原文）、secondary 转（二手来源）、lead 线（只是线索）。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { daysBetween, fail, flags, readJson, readJsonOr, table, today, workspaceRoot, writeText } from "./lib/cli.mjs";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const TAXONOMY = readJson(join(DATA, "taxonomy.json"));
const SEED = readJson(join(DATA, "products.json"));
const SOURCES = readJson(join(DATA, "sources.json"));
const SOURCE_BY_ID = Object.fromEntries(SOURCES.sources.map((source) => [source.id, source]));
const FORMS = Object.fromEntries(TAXONOMY.forms.map((form) => [form.id, form]));
const EVIDENCE = { verified: "核", secondary: "转", lead: "线" };
const NUM_KEYS = ["mtowKg", "payloadKg", "enduranceMin", "rangeKm", "speedKmh", "windMs", "priceCny", "priceUsd", "workRateMu"];
const REGISTRY_REL = join("uav", "registry", "products.json");

const USAGE = [
  "用法：",
  "  node products.mjs forms",
  "  node products.mjs list [--form <形态>] [--kind robot] [--evidence verified] [--country CN] [--max-usd 13500] [--q <关键词>]",
  "  node products.mjs show <产品 id>",
  "  node products.mjs compare <产品 id> [<产品 id>...] [--out 文件.md] [--strict] [--stale-days 90]",
  "  node products.mjs add <products.json> [--replace] [--root <工作区>]",
  "  node products.mjs check [--root <工作区>] [--stale-days 90]",
  "",
  `形态：${TAXONOMY.forms.map((form) => `${form.id}（${form.name}）`).join("、")}`,
  `类别：${Object.entries(TAXONOMY.kinds).map(([k, v]) => `${k}（${v}）`).join("、")}`,
].join("\n");

const registryPath = (root) => join(root, REGISTRY_REL);

/** 内置登记表加上工作区登记表（同名以工作区为准） */
function loadProducts(root) {
  const own = readJsonOr(registryPath(root), { products: [] });
  const list = Array.isArray(own?.products) ? own.products : [];
  if (own && !Array.isArray(own.products)) fail([`${registryPath(root)} 里应该有 products 数组`]);
  const merged = new Map(SEED.products.map((product) => [product.id, { ...product, fromSeed: true }]));
  for (const product of list) merged.set(product.id, { ...product, fromSeed: false });
  return [...merged.values()];
}

/** 登记表条目的体检：返回问题清单 */
function problemsOf(product) {
  const problems = [];
  const at = `[${product.id ?? "缺 id"}]`;
  if (typeof product.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(product.id)) problems.push(`${at} id 只能用小写字母、数字和连字符`);
  for (const key of ["name", "vendor", "summary"]) if (typeof product[key] !== "string" || !product[key].trim()) problems.push(`${at} 缺少 ${key}`);
  if (!FORMS[product.form]) problems.push(`${at} 形态「${product.form}」不认识`);
  if (!(product.kind in TAXONOMY.kinds)) problems.push(`${at} 类别「${product.kind}」不认识`);
  if (!(product.evidence in EVIDENCE)) problems.push(`${at} 证据标记「${product.evidence}」不认识（verified、secondary、lead）`);
  if (product.evidence === "verified") {
    if (product.sourceId) {
      const source = SOURCE_BY_ID[product.sourceId];
      if (!source) problems.push(`${at} 来源「${product.sourceId}」在 sources.json 里找不到`);
      else if (source.type === "manual") problems.push(`${at} 引用的来源「${product.sourceId}」是人工核对项，不能标成已核`);
    } else if (!/^https?:\/\/\S+$/.test(product.source ?? "")) problems.push(`${at} 标成已核必须给出来源网址（source）或在 sources.json 里登记来源（sourceId）`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(product.verified ?? "")) problems.push(`${at} 标成已核必须写核验日期 verified（YYYY-MM-DD）`);
    else if (product.verified > today()) problems.push(`${at} 核验日期 ${product.verified} 晚于今天`);
  } else if (product.verified) problems.push(`${at} 证据标记不是 verified，不该带核验日期`);
  if (product.status && !(product.status in TAXONOMY.statusNames)) problems.push(`${at} 状态「${product.status}」不认识（${Object.keys(TAXONOMY.statusNames).join("、")}）`);
  for (const key of Object.keys(product.num ?? {})) {
    if (!NUM_KEYS.includes(key)) problems.push(`${at} num 里的「${key}」不认识（可用：${NUM_KEYS.join("、")}）`);
    else if (!(typeof product.num[key] === "number" && product.num[key] >= 0)) problems.push(`${at} num.${key} 应该是不小于 0 的数字`);
  }
  return problems;
}

const formName = (id) => FORMS[id]?.name ?? id ?? "未分类";
const kindName = (kind) => TAXONOMY.kinds[kind] ?? kind ?? "";
const statusName = (status) => TAXONOMY.statusNames[status] ?? "未核";
const specCell = (product, key) => (product.specs?.[key] ? String(product.specs[key]) : "—");
const num = (product, key) => (typeof product.num?.[key] === "number" ? product.num[key] : null);
const tag = (product) => `〔${EVIDENCE[product.evidence] ?? "?"}〕`;

/** 证据一栏：标记、核验日期、是否过期 */
function evidenceText(product, staleDays) {
  if (product.evidence === "verified") {
    const age = daysBetween(product.verified, today());
    if (age > staleDays) return `${tag(product)} 核验于 ${product.verified}（已过 ${age} 天，建议复核）`;
    return `${tag(product)} 核验于 ${product.verified}`;
  }
  if (product.evidence === "secondary") return `${tag(product)} 二手来源，未对官方原文`;
  return `${tag(product)} 线索，未核验`;
}

function sourceOf(product) {
  if (product.sourceId && SOURCE_BY_ID[product.sourceId]) return SOURCE_BY_ID[product.sourceId];
  if (product.source) return { title: product.sourceTitle ?? "来源", url: product.source, facts: product.sourceNote ?? "" };
  return null;
}

/** 无人机整机的参数摘要 */
function droneSummary(product) {
  const parts = [];
  if (num(product, "mtowKg") !== null) parts.push(`MTOW ${num(product, "mtowKg")} kg`);
  if (num(product, "payloadKg") !== null) parts.push(`载重 ${num(product, "payloadKg")} kg`);
  if (num(product, "enduranceMin") !== null) parts.push(`续航 ${num(product, "enduranceMin")} min`);
  if (num(product, "rangeKm") !== null) parts.push(`航程 ${num(product, "rangeKm")} km`);
  if (num(product, "priceCny") !== null) parts.push(`¥${num(product, "priceCny").toLocaleString("en-US")} 起`);
  return parts.length ? parts.join(" · ") : Object.entries(product.specs ?? {}).slice(0, 2).map(([key, value]) => `${key} ${value}`).join(" · ") || "—";
}

const otherSummary = (product) => Object.entries(product.specs ?? {}).slice(0, 2).map(([key, value]) => `${key}：${value}`).join("；") || product.summary;

const [command, ...rest] = process.argv.slice(2);
if (!command || command === "-h" || command === "--help") {
  console.log(USAGE);
  process.exit(command ? 0 : 1);
}
const args = flags(rest, { usage: USAGE, value: ["form", "kind", "evidence", "country", "max-usd", "q", "out", "root", "stale-days"], bool: ["strict", "json", "replace"] });
const staleDays = Number(args.value["stale-days"] || 90);
if (!(staleDays > 0)) fail(["--stale-days 要是正数"]);
const root = workspaceRoot(args.value.root);
const ids = args.positionals;

if (command === "forms") {
  console.log(table(["形态 id", "名称", "说明"], TAXONOMY.forms.map((form) => [form.id, form.name, form.note || "—"])));
  console.log("");
  console.log(`类别：${Object.entries(TAXONOMY.kinds).map(([k, v]) => `${k}（${v}）`).join("、")}`);
  process.exit(0);
}

const products = loadProducts(root);
const byId = new Map(products.map((product) => [product.id, product]));

if (command === "list") {
  const maxUsd = Number(args.value["max-usd"]);
  const q = args.value.q?.trim().toLowerCase() ?? "";
  const rows = products.filter((product) => {
    if (args.value.form && product.form !== args.value.form) return false;
    if (args.value.kind && product.kind !== args.value.kind) return false;
    if (args.value.evidence && product.evidence !== args.value.evidence) return false;
    if (args.value.country && product.country !== args.value.country) return false;
    if (args.value["max-usd"] && !(num(product, "priceUsd") !== null && num(product, "priceUsd") <= maxUsd)) return false;
    if (q && !JSON.stringify(product).toLowerCase().includes(q)) return false;
    return true;
  });
  if (args.bool.json) {
    console.log(JSON.stringify(rows, null, 2));
    process.exit(0);
  }
  console.log(`共 ${rows.length} 条（登记表合计 ${products.length} 条；证据标记：核=对过官方原文，转=二手来源，线=只是线索）。`);
  console.log("");
  console.log(table(["id", "名称", "厂商", "形态", "类别", "关键参数", "价格", "状态", "证据", "核验"], rows.map((product) => [
    product.id,
    product.name,
    product.vendor,
    formName(product.form),
    kindName(product.kind),
    product.kind === "aircraft" ? droneSummary(product) : otherSummary(product),
    specCell(product, "价格"),
    statusName(product.status),
    tag(product),
    product.verified ?? "—",
  ])));
  console.log("");
  console.log("「线」和「转」的条目用之前必须打开官方页核对，再用 add 登记成「核」。看单条：node products.mjs show <id>");
  process.exit(0);
}

if (command === "show") {
  if (!ids.length) fail(["show 需要产品 id。", USAGE]);
  const product = byId.get(ids[0]);
  if (!product) fail([`登记表里没有「${ids[0]}」。用 list 查，或用 add 登记。`]);
  const source = sourceOf(product);
  const lines = [
    `# ${product.name}（${product.id}）`,
    "",
    `**厂商：** ${product.vendor}　**国家或地区：** ${product.country || "—"}　**形态：** ${formName(product.form)}　**类别：** ${kindName(product.kind)}`,
    `**状态：** ${statusName(product.status)}　**证据：** ${evidenceText(product, staleDays)}`,
    "",
    product.summary,
    "",
    table(["参数", "数值"], Object.entries(product.specs ?? {}).map(([key, value]) => [key, value])),
    "",
    product.openness ? `**开放程度：** ${product.openness}` : "",
    source ? `**来源：** ${source.title}（${source.type === "manual" ? "需人工打开" : source.url}）` : "**来源：** 未登记",
    source?.facts ? `**核对时读到的内容：** ${source.facts}` : "",
    product.checkUrl && !source ? `**去哪核对：** ${product.checkUrl || "搜索厂商官网"}` : "",
    "",
    product.evidence === "verified" ? "参数是厂商官方页面的标注值，测试条件以厂商说明为准；做采购决定前确认现行的价格与交付周期。" : "这条没有对过官方原文，不能直接写进选型结论。",
  ].filter((line) => line !== "");
  console.log(lines.join("\n"));
  process.exit(0);
}

if (command === "compare") {
  if (ids.length < 2) fail(["compare 至少给两个产品 id。", USAGE]);
  const chosen = ids.map((id) => byId.get(id) ?? null);
  const missing = ids.filter((_, index) => !chosen[index]);
  if (missing.length) fail([`登记表里没有：${missing.join("、")}。用 list 查，或用 add 登记后再比。`]);
  const keys = [...new Set(chosen.flatMap((product) => Object.keys(product.specs ?? {})))];
  const head = ["项目", ...chosen.map((product) => product.name)];
  const rows = [
    ["厂商", ...chosen.map((product) => product.vendor)],
    ["国家或地区", ...chosen.map((product) => product.country || "—")],
    ["形态", ...chosen.map((product) => formName(product.form))],
    ["状态", ...chosen.map((product) => statusName(product.status))],
    ["定位", ...chosen.map((product) => product.summary)],
    ...keys.map((key) => [key, ...chosen.map((product) => specCell(product, key))]),
    ["证据", ...chosen.map((product) => evidenceText(product, staleDays))],
  ];
  const checklist = chosen.map((product, index) => {
    const source = sourceOf(product);
    const where = source ? `${source.title}：${source.type === "manual" ? "需人工打开" : source.url}` : product.checkUrl || "搜索厂商官网";
    if (product.evidence === "verified") return `- ${product.name}：${evidenceText(product, staleDays)}。来源：${where}`;
    return `- ${product.name}：${evidenceText(product, staleDays)}。写进选型结论前先打开 ${where}，核对${product.kind === "aircraft" ? "价格、载重、续航、交付周期、售后服务" : "版本、许可、维护状态"}，再用 add 登记成「核」`;
  });
  const unverified = chosen.filter((product) => product.evidence !== "verified" || daysBetween(product.verified, today()) > staleDays);
  const lines = [
    `# 产品对比：${chosen.map((product) => product.name).join(" / ")}`,
    "",
    table(head, rows),
    "",
    "## 核验清单",
    "",
    ...checklist,
    "",
    "## 读表提示",
    "",
    "- 参数是各厂商官方页面的标注值。测试条件（负载、速度、地面、温度、电池状态）各不相同，不能当成同一条件下的横向测试结果。",
    "- 「—」表示登记表里没有这项，不等于产品没有这个能力。",
    unverified.length ? `- 有 ${unverified.length} 款的参数未核验或已过期：结论里只能把它们列为「待核候选」，不能写成推荐。` : "- 几款的参数都在有效期内，可以进入打分与推荐。",
    "",
    `由 products.mjs compare 于 ${today()} 生成。`,
    "",
  ];
  const text = lines.join("\n");
  if (args.value.out) {
    if (existsSync(args.value.out)) fail([`输出文件已存在：${args.value.out}（换个文件名，或先删掉旧文件）`]);
    writeText(args.value.out, text);
    console.log(`已写入：${resolve(args.value.out)}`);
  } else {
    console.log(text);
  }
  if (args.bool.strict && unverified.length) fail([`有 ${unverified.length} 款产品未核验或已过期：${unverified.map((product) => product.name).join("、")}`], "未通过核验：");
  process.exit(0);
}

if (command === "add") {
  if (!ids.length) fail(["add 需要一个 JSON 文件，里面是 { \"products\": [ ... ] }。", USAGE]);
  const file = readJson(resolve(ids[0]), "登记文件");
  const incoming = Array.isArray(file) ? file : file.products;
  if (!Array.isArray(incoming) || !incoming.length) fail(["登记文件里要有非空的 products 数组"]);
  const problems = incoming.flatMap(problemsOf);
  const dupes = incoming.filter((product, index) => incoming.findIndex((other) => other.id === product.id) !== index).map((product) => product.id);
  if (dupes.length) problems.push(`登记文件里 id 重复：${[...new Set(dupes)].join("、")}`);
  const existing = incoming.filter((product) => byId.has(product.id));
  if (existing.length && !args.bool.replace) {
    fail(
      [
        `这些 id 已经在登记表里：${existing.map((product) => `${product.id}（${byId.get(product.id).fromSeed ? "内置" : "工作区"}）`).join("、")}`,
        "要覆盖就加 --replace：内置条目会被工作区登记表里的同名条目盖住。",
      ],
      "重复登记："
    );
  }
  if (problems.length) fail(problems, "登记文件有问题：");
  const path = registryPath(root);
  const kept = readJsonOr(path, { products: [] }).products.filter((product) => !incoming.some((item) => item.id === product.id));
  kept.push(...incoming);
  writeText(path, `${JSON.stringify({ note: "工作区产品登记表，由 products.mjs add 写入。同名条目优先于插件内置登记表。", updatedAt: new Date().toISOString(), products: kept }, null, 2)}\n`);
  console.log(`已登记 ${incoming.length} 条：${incoming.map((product) => `${product.id}（${EVIDENCE[product.evidence]}）`).join("、")}`);
  console.log(`登记表：${path}`);
  if (incoming.some((product) => product.evidence !== "verified")) console.log("其中的线索或二手条目不能直接写进选型结论，核验后再用 add --replace 更新成「核」。");
  process.exit(0);
}

if (command === "check") {
  const own = existsSync(registryPath(root)) ? readJson(registryPath(root), "工作区登记表").products : [];
  const ownProblems = own.flatMap(problemsOf);
  const stale = products.filter((product) => product.evidence === "verified" && daysBetween(product.verified, today()) > staleDays);
  const counts = products.reduce((acc, product) => ({ ...acc, [product.evidence]: (acc[product.evidence] ?? 0) + 1 }), {});
  console.log(`登记表合计 ${products.length} 条：核 ${counts.verified ?? 0}、转 ${counts.secondary ?? 0}、线 ${counts.lead ?? 0}。工作区登记 ${own.length} 条。`);
  console.log(`内置登记表的快照日期：${SEED.snapshotDate}；来源清单的快照日期：${SOURCES.snapshotDate}。`);
  if (ownProblems.length) console.log(`\n工作区登记表有 ${ownProblems.length} 处问题：\n${ownProblems.map((text) => `  - ${text}`).join("\n")}`);
  if (stale.length) console.log(`\n有 ${stale.length} 条的核验已超过 ${staleDays} 天：${stale.map((product) => `${product.id}（${product.verified}）`).join("、")}\n  先运行 node verify.mjs 复核来源，再更新这些条目的 verified 日期。`);
  if (!ownProblems.length && !stale.length) console.log("登记表格式没有问题，核验日期都在有效期内。");
  process.exit(ownProblems.length ? 1 : 0);
}

fail([`不认识的命令「${command}」。`, USAGE]);
