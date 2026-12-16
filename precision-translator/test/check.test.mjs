import test from "node:test";
import assert from "node:assert/strict";
import { compareTexts, parseGlossary } from "../skills/precision-translator/scripts/lib/check.mjs";

const F = "```";
const run = (source, target, options = { preset: "doc" }, ctx = {}) => compareTexts(source, target, options, ctx);
const doc = (...parts) => parts.join("\n");
/** 所有结论都必须是干净的文本：不能带占位字符之类的控制字符。 */
function clean(result) {
  for (const list of [result.errors, result.warnings, result.notes]) {
    for (const message of list) assert.ok(!/[\u0000-\u0008\u000e-\u001f]/u.test(message), `结论里有控制字符：${JSON.stringify(message)}`);
  }
  return result;
}

const SAMPLE = doc(
  "---",
  "title: Demo",
  "---",
  "",
  "# Demo",
  "",
  "Hello {{name}}, you have %d items in {folder}.",
  "",
  F + "bash",
  "npm install",
  F + "",
  "",
  "[docs](https://e.com/x)",
);

test("原文与译文在结构上完全一致时不报任何问题", () => {
  const translated = SAMPLE.replace("# Demo", "# 演示").replace("Hello {{name}}, you have %d items in {folder}.", "你好 {{name}}，{folder} 里有 %d 项。").replace("[docs](https://e.com/x)", "[文档](https://e.com/x)");
  const result = clean(run(SAMPLE, translated));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.stats, { codeBlocks: 1, inlineCode: 0, placeholders: 3, tags: 0, links: 1, protectedTotal: 6 });
  const untouched = clean(run(SAMPLE, SAMPLE));
  assert.match(untouched.warnings.join("\n"), /有 3 段译文与原文一字未改.*第 5 行「# Demo」；第 7 行「Hello \{\{name\}\}, you have %d i…」；第 13 行「\[docs\]\(https:\/\/e.com\/x\)」/u, "没翻译的段落逐段列出，行号与原文一致；整块保护的文件头和代码块不算段落");
});

test("占位符：缺少、多出、写法被改", () => {
  const source = "Hello {{name}}, you have %d items in {folder}.\n";
  const missing = clean(run(source, "Bonjour, vous avez %d éléments dans {folder}.\n"));
  assert.equal(missing.errors.length, 1);
  assert.match(missing.errors[0], /缺少\{\{ \}\} 占位符「\{\{name\}\}」：原文 1 处，译文 0 处（原文第 1 行）/u);
  const extra = clean(run(source, "Hola {{name}}, tienes %d %s elementos en {folder}.\n"));
  assert.match(extra.errors.join("\n"), /多出printf 风格占位符「%s」：译文第 1 行，原文只有 0 处/u);
  const renamed = clean(run(source, "Hola {{name}}, tienes %d elementos en {dossier}.\n"));
  assert.match(renamed.errors.join("\n"), /缺少花括号占位符「\{folder\}」/u);
  assert.match(renamed.errors.join("\n"), /多出花括号占位符「\{dossier\}」/u);
});

test("代码块被改动会报出是哪一块的哪一行", () => {
  const source = doc(F + "bash", "npm install @scope/pkg", "npm run build", F, "", "Text.");
  const changed = clean(run(source, source.replace("@scope/pkg", "@scope/package")));
  assert.match(changed.errors.join("\n"), /代码块第 1 块（原文第 1-4 行）第 2 行被改动：原文「npm install @scope\/pkg」→ 译文「npm install @scope\/package」/u);
  const dropped = clean(run(source, source.replace("npm run build\n", "")));
  assert.match(dropped.errors.join("\n"), /在译文里少了 1 行，从「npm run build」起/u);
  const allowed = clean(run(source, source.replace("@scope/pkg", "@scope/package"), { preset: "doc" }, { allowCodeChanges: true }));
  assert.deepEqual(allowed.errors, []);
  assert.match(allowed.notes.join("\n"), /代码块有改动（已允许）/u);
  const count = clean(run(source + F + "js\nx\n" + F, source));
  assert.match(count.errors.join("\n"), /整块保留的内容.*数量变了：原文 2 处，译文 1 处/u);
});

test("链接改动默认算错误，--allow-url-changes 之后降为提示", () => {
  const source = "See [docs](https://e.com/en/x).\n";
  const target = "参见[文档](https://e.com/zh/x)。\n";
  assert.match(run(source, target).errors.join("\n"), /缺少链接「https:\/\/e.com\/en\/x」/u);
  const allowed = run(source, target, { preset: "doc" }, { allowUrlChanges: true });
  assert.deepEqual(allowed.errors, []);
  assert.equal(allowed.notes.length, 2);
});

