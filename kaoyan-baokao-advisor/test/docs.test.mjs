// 文档与代码是否同步：清单、文件卫生、文档提到的文件与命令、文档里的数字、示例的叙事。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { spawnSync } from "node:child_process";
import { root, skill, scripts, refs, listFiles, runJson, write, tmp, near } from "./helpers.mjs";
import { QUOTES, RULE_SOURCE, NOTICE_SOURCE, nationalLine } from "../skills/kaoyan-baokao-advisor/scripts/lib/rules.mjs";
import { DEFAULTS, GAMMA, GOAL_WEIGHTS, VALUE_DIMS } from "../skills/kaoyan-baokao-advisor/scripts/lib/model.mjs";

const NAME = "kaoyan-baokao-advisor";
const read = (file) => readFileSync(file, "utf8");
const manifest = JSON.parse(read(join(root, ".zcode-plugin", "plugin.json")));
const mdFiles = [join(skill, "SKILL.md"), join(root, "README.md"), ...listFiles(refs).filter((f) => f.endsWith(".md")).map((f) => join(refs, f))];
// 技能运行时才会生成的文件，文档里提到但仓库里不该有
const ARTIFACTS = new Set(["pool.json", "adjust.json", "tiaoji-plan.md", "baokao-report.md", "baokao-report.pptx", "baokao-report.deck.json"]);

test("清单：名称、目录、版本、描述、技能目录互相对得上", () => {
  assert.equal(manifest.name, NAME);
  assert.equal(basename(root), NAME);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.skills, "./skills");
  const skillFile = join(skill, "SKILL.md");
  assert.ok(existsSync(skillFile));
  assert.equal(basename(skill), NAME);
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(read(skillFile));
  assert.ok(fm, "SKILL.md 没有 frontmatter");
  assert.match(fm[1], new RegExp(`^name: ${NAME}$`, "m"));
  assert.match(fm[1], /^description: ".{80,}"$/m);
  assert.equal(manifest.description_i18n["zh-CN"], manifest.description);
  assert.ok(manifest.description_i18n.en.length > 200);
  const pkg = JSON.parse(read(join(root, "package.json")));
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.mjs"');
  assert.match(read(join(root, "README.md")), new RegExp(`# .*（${NAME}）`));
});

test("文件卫生：语法、JSON、不可见字符、草稿残留、多余的文件", () => {
  const files = listFiles(root);
  for (const f of [".zcode-plugin/plugin.json", "package.json", "README.md", `skills/${NAME}/SKILL.md`, `skills/${NAME}/data/disciplines.json`, `skills/${NAME}/data/national-lines.json`, `skills/${NAME}/scripts/analyze.mjs`, `skills/${NAME}/scripts/build-deck.mjs`, `skills/${NAME}/scripts/lib/cli.mjs`, `skills/${NAME}/scripts/lib/rules.mjs`, `skills/${NAME}/scripts/lib/model.mjs`]) {
    assert.ok(files.includes(f), `缺少 ${f}`);
  }
  // 关键词拆开写，免得这个测试文件自己命中自己
  const marker = new RegExp(["\\b(" + "TO" + "|" + "FIX" + ")DO\\b", "FIX" + "ME", "Hm" + "m", "Wai" + "t,", "Let " + "me ", "I n" + "eed ", "void " + "raw;"].join("|"));
  for (const f of files) {
    const file = join(root, f);
    if (f.endsWith(".mjs")) {
      const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      assert.equal(r.status, 0, `${f} 语法错误：${r.stderr}`);
    }
    if (/\.(mjs|json|md)$/.test(f)) {
      const text = read(file);
      assert.ok(!/[\u200B-\u200F\u2060]/.test(text), `${f} 有不可见字符`);
      assert.ok(!text.slice(1).includes("\uFEFF"), `${f} 文件中间有 BOM`);
      assert.ok(!text.includes("\r"), `${f} 有 CRLF 换行`);
      assert.ok(!marker.test(text), `${f} 有草稿残留`);
    }
    if (f.endsWith(".json")) JSON.parse(read(file));
    assert.ok(!/\.(tmp|bak|log|pptx|pdf|lock)$/.test(f) && !f.includes("~"), `插件目录里有多余的文件：${f}`);
  }
  for (const f of listFiles(join(root, "test"))) assert.ok(f === "helpers.mjs" || f === "run.mjs" || f.endsWith(".test.mjs"), `test 目录里有意外的文件：${f}`);
});

