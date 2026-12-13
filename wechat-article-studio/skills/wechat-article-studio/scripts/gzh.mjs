#!/usr/bin/env node
// 公众号内容创作专家的命令行工具。子命令：titles、corpus、format、audit、cover、status。
// 标准输出一律是 JSON。退出码：0 正常；2 用法或环境错误；3 机审需修改或有封面渲染失败。
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { auditArticle, renderAuditMarkdown } from "./lib/audit.mjs";
import { buildCovers, listCovers } from "./lib/cover.mjs";
import { defaultCorpusPath, displayPath, fail, isDirectory, listDir, parseArgs, print, readText, runMain, workspaceRoot, writeText } from "./lib/cli.mjs";
import { VIRAL_READS, appendRecords, dropDuplicates, filterRecords, importFile, normalizeRecord, readCorpus, summarize } from "./lib/corpus.mjs";
import { loadLibrary } from "./lib/features.mjs";
import { formatArticle, loadThemes, resolveTheme } from "./lib/format.mjs";
import { parseMarkdown } from "./lib/markdown.mjs";
import { prepareContext, readTitles, renderTitlesMarkdown, scoreTitles } from "./lib/score.mjs";
import { compactTitle } from "./lib/text.mjs";

const USAGE = [
  "用法：node gzh.mjs <命令> [参数]",
  "",
  "  titles <titles.json|titles.md> [--category 类目] [--corpus 样本库] [--out titles.md] [--topic 标题]",
  "      给候选标题打分排序：爆款要素、风险、同类爆款画像、数据校正",
  "  corpus add --title \"标题\" [--category 类目] [--reads 10w+] [--account 公众号] [--mine] [--url 链接] [--date 2026-12-13]",
  "  corpus add-file <文件> [--viral] [--reads 10w+] [--category 类目] [--account 公众号] [--source 来源] [--mine] [--dry-run]",
  "  corpus stats [--category 类目] [--mine]",
  "  corpus list [--category 类目] [--mine] [--limit 50]",
  "  format <article.md> [--theme clean] [--links plain|show|keep] [--out article.html] [--keep-title]",
  "      把正文渲染成可以直接粘贴进公众号编辑器的 HTML",
  "  audit <article.md> [--type emotion|howto|story|news|deep] [--title \"标题\"] [--against 原稿.md] [--out-dir 目录]",
  "      机审：词表、基础指标、标题、需核实的事实性断言、与原稿的重合度",
  "  cover build <cover.json> [--ratio 2.35|1] [--only A,B] [--scale 2] [--browser 路径] [--out 目录] [--keep-build]",
  "  cover list",
  "  status [项目目录]",
  "",
  "样本库默认在 <工作区>/gzh/corpus.jsonl，所有命令都可以用 --corpus 另行指定。",
].join("\n");

const STAGES = [
  { id: "brief", name: "定位", files: ["brief.md"] },
  { id: "research", name: "找样本", files: ["research.md"], optional: true },
  { id: "titles", name: "标题", files: ["titles.md"] },
  { id: "article", name: "正文", files: ["article.md"] },
  { id: "format", name: "排版", files: ["article.html"] },
  { id: "audit", name: "审核", files: ["audit-report.md"] },
  { id: "cover", name: "封面", files: ["covers/preview.html"] },
  { id: "publish", name: "发布清单", files: ["publish-checklist.md"] },
];

/** 进度：已完成的阶段，以及最后一个已完成阶段之后的第一个待办阶段。 */
function projectStatus(dir) {
  const done = [];
  const finished = STAGES.map((stage) => stage.files.every((file) => existsSync(join(dir, file))));
  let next = null;
  let lastDone = -1;
  STAGES.forEach((stage, index) => {
    if (!finished[index]) return;
    done.push(stage.name);
    lastDone = index;
  });
  for (let index = Math.max(lastDone, 0); index < STAGES.length; index += 1) {
    if (!STAGES[index].optional && !finished[index]) {
      next = STAGES[index].name;
      break;
    }
  }
  return { done, next };
}