test("不带序号的 printf 占位符顺序不能变", () => {
  assert.match(run("%s has %d points", "%d 点属于 %s").errors.join("\n"), /前后顺序与原文不同/u);
  assert.deepEqual(run("%s has %d points", "%s 有 %d 分").errors, []);
  assert.deepEqual(run("%1$s has %2$d points", "%2$d 点属于 %1$s").errors, [], "带序号的可以调序");
});

test("ICU select：分支名是程序传入的取值，不能删不能译", () => {
  const source = "{gender, select, male {He} female {She} other {They}}";
  assert.match(run(source, "{gender, select, male {Il} other {Ils}}").errors.join("\n"), /少了分支 female/u);
  const extra = run(source, "{gender, select, male {Il} female {Elle} unknown {X} other {Ils}}");
  assert.match(extra.warnings.join("\n"), /多出分支 unknown/u);
  assert.match(run(source, "{gender, select, male {Il} female {Elle}}").warnings.join("\n"), /缺少 other 分支/u);
  assert.match(run(source, "{sex, select, male {Il} female {Elle} other {Ils}}").errors.join("\n"), /译文第 1 行的 \{sex, select, …\} 在原文里找不到对应的参数/u);
});

test("ICU plural：other 必须有，分支名要合法，复数类别按目标语提示", () => {
  const source = "{n, plural, one {# item} other {# items}}";
  assert.match(run(source, "{n, plural, one {# item}}").errors.join("\n"), /缺少 other 分支/u);
  assert.match(run(source, "{n, plural, single {# item} other {# items}}").errors.join("\n"), /不合法的分支名 single/u);
  assert.match(run(source, "{n, plural, one {# item} one {# item} other {# items}}").errors.join("\n"), /重复的分支：one/u);
  assert.deepEqual(run(source, source, { preset: "doc" }, { target: "xx-nope" }).warnings.filter((w) => /复数分/u.test(w)), [], "不认识的语言代码不提示复数类别");
  const english = run(source, "{n, plural, one {# item} few {# items} other {# items}}", { preset: "doc" }, { target: "en" });
  assert.match(english.warnings.join("\n"), /用了 few 分支，但英语.*复数.*没有这些类别/u);
  const russian = run(source, source, { preset: "doc" }, { target: "ru" });
  assert.match(russian.warnings.join("\n"), /俄语.*复数分 one \/ few \/ many \/ other，译文只写了 one \/ other：few（如 2、3、4）many（如 0、5、6）/u);
  const good = run(source, "{n, plural, one {# товар} few {# товара} many {# товаров} other {# товара}}", { preset: "doc" }, { target: "ru" });
  assert.deepEqual([good.errors, good.warnings], [[], []]);
  assert.deepEqual(run(source, source, { preset: "doc" }, { target: "xx-nope" }).errors, [], "不认识的语言代码不算错误");
});

