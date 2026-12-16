#!/usr/bin/env node
/**
 * K12 课件工坊 · 生成器：质检课时设计，生成课件、教案、导学案和作业卷。
 *
 *   node build-courseware.mjs <课时目录> [选项]          质检并生成全套文件
 *   node build-courseware.mjs --check <课时目录>         只质检，不生成
 *   node build-courseware.mjs --doc <Markdown 文件> [-o <输出.docx>]   把 Markdown（如单元规划）排成 Word
 *
 * 课时目录里放 design.json（教学设计）和 slides.json（课件），写法见技能目录下的 references/。
 * 选项：
 *   --only slides,lesson-plan,handout,homework   只生成其中几样
 *   -o, --out <目录>    输出目录，默认就是课时目录
 *   --names zh          输出文件用中文名（课件.pptx、教案.docx、导学案.docx、作业.docx）
 *   --font <字体>       课件字体，默认 微软雅黑
 *   --render            生成后渲染成逐页图片，放在输出目录的 render/ 下，用来检查版式
 *   --dpi <数字>        渲染分辨率，默认 96
 * 依赖：Node 18 及以上；课件需要 pptxgenjs（没有时运行 npm install -g pptxgenjs）；教案等文档零依赖。
 */
import { basename, join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadJson, parseArgs } from "./lib/cli.mjs";
import { loadPptxDeps } from "./lib/deps.mjs";
import { createFormulas } from "./lib/formula.mjs";
import { lint } from "./lib/lint.mjs";
import { buildSlides } from "./lib/slides.mjs";
import { buildLessonPlan, buildHandout, buildHomework } from "./lib/docs.mjs";
import { markdownToDocx } from "./lib/docx.mjs";
import { render, renderTools } from "./lib/render.mjs";

