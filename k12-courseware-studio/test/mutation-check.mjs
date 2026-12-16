// 变异验证：把插件复制到临时目录，每次故意改坏一处代码，跑全部测试，看这个错误能不能被测试发现。
// 用法（在插件目录下）：node test/mutation-check.mjs [变异编号 ...]；给了编号就只跑这几处，用来复核补过测试的变异
// 没被发现的变异说明那里没有测试覆盖，或者测试是空转的；替换串没找到说明变异写错了。
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIB = "skills/k12-courseware-studio/scripts/";
const temp = [];
process.on("exit", () => { for (const d of temp) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });

const MUTATIONS = [
  // text.mjs：行内标记、公式转写、度量
  { id: "T1", file: LIB + "lib/text.mjs", find: "export const LINE = 1.34;", replace: "export const LINE = 1.2;", note: "行高系数" },
  { id: "T2", file: LIB + "lib/text.mjs", find: "if (CJK.test(ch)) return 1;", replace: "if (CJK.test(ch)) return 0.8;", note: "汉字宽度" },
  { id: "T3", file: LIB + "lib/text.mjs", find: 'le: "≤", leq: "≤"', replace: 'le: "<", leq: "<"', note: "小于等于的符号" },
  { id: "T4", file: LIB + "lib/text.mjs", find: "const linesOf = (em) => Math.max(1, Math.ceil((em * 1.04) / cap));", replace: "const linesOf = (em) => Math.max(1, Math.ceil((em * 1.6) / cap));", note: "行数估算的余量" },
  { id: "T5", file: LIB + "lib/text.mjs", find: 's.startsWith("==", i) ? "==" : ""', replace: 's.startsWith("~~", i) ? "~~" : ""', note: "强调标记" },
  { id: "T6", file: LIB + "lib/text.mjs", find: 'if (ch === "_" && s[i + 1] === "_") {', replace: "if (false) {", note: "填空横线" },
  { id: "T7", file: LIB + "lib/text.mjs", find: "(p.sup ? `^${p.text}` : p.sub ? `_${p.text}` : p.text)", replace: "(p.text)", note: "根号分式里上下标的记号" },
  // lint.mjs：质检规则
  { id: "L1", file: LIB + "lib/lint.mjs", find: "total !== minutes) designErr(", replace: "Math.abs(total - minutes) > 5) designErr(", note: "时间闭合" },
  { id: "L2", file: LIB + "lib/lint.mjs", find: 'need(!!answer, "question 没有 answer', replace: 'need(true, "question 没有 answer', note: "提问必须有答案" },
  { id: "L3", file: LIB + "lib/lint.mjs", find: "if (!answer) err(`${tag}：没有 answer", replace: "if (false) err(`${tag}：没有 answer", note: "作业题必须有答案" },
  { id: "L4", file: LIB + "lib/lint.mjs", find: "if (chars > sizes.maxChars) note(", replace: "if (chars > sizes.maxChars * 10) note(", note: "字数上限" },
  { id: "L5", file: LIB + "lib/lint.mjs", find: "if (str(slide?.verify)) verify.push(", replace: "if (false) verify.push(", note: "页面的待核对标记" },
  { id: "L6", file: LIB + "lib/lint.mjs", find: 'if (typeof node === "string") return [...plain(node)].length;', replace: 'if (typeof node === "string") return 0;', note: "数组里的文字计入字数" },
  { id: "L7", file: LIB + "lib/lint.mjs", find: "if (HIDDEN_KEYS.has(key)) continue;", replace: "void 0;", note: "讲稿不计入字数" },
  { id: "L8", file: LIB + "lib/lint.mjs", find: 'const slidesOnly = only.length === 1 && only[0] === "slides";', replace: "const slidesOnly = false;", note: "只要课件时从简检查" },
  { id: "L9", file: LIB + "lib/lint.mjs", find: "if (!BLOCK_TYPES.includes(type)) {", replace: "if (false) {", note: "不认识的块类型" },
  { id: "L10", file: LIB + "lib/lint.mjs", find: "if (!DIAGRAM_KINDS.includes(kind)) err(", replace: "if (false) err(", note: "不认识的示意图元素" },
  // slides.mjs：课件生成
  { id: "S1", file: LIB + "lib/slides.mjs", find: "if (first) { first = false; return tag; }\n        return \"\";", replace: "if (first) { first = false; return tag; }\n        return tag;", note: "清理重复的段落属性" },
  { id: "S2", file: LIB + "lib/slides.mjs", find: "range[1] = ctx.page;", replace: "range[1] = range[0];", note: "环节对应的课件页范围" },
  { id: "S3", file: LIB + "lib/slides.mjs", find: "s.addNotes(notes || \"　\");", replace: "s.addNotes(str(slide.notes) || \"　\");", note: "提问页例题页的讲稿提示" },
  { id: "S4", file: LIB + "lib/slides.mjs", find: 'if (single?.type === "question") pages.push({ slide, block: single, part: "ask" }, { slide, block: single, part: "answer" });', replace: 'if (single?.type === "question") pages.push({ slide, block: single, part: "ask" });', note: "提问页后的答案页" },
  { id: "S5", file: LIB + "lib/slides.mjs", find: "Math.round(ctx.sizes.body * mult * ctx.scale)", replace: "Math.round(ctx.sizes.body * 0.75 * mult * ctx.scale)", note: "正文字号" },
  { id: "S6", file: LIB + "lib/slides.mjs", find: 'const DEFAULT_THEME = { 小学: "warm", 初中: "blue", 高中: "teal" };', replace: 'const DEFAULT_THEME = { 小学: "warm", 初中: "teal", 高中: "teal" };', note: "学段默认主题" },
  { id: "S7", file: LIB + "lib/slides.mjs", find: "lineSpacing: o.spacing ?? size * LINE,", replace: "lineSpacing: o.spacing ?? size * LINE * 0.9,", note: "精确行距" },
  { id: "S8", file: LIB + "lib/slides.mjs", find: '(two && b?.col === "right" ? cols[1] : cols[0]).blocks.push(b);', replace: "cols[0].blocks.push(b);", note: "两栏布局的右栏" },
  { id: "S9", file: LIB + "lib/slides.mjs", find: '\'<$1 w="med" len="med"/>\');', replace: "'<$1>');", note: "箭头大小" },
  { id: "S10", file: LIB + "lib/slides.mjs", find: 'const label = str(block.label) || (ask ? "练一练" : "答案");', replace: 'const label = "";', note: "提问页的默认标签" },
  { id: "S11", file: LIB + "lib/slides.mjs", find: "if (total > avail) ctx.warn(`第 ${page} 页内容放不下", replace: "if (false) ctx.warn(`第 ${page} 页内容放不下", note: "提问页例题页的溢出提示" },
  { id: "S12", file: LIB + "lib/slides.mjs", find: "} else if (src) ctx.warn(`封面图片", replace: "} else if (false) ctx.warn(`封面图片", note: "封面缺图提示" },
  { id: "S13", file: LIB + "lib/slides.mjs", find: "<a:latin typeface=\"$1\"/><a:ea typeface=\"$1\"/>", replace: "<a:latin typeface=\"$1\"/>", note: "旧版 pptxgenjs 的东亚字体补丁" },
  // docx.mjs：Word 生成
  { id: "D1", file: LIB + "lib/docx.mjs", find: '.replace(/&/g, "&amp;")', replace: "", note: "and 符号转义" },
  { id: "D2", file: LIB + "lib/docx.mjs", find: '<w:tcBorders><w:bottom w:val="single" w:sz="6" w:space="0" w:color="808080"/></w:tcBorders>', replace: "", note: "答题横线" },
  { id: "D3", file: LIB + "lib/docx.mjs", find: "const small = active.filter((c) => c.w <= share);", replace: "const small = [];", note: "窄列保持原宽" },
  { id: "D4", file: LIB + "lib/docx.mjs", find: '<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>${o.underline ? \'<w:u w:val="single"/>\' : ""}', replace: '${o.underline ? \'<w:u w:val="single"/>\' : ""}<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>', note: "文字属性的顺序" },
  { id: "D5", file: LIB + "lib/docx.mjs", find: "const paras = source.flatMap((x) => (typeof x === \"string\" ? x.split(\"\\n\") : [x]));", replace: "const paras = source;", note: "条目里的换行分段" },
  { id: "D6", file: LIB + "lib/docx.mjs", find: "${this.runXml({ text: \" 页　共 \", ...small })}${field(\"NUMPAGES\")}", replace: "${this.runXml({ text: \" 页　共 \", ...small })}${field(\"DATE\")}", note: "总页数域" },
  { id: "D7", file: LIB + "lib/docx.mjs", find: '<w:trPr>${head ? "<w:tblHeader/>" : ""}${noSplit ? "<w:cantSplit/>" : ""}</w:trPr>', replace: '<w:trPr>${noSplit ? "<w:cantSplit/>" : ""}</w:trPr>', note: "跨页重复表头" },
  { id: "D8", file: LIB + "lib/docx.mjs", find: 'plainLength(typeof r[c] === "string" ? r[c] : r[c]?.text) || 0', replace: 'plainLength(r[c]?.text ?? "") || 0', note: "表头参与列宽估算" },
  { id: "D9", file: LIB + "lib/docx.mjs", find: "longest(c) * 220 + 260", replace: "longest(c) * 22 + 26", note: "列宽单位换算" },
  { id: "D10", file: LIB + "lib/docx.mjs", find: "for (const para of text) this.parts.push(this.paragraph(para, opts));", replace: "this.parts.push(this.paragraph(text.join(\"\"), opts));", note: "字符串数组分段" },
  // docs.mjs：三份文档
  { id: "M1", file: LIB + "lib/docs.mjs", find: "const range = listOf(pageMap)[index - 1];", replace: "const range = listOf(pageMap)[index];", note: "课件页码与环节的对应" },
  { id: "M2", file: LIB + "lib/docs.mjs", find: "rows: key.map((k) => [String(k.no), k.answer, k.note])", replace: 'rows: key.map((k) => [String(k.no), k.note, k.note])', note: "答案页的答案列" },
  { id: "M3", file: LIB + "lib/docs.mjs", find: 'const room = opts.length || /选择|判断/.test(kind) ? 0', replace: 'const room = opts.length || /选择|判断/.test(kind) ? 2', note: "选择题不留答题线" },
  { id: "M4", file: LIB + "lib/docs.mjs", find: "listOf(h.check).length ? listOf(h.check) : practiceQuestions(spec);", replace: "listOf(h.check);", note: "达标检测取自课件练习" },
  { id: "M5", file: LIB + "lib/docs.mjs", find: "widths: [1750, 3300, 2200, 1822],", replace: "widths: [1450, 3600, 2200, 1822],", note: "环节列宽" },
  // cli.mjs 与入口
  { id: "C1", file: LIB + "lib/cli.mjs", find: "else throw new Error(`不认识的选项：${a}`);", replace: "else out._.push(a);", note: "不认识的选项" },
  { id: "C2", file: LIB + "lib/cli.mjs", find: 'if (next === "}" || next === "]") { commas += 1; continue; }', replace: "if (false) { commas += 1; continue; }", note: "结尾逗号的自动修正" },
  { id: "C3", file: LIB + "lib/cli.mjs", find: "const pos = at ? Number(at[1]) : 0;", replace: "const pos = at ? Number(at[1]) : 99;", note: "没有位置信息时的行列号" },
  { id: "B1", file: LIB + "build-courseware.mjs", find: 'if (errors.length) fail(["", "有错误时不生成文件。', replace: 'if (false) fail(["", "有错误时不生成文件。', note: "有错误时拒绝生成" },
  { id: "B2", file: LIB + "build-courseware.mjs", find: 'if (!hasSlides && only.includes("slides")) fail(', replace: "if (false) fail(", note: "要课件但缺文件" },
  { id: "B3", file: LIB + "build-courseware.mjs", find: "lint({ design, spec, baseDir: dir, only, checkSlides: hasSlides })", replace: "lint({ design, spec, baseDir: dir, checkSlides: hasSlides })", note: "按产物范围质检" },
  { id: "B5", file: LIB + "build-courseware.mjs", find: "only.includes(\"slides\") && !args.switches.check) fail(", replace: "only.includes(\"slides\")) fail(", note: "只质检时允许还没有课件" },
  { id: "B6", file: LIB + "build-courseware.mjs", find: "const checkSlides = hasSlides && only.includes(\"slides\");", replace: "const checkSlides = hasSlides;", note: "不生成课件时不查课件" },
  { id: "M6", file: LIB + "lib/docs.mjs", find: "ref ? `（${ref}）` : \"\"", replace: "Number(task?.phase) ? `（${ref}）` : \"\"", note: "没有课件页码时不输出空括号" },
  { id: "M7", file: LIB + "lib/docs.mjs", find: "if (pairs.every(fits)) return pairs.map(line);", replace: "if (false) return pairs.map(line);", note: "四个选项排成两行两个" },
  { id: "M8", file: LIB + "lib/docs.mjs", find: "items.length && !/满分", replace: "items.length && !/x满分", note: "满分不重复显示" },
  { id: "M9", file: LIB + "lib/docs.mjs", find: "n + charEm(ch), 0) <= 34;", replace: "n + charEm(ch), 0) <= 60;", note: "选项分行的宽度上限" },
  { id: "B4", file: LIB + "build-courseware.mjs", find: 'const hasSlides = existsSync(slidesPath);', replace: "const hasSlides = true;", note: "slides.json 是否存在" },
];