function cmdTitles(args) {
  const { values, positionals } = parseArgs(args, {
    flags: { category: "string", corpus: "string", out: "string", topic: "string" },
    minPositionals: 1,
    maxPositionals: 1,
    usage: USAGE,
  });
  const file = resolve(positionals[0]);
  const source = readTitles(file, readText);
  if (source.error) return fail(source.error);
  if (!source.titles.length) return fail(`${displayPath(file)} 里没有读到标题`);
  const { library, features, boosts, formulas } = loadLibrary();
  const corpusPath = resolve(values.corpus || defaultCorpusPath());
  const records = readCorpus(corpusPath);
  const { matched, how } = filterRecords(records, { category: values.category });
  const prepared = prepareContext(matched, { boosts });
  const result = scoreTitles(source.titles, { library, features, boosts, formulas, lifts: prepared.lifts, shrink: prepared.shrink });
  const report = {
    ok: true,
    note: "爆款潜力指数是排序和解释用的启发式分数，不是阅读量预测。A ≥75 优先采用，B 65—74 可用，C 50—64 平庸，D 低于 50 不建议。",
    input: displayPath(file),
    titles: [...result.items].sort((a, b) => a.rank - b.rank),
    duplicates: result.duplicates,
    corpus: {
      path: displayPath(corpusPath),
      exists: existsSync(corpusPath),
      total: records.length,
      category: values.category || "",
      how,
      matched: matched.length,
      profile: prepared.profile,
      adjustment: prepared.adjustment,
    },
  };
  if (values.out) {
    const out = resolve(values.out);
    writeText(out, renderTitlesMarkdown(report, { topic: values.topic }));
    report.out = displayPath(out);
  }
  print(report);
  return 0;
}