test("ICU：嵌套变量、# 、危险撇号、参数丢失、参数调序", () => {
  const nested = "{n, plural, other {# items for {name}}}";
  assert.match(run(nested, "{n, plural, other {# items for {user}}}").errors.join("\n"), /用到的变量与原文不一致：原文 arg:name、plural:n，译文 arg:user、plural:n/u);
  assert.match(run(nested, "{n, plural, other {items for {name}}}").warnings.join("\n"), /原文用 # 显示数字，译文里没有 #/u);
  assert.match(run("{n, plural, one {# x} other {# y}}", "{n, plural, one {x} other {# y}}").warnings.join("\n"), /one 分支原文有 #，译文里没有/u);
  // l'{name}：引号没有闭合，整个参数都解析不了。除了报"找不到对应参数"，还要点明是撇号的问题
  const apostrophe = run("{c, select, other {à {name}}}", "{c, select, other {l'{name}}}");
  assert.match(apostrophe.errors.join("\n"), /在译文里没有对应的参数/u);
  assert.match(apostrophe.errors.join("\n"), /译文里有 1 处撇号紧挨着 \{ 或 \}/u);
  assert.deepEqual(run("{c, select, other {à {name}}}", "{c, select, other {l''{name}}}").errors, [], "转义过的撇号没问题");
  const two = "{a, plural, other {x}} and {b, plural, other {y}}";
  assert.match(run(two, "{b, plural, other {y}}").errors.join("\n"), /原文第 1 行的 \{a, plural, …\} 在译文里没有对应的参数/u);
  assert.deepEqual(run(two, "{b, plural, other {y}} 和 {a, plural, other {x}}").errors, [], "参数可以随语序调换");
});

test("行内标签要配对（原文配对、译文不配对才算错）", () => {
  assert.match(run("Hello <b>world</b>", "Hallo <b>Welt").errors.join("\n"), /<b> 没有闭合/u);
  assert.match(run("Hello <b>world</b>", "Hallo <b>Welt</i>").errors.join("\n"), /<\/i> 闭合的是 <b>，标签嵌套错位/u);
  assert.deepEqual(run("Hello <b>world", "Hallo <b>Welt").errors, [], "原文本来就不配对的不算译文的问题");
});

test("结构：段落数、标题数、列表项数、表格列数", () => {
  assert.match(run("A\n\nB\n\nC", "A'\n\nC'").warnings.join("\n"), /段落数变了：原文 3 段，译文 2 段/u);
  assert.match(run("# A\n\nx\n\n## B\n\ny", "# A'\n\nx'\n\ny'").warnings.join("\n"), /标题数量变了：原文 2 个，译文 1 个/u);
  assert.match(run("- a\n- b\n- c", "- a'\n- b'").warnings.join("\n"), /列表项数量变了：原文 3 项，译文 2 项/u);
  const table = "| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |";
  assert.match(run(table, "| a' | b' | c' |\n|---|---|---|\n| 1 | 2 |").warnings.join("\n"), /第 3 行的表格列数变了：原文 3 列，译文 2 列/u);
  assert.deepEqual(run(table, "| a' | b' | c' |\n|---|---|---|\n| 1 | 2 | 3 |").warnings, []);
});

test("漏译与长度：一字未改的段落、过短、过长，行号要准", () => {
  const source = "Configuration\n\nThis is a fairly long English sentence that should be translated into the target language now.\n";
  const same = clean(run(source, source));
  assert.equal(same.warnings.length, 1);
  assert.match(same.warnings[0], /有 2 段译文与原文一字未改.*第 1 行「Configuration」；第 3 行「This is a fairly long English/u);
  const short = clean(run(source, "配置\n\nDone.\n"));
  assert.match(short.warnings.join("\n"), /第 3 行这一段译文只有原文 \d+% 的长度，疑似漏译/u);
  const long = clean(run(source, `配置\n\n${"This is a fairly long English sentence that should be translated into the target language now. ".repeat(4)}\n`));
  assert.match(long.warnings.join("\n"), /第 3 行这一段译文是原文长度的 [\d.]+ 倍，疑似重复或自行加了内容/u);
  assert.deepEqual(run(source, "配置\n\n这是一句相当长的英文，现在应该被翻译成目标语言，长度比例是合理的。\n").warnings, []);
  // 受保护内容在提示里要显示成原本的样子
  const withCode = clean(run("Run `npm install` now.\n\nNext step.", "Run `npm install` now.\n\n下一步。"));
  assert.match(withCode.warnings.join("\n"), /第 1 行「Run `npm install` now.」/u);
  assert.match(run("Hello\n\nWorld", "!!\n\n??").errors.join("\n"), /译文里没有任何文字/u);
});

test("漏译的文字系统：目标语不用的文字还留在译文里", () => {
  const zh = "这是中文。\n\n更多中文。";
  const en = clean(run(zh, "This is Chinese.\n\n更多中文。", { preset: "doc" }, { target: "en" }));
  assert.match(en.warnings.join("\n"), /译文里还有 4 处汉字（英语不用这种文字），疑似漏译：第 3 行「更多中文」/u);
  assert.deepEqual(run(zh, "これは中国語です。\n\n更多中文。", { preset: "doc" }, { target: "ja" }).warnings.filter((w) => /汉字/u.test(w)), [], "日语可以用汉字");
  assert.match(run("これは日本語です。", "これは日语。", { preset: "doc" }, { target: "zh" }).warnings.join("\n"), /译文里还有 3 处日文假名（中文不用这种文字），疑似漏译：第 1 行「これは」/u);
  assert.deepEqual(run("これは日本語です。", "这是日语。", { preset: "doc" }, { target: "zh" }).warnings, [], "都译过去了就不提醒");
  assert.deepEqual(run("Hello world.", "Привет, мир.", { preset: "doc" }, { target: "ru" }).warnings, [], "原文没有的文字系统不检查");
  assert.deepEqual(run("代码 `中文变量`", "code `中文变量`", { preset: "doc" }, { target: "en" }).warnings, [], "受保护内容里的文字不算");
});

test("术语表：制表符或逗号分隔，译法没出现时提醒", () => {
  assert.deepEqual(parseGlossary("source\ttarget\tlang\tnote\n# 注释行\ncloud\t云\tzh\t\nLLM\t大模型\t*\t首选\n"), [
    { source: "cloud", target: "云", lang: "zh", note: "" },
    { source: "LLM", target: "大模型", lang: "*", note: "首选" },
  ]);
  assert.deepEqual(parseGlossary('cloud,云,zh,"note, with comma"\n'), [{ source: "cloud", target: "云", lang: "zh", note: "note, with comma" }]);
  assert.deepEqual(parseGlossary("只有一列\n\n"), []);
  const glossary = [{ source: "cloud", target: "云", lang: "zh", note: "统一说法" }];
  assert.deepEqual(run("Upload to the cloud.", "上传到云端。", { preset: "doc" }, { glossary, target: "zh" }).warnings, [], "译法出现在译文里就行，不要求逐字相等");
  const missing = run("Upload to the Cloud.", "上传到Cloud。", { preset: "doc" }, { glossary, target: "zh" });
  assert.match(missing.warnings.join("\n"), /术语「cloud」在原文出现，但术语表定的译法「云」没有出现在对应译文里（第 1 行起，共 1 段）。备注：统一说法/u);
  assert.deepEqual(missing.notes, [], "只漏了术语时不再重复提示");
  const mixed = run("Upload to the cloud service.", "上传到 cloud 云服务。", { preset: "doc" }, { glossary, target: "zh" });
  assert.deepEqual(mixed.warnings, []);
  assert.match(mixed.notes.join("\n"), /原文术语「cloud」原样出现在 1 段译文里，请确认是有意保留/u, "译法有了，但原文术语也原样留着");
  assert.deepEqual(run("Upload to the cloud.", "上传到Cloud。", { preset: "doc" }, { glossary: [{ source: "cloud", target: "クラウド", lang: "ja" }], target: "zh" }).warnings, [], "语言不符的术语条目不参与");
});

test("CSV 逐行核对列数；位置前缀；关闭整篇结构检查", () => {
  assert.match(run("a,b,c\n1,2,3\n", "a',b',c'\n1,2\n", { preset: "csv" }).warnings.join("\n"), /第 2 行的列数变了：原文 3 列，译文 2 列/u);
  assert.deepEqual(run("a,b,c\n1,2,3\n", "a',b',c'\n1,2,3\n", { preset: "csv" }).warnings, []);
  assert.deepEqual(run("a\tb\n", "a'\tb'\n", { preset: "csv" }).warnings, [], "制表符分隔的表，列数一致");
  const labelled = run("%s items", "%d items", { preset: "plain" }, { label: "$.items", structure: false });
  assert.ok(labelled.errors.every((problem) => problem.startsWith("$.items：")), labelled.errors.join("\n"));
  assert.deepEqual(run("A\n\nB", "A'\n\nB'\n\nC'", { preset: "doc" }, { structure: false }).warnings, []);
});

test("HTML：<html lang> 与目标语不一致时提示", () => {
  const html = '<html lang="en"><body>Hi</body></html>';
  assert.match(run(html, '<html lang="en"><body>Bonjour</body></html>', { preset: "html" }, { target: "fr" }).notes.join("\n"), /<html lang="en"> 与目标语不一致/u);
  assert.deepEqual(run(html, '<html lang="fr"><body>Bonjour</body></html>', { preset: "html" }, { target: "fr" }).notes, []);
});

test("CRLF 原文与 LF 译文比对，结论相同", () => {
  const crlf = SAMPLE.replace(/\n/gu, "\r\n");
  const translated = SAMPLE.replace("Hello {{name}}, you have %d items in {folder}.", "你好 {{name}}，{folder} 里有 %d 项。").replace(/\n/gu, "\r\n");
  assert.deepEqual(clean(run(crlf, translated)).errors, []);
  const spaced = clean(run(crlf, translated.replace("npm install", "npm  install"))).errors.join("\n");
  assert.match(spaced, /代码块第 1 块（原文第 9-11 行）第 2 行被改动：原文「npm install」→ 译文「npm  install」（只差空白字符）/u, "有文件头时代码块仍从 1 数起；只差空白时要看得出来");
});