test("文档里提到的文件都存在，每个参考文件都被文档提到", () => {
  let count = 0;
  const mentioned = new Set();
  for (const file of mdFiles) {
    for (const m of read(file).matchAll(/`([\w.\-/]+\.(?:md|json|mjs))`/g)) {
      const token = m[1];
      if (token.startsWith("<") || token.startsWith(".") || ARTIFACTS.has(basename(token))) continue; // 占位符、纯扩展名、运行时才生成的文件
      const candidates = [join(skill, token), join(root, token), join(refs, basename(token)), join(scripts, basename(token)), join(skill, "data", basename(token)), join(root, "test", basename(token))];
      const hit = candidates.find((p) => existsSync(p));
      assert.ok(hit, `${basename(file)} 提到的 ${token} 不存在`);
      mentioned.add(hit);
      count += 1;
    }
  }
  assert.ok(count >= 25, `只找到 ${count} 个文件引用`);
  for (const f of listFiles(refs)) assert.ok(mentioned.has(join(refs, f)), `references/${f} 没有被任何文档提到`);
  const text = mdFiles.map(read).join("\n");
  for (const name of ["analyze.mjs", "build-deck.mjs"]) assert.ok(text.includes(name), `${name} 没有被文档提到`);
});

test("文档里的每条命令都能跑", (t) => {
  const csvBlock = /```csv\n([\s\S]*?)```/.exec(read(join(refs, "input-spec.md")));
  assert.ok(csvBlock, "input-spec.md 里应有 csv 代码块");
  const csv = write("docs-bands.csv", csvBlock[1]);
  const subs = [
    ["<本技能目录>", skill],
    ["<报考池.json>", join(refs, "pool-example.json")],
    ["<调剂.json>", join(refs, "adjust-example.json")],
    ["<逐人数据.csv>", csv],
    ["<报告>.deck.json", join(refs, "deck-example.json")],
    ["<报告>.pptx", join(tmp, "docs-report.pptx")],
    ["--file 调剂.json", `--file "${join(refs, "adjust-example.json")}"`],
    ["--file 逐人数据.csv", `--file "${csv}"`],
    ["--code 代码", "--code 081200"],
    ["--year 年份", "--year 2026"],
    ["[--zone B]", ""],
  ];
  const executed = [];
  const skipped = [];
  const broken = [];
  for (const file of mdFiles) {
    for (const m of read(file).matchAll(/node "<本技能目录>\/scripts\/(?:analyze|build-deck)\.mjs"[^`\n]*/g)) {
      let line = m[0];
      for (const [from, to] of subs) line = line.split(from).join(to);
      if (/<[^>]+>/.test(line) || line.includes("…")) {
        skipped.push(`${basename(file)}: ${line}`);
        continue;
      }
      const args = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((x) => x[1] ?? x[2]).slice(1);
      const r = spawnSync(process.execPath, args, { encoding: "utf8", cwd: tmp, timeout: 120000 });
      if (r.status !== 0) broken.push(`${basename(file)}: ${line}\n${r.stderr || r.stdout}`);
      else executed.push(line);
    }
  }
  console.log(`  文档命令：执行 ${executed.length}，跳过 ${skipped.length}，出错 ${broken.length}`);
  for (const s of skipped) console.log(`  跳过：${s}`);
  for (const b of broken) console.log(`  出错：${b}`);
  if (broken.length === 1 && /找不到 pptxgenjs/.test(broken[0]) && executed.length >= 10) return t.skip("未安装 pptxgenjs，跳过 PPT 生成命令");
  assert.deepEqual(broken, []);
  assert.deepEqual(skipped, []);
  assert.ok(executed.length >= 11, `只执行了 ${executed.length} 条`);
});

test("文档里的代码块：JSON 能解析，CSV 能被脚本读取", () => {
  const counts = { json: 0, csv: 0 };
  for (const file of mdFiles) {
    for (const m of read(file).matchAll(/```(json|csv)\n([\s\S]*?)```/g)) {
      if (m[1] === "json") JSON.parse(m[2]);
      else assert.equal(runJson("analyze.mjs", ["bands", "--file", write(`block-${counts.csv}.csv`, m[2]), "--json"]).total, 10);
      counts[m[1]] += 1;
    }
  }
  assert.equal(counts.csv, 1);
});

test("三个示例文件能解析，关键字段齐全", () => {
  const pool = JSON.parse(read(join(refs, "pool-example.json")));
  assert.equal(pool.meta.cycle, "2028");
  assert.ok(pool.profile.est && pool.profile.est.length === 3);
  assert.ok(pool.candidates.length >= 5);
  for (const c of pool.candidates) for (const key of ["id", "school", "major", "code", "years"]) assert.ok(c[key] !== undefined, `${c.id} 缺 ${key}`);
  assert.match(pool.meta.note, /虚构/);
  const adjust = JSON.parse(read(join(refs, "adjust-example.json")));
  assert.ok(["2024", "2025", "2026"].includes(String(adjust.year)));
  assert.ok(adjust.options.length >= 3);
  assert.match(adjust.note, /虚构/);
  const deck = JSON.parse(read(join(refs, "deck-example.json")));
  assert.match(deck.meta.preparedBy, /虚构/);
});

test("规则底座：引文逐字一致，示例的数字和内置表一致", () => {
  const md = read(join(refs, "exam-rules.md"));
  for (const [key, quote] of Object.entries(QUOTES)) assert.ok(md.includes(quote), `${key} 的引文和规则底座不一致`);
  assert.ok(md.includes(RULE_SOURCE.url) && md.includes(NOTICE_SOURCE.url));
  assert.ok(md.includes(RULE_SOURCE.document));
  const m = /示例：(\d{4}) 年(一区|二区) 工学\[08\] 其他学科专业 总分 (\d+)，单科 (\d+)，单科 (\d+)/.exec(md);
  assert.ok(m, "规则底座里应有国家线的示例行");
  const line = nationalLine("081200", m[1], m[2] === "一区" ? "A" : "B");
  assert.deepEqual([line.total, line.sub100, line.subOver100], [Number(m[3]), Number(m[4]), Number(m[5])]);
  for (const date of ["2026-02-28", "2025-02-24", "2024-03-12"]) assert.ok(md.includes(date), date);
  for (const tag of ["〔核〕", "〔转〕", "〔待核〕"]) assert.ok(md.includes(tag), tag);
  assert.match(md, /没有“同一学科门类范围内”和“全国统一命题科目必须相同”的表述/); // 提醒旧印象已经过时
});

test("方法论和示例里的数字与代码一致", () => {
  const pct = (x) => `${Math.round(x * 100)}%`;
  const md = read(join(refs, "methodology.md"));
  assert.ok(md.includes(`把握低于 ${pct(DEFAULTS.climb)} 是冲刺`), "冲刺线");
  assert.ok(md.includes(`${pct(DEFAULTS.safe)} 以上是稳妥`), "稳妥线");
  assert.ok(md.includes(`稳健 ${GAMMA["稳健"]}，均衡 ${GAMMA["均衡"]}，进取 ${GAMMA["进取"]}`), "指数");
  const names = VALUE_DIMS.map((d) => d[1]);
  assert.ok(md.includes(`| 读研目的 | ${names.join(" | ")} |`), "价值维度的表头");
  const rows = md.split("\n").filter((l) => /^\| (读博|就业|资格|转行|未说明)[^|]*\|/.test(l));
  assert.equal(rows.length, 5);
  for (const row of rows) {
    const cells = row.split("|").map((s) => s.trim()).filter(Boolean);
    const goal = /^(读博|就业|资格|转行|未说明)/.exec(cells[0])[1]; // 「资格（考公、落户、文凭）」只取前面的词
    const weights = cells.slice(1);
    VALUE_DIMS.forEach(([key], i) => assert.equal(Number(weights[i]), (GOAL_WEIGHTS[goal] || {})[key] ?? 1, `${goal} ${names[i]}`));
  }
  const deck = JSON.parse(read(join(refs, "deck-example.json")));
  assert.ok(deck.sources.assumptions.includes(`上浮 ${DEFAULTS.cushionDefault} 分、再上浮 ${DEFAULTS.spreadDefault} 分`), "示例的假设：缺数据时的上浮");
  assert.ok(deck.sources.assumptions.includes(`波动下限 ${DEFAULTS.sigmaFloor} 分`), "示例的假设：波动下限");
  assert.ok(deck.sources.assumptions.includes(`把握低于 ${pct(DEFAULTS.climb)} 算冲刺，${pct(DEFAULTS.safe)} 以上算稳妥`), "示例的假设：档位");
});

test("示例 PPT 的数字来自测算，叙事跟着数字走", () => {
  const deck = JSON.parse(read(join(refs, "deck-example.json")));
  const pool = JSON.parse(read(join(refs, "pool-example.json")));
  const by = Object.fromEntries(runJson("analyze.mjs", ["--json", "assess", "--pool", join(refs, "pool-example.json")]).results.map((c) => [c.id, c]));
  const round1 = (x) => Math.round(x * 10) / 10;
  for (const item of [...deck.compare.items, ...deck.position.items]) {
    const c = by[item.id];
    assert.equal(c.status, "ok", item.id);
    assert.ok(near(item.line, round1(c.anchors.line), 1e-9), `${item.id} 的预计复试线`);
    assert.ok(near(item.avg, round1(c.anchors.avg), 1e-9), `${item.id} 的稳妥分`);
    assert.ok(Math.abs(item.p - c.p.total * 100) <= 1, `${item.id} 的把握 ${item.p} 与测算 ${c.p.total} 对不上`);
    assert.equal(item.band, c.band);
    if (item.confidence) assert.equal(item.confidence, c.confidence);
  }
  for (const item of deck.position.items) assert.deepEqual([item.low, item.exp, item.high], [by[item.id].score.low, by[item.id].score.exp, by[item.id].score.high]);
  for (const item of deck.compare.items) if (item.est != null) assert.equal(item.est, by[item.id].score.exp);
  const first = by[deck.verdict.first.id];
  const backup = by[deck.verdict.backup.id];
  assert.ok(Math.abs(deck.verdict.first.p - first.p.total * 100) <= 1);
  assert.ok(Math.abs(deck.verdict.first.pLow - first.p.low * 100) <= 1);
  assert.ok(Math.abs(deck.verdict.first.pHigh - first.p.high * 100) <= 1);
  assert.equal(deck.verdict.first.band, first.band);
  // 封面说「模考能稳在 N 分」，N 就是备选的乐观分；切换条件里也是这个数
  assert.ok(deck.meta.headline.includes(String(backup.score.high)), deck.meta.headline);
  assert.ok(deck.verdict.backup.switch.includes(String(backup.score.high)));
  assert.ok(deck.targets.note.includes(`比正常估分高 ${backup.score.high - backup.score.exp} 分`), deck.targets.note);
  assert.deepEqual(deck.profile.total, { full: 500, low: first.score.low, exp: first.score.exp, high: first.score.high });
  assert.deepEqual(deck.targets.rows.map((r) => [r.full, r.est, r.pass, r.safe, r.gap]), first.targets.rows.map((r) => [r.full, r.est, r.pass, r.safe, r.gap]));
  // 「约 N 分，比正常估分低/高 M 分」：N 是稳妥分取整，M 是与正常估分的差
  const phrase = (c) => `约 ${Math.round(c.anchors.avg)} 分，比正常估分${c.score.exp >= c.anchors.avg ? "低" : "高"} ${Math.abs(c.score.exp - Math.round(c.anchors.avg))} 分`;
  const row = deck.why.items.find((i) => i.point === "稳妥分");
  assert.ok(row.first.includes(phrase(first)), row.first);
  assert.ok(row.backup.includes(phrase(backup)), row.backup);
  // 附录的历年数据逐格等于报考池
  for (const item of deck.appendix.items) {
    const candidate = pool.candidates.find((c) => c.id === item.id);
    assert.ok(candidate, `附录的 ${item.name} 没有 id`);
    assert.equal(item.rows.length, candidate.years.length);
    item.rows.forEach((r, i) => {
      for (const key of ["year", "admitted", "recommended", "applicants", "retest", "line", "admitMin", "admitAvg"]) assert.equal(r[key] ?? null, candidate.years[i][key] ?? null, `${item.name} ${key}`);
      assert.equal(r.national, by[item.id].years[i].national);
    });
  }
  // 首选是排序参考里的第一个
  const ranked = runJson("analyze.mjs", ["--json", "assess", "--pool", join(refs, "pool-example.json")]).ranked.map((c) => c.id);
  assert.equal(ranked[0], deck.verdict.first.id);
});

test("测试市场的登记项与清单一致（尚未登记时跳过）", (t) => {
  const market = join(root, "..", "marketplace.json");
  if (!existsSync(market)) return t.skip("没有测试市场清单");
  const entry = JSON.parse(read(market)).plugins.find((p) => p.name === NAME);
  if (!entry) return t.skip("尚未登记到测试市场");
  assert.equal(entry.source, `./${NAME}`);
  assert.equal(entry.version, manifest.version);
  assert.equal(entry.description, manifest.description);
  assert.deepEqual(entry.description_i18n, manifest.description_i18n);
  assert.ok(entry.displayName);
  assert.equal(entry.displayName_i18n["zh-CN"], entry.displayName);
});