function cmdCorpus(args) {
  const [sub, ...rest] = args;
  const pathOf = (values) => resolve(values.corpus || defaultCorpusPath());
  if (sub === "add") {
    const { values } = parseArgs(rest, {
      flags: {
        title: "string",
        category: "string",
        account: "string",
        url: "string",
        date: "string",
        reads: "string",
        likes: "string",
        looks: "string",
        shares: "string",
        source: "string",
        note: "string",
        mine: "boolean",
        viral: "boolean",
        corpus: "string",
      },
      usage: USAGE,
    });
    if (!values.title || !values.title.trim()) return fail(`corpus add 需要 --title "标题"\n\n${USAGE}`);
    const path = pathOf(values);
    const result = normalizeRecord({ ...values }, { defaults: { viral: values.viral } });
    if (result.error) return fail(result.error);
    const existing = readCorpus(path).find((record) => compactTitle(record.title) === compactTitle(result.record.title));
    if (existing) {
      print({ ok: true, added: false, reason: "样本库里已经有这条", existing, corpus: displayPath(path) });
      return 0;
    }
    appendRecords(path, [result.record]);
    print({ ok: true, added: true, sample: result.record, warnings: result.warnings, corpus: displayPath(path) });
    return 0;
  }
  if (sub === "add-file") {
    const { values, positionals } = parseArgs(rest, {
      flags: {
        viral: "boolean",
        reads: "string",
        category: "string",
        account: "string",
        url: "string",
        date: "string",
        source: "string",
        mine: "boolean",
        corpus: "string",
        "dry-run": "boolean",
      },
      minPositionals: 1,
      maxPositionals: 1,
      usage: USAGE,
    });
    const file = resolve(positionals[0]);
    const path = pathOf(values);
    const loaded = importFile(file, {
      viral: values.viral,
      reads: values.reads,
      category: values.category,
      account: values.account,
      url: values.url,
      date: values.date,
      source: values.source,
      mine: values.mine,
    });
    const known = readCorpus(path);
    const { fresh, skipped } = dropDuplicates(loaded.records, known);
    const dryRun = Boolean(values["dry-run"]);
    if (!dryRun && fresh.length) appendRecords(path, fresh);
    print({
      ok: !loaded.errors.length,
      file: displayPath(file),
      corpus: displayPath(path),
      found: loaded.records.length + loaded.errors.length,
      added: dryRun ? 0 : fresh.length,
      wouldAdd: fresh.length,
      skipped,
      errors: loaded.errors,
      warnings: loaded.warnings,
      samples: fresh.slice(0, 8).map((record) => `${record.title}｜阅读 ${record.reads === null ? "未标注" : record.reads}`),
      dryRun,
    });
    return loaded.errors.length ? 2 : 0;
  }
  if (sub === "stats") {
    const { values } = parseArgs(rest, { flags: { category: "string", mine: "boolean", corpus: "string", "min-reads": "number" }, usage: USAGE });
    const path = pathOf(values);
    const records = readCorpus(path);
    const { boosts } = loadLibrary();
    const summary = summarize(records, {
      category: values.category,
      mine: values.mine,
      boosts,
      minReads: values["min-reads"] === undefined ? VIRAL_READS : values["min-reads"],
    });
    print({ ok: true, corpus: displayPath(path), exists: existsSync(path), ...summary });
    return 0;
  }
  if (sub === "list") {
    const { values } = parseArgs(rest, { flags: { category: "string", mine: "boolean", corpus: "string", limit: "number" }, usage: USAGE });
    const path = pathOf(values);
    const records = readCorpus(path);
    const { matched, how } = filterRecords(records, { category: values.category, mine: values.mine });
    const limit = values.limit === undefined ? 50 : values.limit;
    const samples = matched.slice(-limit).reverse().map((record) => ({
      id: record.id,
      title: record.title,
      category: record.category,
      account: record.account,
      reads: record.reads,
      readsLabel: record.readsLabel,
      mine: record.mine,
      date: record.date,
      source: record.source,
    }));
    print({ ok: true, corpus: displayPath(path), total: records.length, matched: matched.length, how, samples });
    return 0;
  }
  return fail(`corpus 后面要跟 add、add-file、stats、list 之一\n\n${USAGE}`);
}

function cmdFormat(args) {
  const { values, positionals } = parseArgs(args, {
    flags: { theme: "string", out: "string", links: "string", width: "number", "keep-title": "boolean" },
    minPositionals: 1,
    maxPositionals: 1,
    usage: USAGE,
  });
  const file = resolve(positionals[0]);
  const themes = loadThemes();
  const theme = resolveTheme(themes, values.theme || "clean");
  const result = formatArticle(parseMarkdown(readText(file)), {
    theme,
    linkMode: values.links || "plain",
    baseDir: dirname(file),
    keepTitle: Boolean(values["keep-title"]),
    width: values.width || 677,
  });
  const out = resolve(values.out || join(dirname(file), "article.html"));
  writeText(out, result.html);
  print({
    ok: true,
    out: displayPath(out),
    title: result.title,
    theme: theme.id,
    themeName: theme.name,
    links: values.links || "plain",
    stats: result.stats,
    linkList: result.links,
    images: result.images.map((image) => ({ src: image.src, ok: image.ok, embedded: image.ok && !image.external, bytes: image.bytes, reason: image.reason || "" })),
    warnings: result.warnings,
  });
  return 0;
}