async function runTests(dir) {
  try {
    const r = await exec(process.execPath, ["--test", "test/*.test.mjs"], { cwd: dir, timeout: 240000, maxBuffer: 64 * 1024 * 1024 });
    return { status: 0, text: r.stdout + r.stderr };
  } catch (error) {
    return { status: error.code ?? 1, text: `${error.stdout || ""}\n${error.stderr || ""}` };
  }
}
const count = (text, label) => Number(new RegExp(`ℹ ${label} (\\d+)`).exec(text)?.[1] ?? -1);

function copyPlugin() {
  const dir = mkdtempSync(join(tmpdir(), "k12cw-mut-"));
  temp.push(dir);
  for (const part of ["skills", "test", ".zcode-plugin"]) cpSync(join(PLUGIN, part), join(dir, part), { recursive: true });
  rmSync(join(dir, "test", "mutation-check.mjs"), { force: true });
  return dir;
}

async function main() {
  const base = copyPlugin();
  const baseline = await runTests(base);
  const baseTests = count(baseline.text, "tests"), baseFail = count(baseline.text, "fail");
  console.log(`基线：${baseline.status === 0 ? "通过" : "失败"}，tests ${baseTests}，fail ${baseFail}`);
  if (baseline.status !== 0) process.exit(1);

  const results = [];
  const only = new Set(process.argv.slice(2));
  const queue = MUTATIONS.filter((m) => !only.size || only.has(m.id));
  const worker = async () => {
    for (let m; (m = queue.shift()); ) {
      const dir = copyPlugin();
      const file = join(dir, m.file);
      const src = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
      const hits = src.split(m.find).length - 1;
      if (!hits) { results.push({ ...m, verdict: "NOT-APPLIED" }); continue; }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, src.split(m.find).join(m.replace));
      const r = await runTests(dir);
      const tests = count(r.text, "tests"), syntax = /SyntaxError/.test(r.text);
      results.push({ ...m, verdict: r.status === 0 ? "SURVIVED" : syntax ? "CAUGHT(syntax)" : "CAUGHT", fail: count(r.text, "fail"), tests });
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);

  const order = new Map(MUTATIONS.map((m, i) => [m.id, i]));
  results.sort((a, b) => order.get(a.id) - order.get(b.id));
  for (const r of results) {
    const fewer = r.tests >= 0 && r.tests < baseTests ? `，只跑了 ${r.tests} 项` : "";
    console.log(`${r.verdict.padEnd(15)} ${r.id.padEnd(4)} ${m_file(r)}  ${r.note}${r.fail >= 0 ? `（${r.fail} 项失败${fewer}）` : ""}`);
  }
  const caught = results.filter((r) => r.verdict.startsWith("CAUGHT")).length;
  console.log(`\n共 ${results.length} 处变异：发现 ${caught}，漏掉 ${results.filter((r) => r.verdict === "SURVIVED").length}，替换串没找到 ${results.filter((r) => r.verdict === "NOT-APPLIED").length}`);
}
const m_file = (r) => r.file.replace(LIB, "").padEnd(24);
main().catch((error) => { console.error(error); process.exit(1); });