const HERE = fileURLToPath(import.meta.url);
const USAGE = readFileSync(HERE, "utf8").split(" */")[0].split("\n").slice(2).map((l) => l.replace(/^ \* ?/, "")).join("\n");
const OUTPUTS = { slides: ["课件", "pptx"], "lesson-plan": ["教案", "docx"], "handout": ["导学案", "docx"], "homework": ["作业", "docx"] };
const say = (text = "") => console.log(text);
const fail = (messages, code = 1) => {
  for (const m of messages) console.error(m);
  process.exit(code);
};
const safeName = (text) => text.replace(/[\\/:*?"<>|\r\n]+/g, "").trim();

let args;
try {
  args = parseArgs(process.argv.slice(2), { flags: ["out", "only", "font", "names", "dpi"], switches: ["check", "doc", "render", "help"], short: { out: "o" } });
} catch (error) {
  fail([error.message, "", USAGE], 2);
}
if (args.switches.help || !args._.length) {
  say(USAGE);
  process.exit(args.switches.help ? 0 : 2);
}
const flag = (name, fallback) => args.flags[name] ?? fallback;

// ---------- 把 Markdown 排成 Word ----------
function docToWord() {
  const src = resolve(args._[0]);
  if (!existsSync(src)) fail([`找不到文件：${src}`], 2);
  const out = flag("out") ? resolve(flag("out")) : src.replace(/\.md$/i, "") + ".docx";
  const notes = [];
  mkdirSync(join(out, ".."), { recursive: true });
  markdownToDocx(readFileSync(src, "utf8"), { title: safeName(basename(src, ".md")), outPath: out, warn: (m) => notes.push(m) });
  say(`已生成：${out}`);
  notes.forEach((n) => say(`提示：${n}`));
  process.exit(0);
}

// ---------- 生成一个课时的全套文件 ----------
async function buildLesson() {
  const dir = resolve(args._[0]);
  const designPath = join(dir, "design.json");
  const slidesPath = join(dir, "slides.json");
  const only = String(flag("only", "slides,lesson-plan,handout,homework")).split(",").map((s) => s.trim()).filter(Boolean);
  for (const name of only) if (!OUTPUTS[name]) fail([`--only 只认 ${Object.keys(OUTPUTS).join(", ")}`, "", USAGE], 2);
  const hasSlides = existsSync(slidesPath);
  if (!existsSync(designPath)) fail([`找不到 ${designPath}。课时目录里要有 design.json（教学设计）`], 2);
  // 只质检时允许还没有课件：流程是先设计、再质检、后做课件，这一步本来就还没有 slides.json
  if (!hasSlides && only.includes("slides") && !args.switches.check) fail([`找不到 ${slidesPath}。课时目录里要有 slides.json（课件）；只生成教案等文档时可以没有它`], 2);
  const fixed = [];
  const loaded = [];
  for (const path of [designPath, ...(hasSlides ? [slidesPath] : [])]) {
    try {
      const r = loadJson(path);
      loaded.push(r.data);
      if (r.fixed) fixed.push(`${basename(path)}：${r.fixed}`);
    } catch (error) {
      fail([`${basename(path)} 不是合法的 JSON：${error.message}`, "  常见原因：少了一个引号或逗号、字符串里带了没转义的英文双引号。"], 1);
    }
  }
  const [design, spec = { slides: [] }] = loaded;
  // 只要课件时，教学设计只查和课件有关的部分；这次不生成课件（或还没有 slides.json）时，不查课件
  const checkSlides = hasSlides && only.includes("slides");
  const { errors, notes, verify } = lint({ design, spec, baseDir: dir, only, checkSlides });
  if (fixed.length) {
    say("已自动修正（建议顺手改掉源文件）：");
    fixed.forEach((f) => say(`  ${f}`));
  }
  say(`质检：${errors.length} 个错误，${notes.length} 条建议${hasSlides ? "" : "（还没有 slides.json，这次只检查了教学设计；课件写完后再运行一次）"}`);
  errors.forEach((e) => say(`  错误　${e}`));
  notes.forEach((n) => say(`  建议　${n}`));
  if (args.switches.check) process.exit(errors.length ? 1 : 0);
  if (errors.length) fail(["", "有错误时不生成文件。改好 design.json 和 slides.json 后重新运行。"], 1);

  const outDir = flag("out") ? resolve(flag("out")) : dir;
  mkdirSync(outDir, { recursive: true });
  const zh = flag("names", "en") === "zh";
  const base = zh ? safeName(String(design.meta?.title ?? design.meta?.lesson ?? "lesson")) || "lesson" : basename(dir);
  const target = (name) => join(outDir, zh ? `${base}-${OUTPUTS[name][0]}.${OUTPUTS[name][1]}` : `${base}-${name}.${OUTPUTS[name][1]}`);
  const warnings = [];
  const warn = (m) => warnings.push(m);

  // 课件先做：教案里要写每个环节对应课件的第几页
  let pageMap = [];
  if (only.includes("slides")) {
    const deps = loadPptxDeps();
    if (!deps) fail(["找不到 pptxgenjs，课件没有生成。先运行：npm install -g pptxgenjs"], 1);
    const formulas = createFormulas({ ink: "1B2430", warn });
    const result = await buildSlides({ pptxgen: deps.pptxgen, design, spec, baseDir: dir, outPath: target("slides"), font: flag("font", "微软雅黑"), warn, formulas });
    pageMap = result.pageMap;
    say(`已生成：${target("slides")}（${result.pages} 页）`);
  }
  if (only.includes("lesson-plan")) { buildLessonPlan(design, { pageMap, outPath: target("lesson-plan"), warn }); say(`已生成：${target("lesson-plan")}`); }
  if (only.includes("handout")) { buildHandout(design, { pageMap, outPath: target("handout"), warn, spec }); say(`已生成：${target("handout")}`); }
  if (only.includes("homework")) { const r = buildHomework(design, { outPath: target("homework"), warn }); say(`已生成：${target("homework")}（${r.items} 题）`); }

  warnings.forEach((w) => say(`提示：${w}`));
  if (verify.length) {
    say("需教师核对：");
    verify.forEach((v) => say(`  ${v}`));
  }
  if (args.switches.render) {
    if (!renderTools().ok) say("渲染：找不到 LibreOffice 或 pdftoppm，请直接打开文件检查版式");
    else {
      for (const name of only) {
        const file = target(name);
        if (!existsSync(file)) continue;
        const r = render(file, { outDir: join(outDir, "render"), dpi: Number(flag("dpi", 96)) || 96 });
        say(r.error ? `渲染${OUTPUTS[name][0]}失败：${r.error}` : `已渲染${OUTPUTS[name][0]}：${r.images.length} 页 → ${r.dir}`);
      }
      say("逐页看一遍渲染图：文字有没有溢出、遮挡，表格有没有出界。看完可以删掉 render 目录。");
    }
  }
  process.exit(0);
}

try {
  if (args.switches.doc) docToWord();
  else await buildLesson();
} catch (error) {
  fail([`生成失败：${error.message}`, String(error.stack || "").split("\n").slice(1, 3).join("\n")], 1);
}