function cmdAudit(args) {
  const { values, positionals } = parseArgs(args, {
    flags: { title: "string", type: "string", against: "string", "out-dir": "string" },
    minPositionals: 1,
    maxPositionals: 1,
    usage: USAGE,
  });
  const file = resolve(positionals[0]);
  const lib = loadLibrary();
  if (values.type && !lib.library.norms[values.type]) {
    return fail(`--type 只能是 ${Object.entries(lib.library.norms)
      .map(([key, norm]) => `${key}（${norm.label}）`)
      .join("、")}`);
  }
  const report = auditArticle({
    markdown: readText(file),
    title: values.title,
    type: values.type,
    against: values.against ? readText(resolve(values.against)) : null,
    lib,
  });
  const outDir = resolve(values["out-dir"] || dirname(file));
  writeText(join(outDir, "audit.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeText(join(outDir, "audit-machine.md"), renderAuditMarkdown(report));
  print({ ...report, article: displayPath(file), outDir: displayPath(outDir), report: "audit-machine.md", json: "audit.json" });
  return report.verdict === "pass" ? 0 : 3;
}

function cmdCover(args) {
  const [sub, ...rest] = args;
  if (sub === "list") {
    print({ ok: true, ...listCovers() });
    return 0;
  }
  if (sub === "build") {
    const { values, positionals } = parseArgs(rest, {
      flags: { out: "string", only: "string", ratio: "string", scale: "number", browser: "string", "keep-build": "boolean" },
      minPositionals: 1,
      maxPositionals: 1,
      usage: USAGE,
    });
    const scale = values.scale === undefined ? 2 : values.scale;
    if (!(scale >= 0.25 && scale <= 3)) return fail("--scale 应在 0.25 到 3 之间");
    const report = buildCovers({
      specPath: resolve(positionals[0]),
      outDir: values.out,
      only: values.only,
      ratio: values.ratio,
      scale,
      browserPath: values.browser,
      keepBuild: Boolean(values["keep-build"]),
    });
    print({
      ...report,
      out: displayPath(report.out),
      covers: report.covers.map((cover) => ({ ...cover, file: displayPath(join(report.out, cover.file)) })),
    });
    return report.ok ? 0 : 3;
  }
  return fail(`cover 后面要跟 build 或 list\n\n${USAGE}`);
}

function cmdStatus(args) {
  const { values, positionals } = parseArgs(args, { flags: {}, maxPositionals: 1, usage: USAGE });
  const root = join(workspaceRoot(), "gzh");
  if (positionals.length) {
    const dir = resolve(positionals[0]);
    if (!isDirectory(dir)) return fail(`目录不存在：${displayPath(dir)}`);
    const status = projectStatus(dir);
    return { code: 0, report: { ok: true, project: displayPath(dir), ...status, stages: STAGES.map((stage) => ({ id: stage.id, name: stage.name, files: stage.files, done: stage.files.every((file) => existsSync(join(dir, file))) })) } };
  }
  const projects = listDir(root)
    .filter((name) => isDirectory(join(root, name)))
    .map((name) => ({ name, dir: displayPath(join(root, name)), ...projectStatus(join(root, name)) }));
  const corpusPath = defaultCorpusPath();
  const records = readCorpus(corpusPath);
  return {
    code: 0,
    report: {
      ok: true,
      root: displayPath(root),
      projects,
      corpus: {
        path: displayPath(corpusPath),
        exists: existsSync(corpusPath),
        total: records.length,
        viral: records.filter((record) => record.reads !== null && record.reads >= VIRAL_READS).length,
      },
    },
  };
}

const COMMANDS = {
  titles: cmdTitles,
  corpus: cmdCorpus,
  format: cmdFormat,
  audit: cmdAudit,
  cover: cmdCover,
  status: cmdStatus,
};

async function main() {
  const [name, ...args] = process.argv.slice(2);
  if (!name || name === "help" || name === "--help" || name === "-h") {
    print({ ok: true, usage: USAGE });
    return 0;
  }
  const command = COMMANDS[name];
  if (!command) return fail(`不认识的命令「${name}」\n\n${USAGE}`);
  const outcome = await command(args);
  if (outcome && typeof outcome === "object" && outcome.report) {
    print(outcome.report);
    return outcome.code;
  }
  return outcome;
}

runMain(main);
