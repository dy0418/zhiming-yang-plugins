import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { allLanguages } from "../skills/precision-translator/scripts/lib/plurals.mjs";

const GUARD = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/precision-translator/scripts/translation-guard.mjs");
const F = "```";
let dir = "";

test.before(() => {
  dir = mkdtempSync(join(tmpdir(), "pt-cli-"));
});
test.after(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** 真实调用命令行，返回退出码、标准输出和另存的报告。 */
function cli(args, options = {}) {
  const report = join(dir, `report-${Math.random().toString(36).slice(2)}.txt`);
  const result = spawnSync(process.execPath, [GUARD, ...args, "--report", report], { encoding: "utf8", ...options });
  return {
    code: result.status,
    out: result.stdout,
    err: result.stderr,
    report: existsSync(report) ? readFileSync(report, "utf8") : "",
  };
}
const path = (...parts) => join(dir, ...parts);
const write = (name, text, encoding = "utf8") => writeFileSync(path(...(Array.isArray(name) ? name : [name])), text, encoding);
const read = (...parts) => readFileSync(path(...parts), "utf8");

const README = ["---", "title: Quick Start", "---", "", "# Quick Start", "", "Welcome back, {{name}}! You have %d new messages.", "", F + "bash", "npm install @scope/pkg  # 100% works", F, "", "Items: {count, plural, one {# item} other {# items}}", "", "[docs](https://example.com/guide) and <https://example.com/x>.", ""].join("\n");

test("protect → restore：标记原样交回时输出与原文逐字节相同", () => {
  write("README.md", README);
  const protect = cli(["protect", "--in", path("README.md"), "--out", path("work", "readme")]);
  assert.equal(protect.code, 0, protect.out);
  assert.match(protect.out, /受保护 6 项：代码块 1 · 行内代码 0 · 占位符 2 · 标签 0 · 链接 2 · 其他 1/u);
  assert.ok(existsSync(path("work", "readme.skeleton.md")));
  assert.ok(existsSync(path("work", "readme.manifest.json")));
  const skeleton = read("work", "readme.skeleton.md");
  assert.match(skeleton, /precision-translator:skeleton-end -->\n⟦1⟧\n\n# Quick Start/u, "说明块之后紧跟正文");
  assert.match(skeleton, /⟦4⟧ 代码块 原文第 9-11 行，语言 bash/u);
  const restore = cli(["restore", "--manifest", path("work", "readme.manifest.json"), "--translated", path("work", "readme.skeleton.md"), "--out", path("out", "README.same.md")]);
  assert.equal(restore.code, 0, restore.out);
  assert.equal(read("out", "README.same.md"), README);
  assert.match(restore.out, /有 4 段译文与原文一字未改/u, "没翻译会被提醒");
  assert.equal(existsSync(path("out", "README.same.md")), true);
});

test("restore：译过的骨架回填后，受保护内容原样、ICU 结构经过校验", () => {
  const skeleton = read("work", "readme.skeleton.md")
    .replace("# Quick Start", "# 快速开始")
    .replace("Welcome back, ⟦2⟧! You have ⟦3⟧ new messages.", "欢迎回来，⟦2⟧！你有 ⟦3⟧ 条新消息。")
    .replace("{count, plural, one {# item} other {# items}}", "{count, plural, other {# 项}}")
    .replace("[docs](⟦5⟧) and ⟦6⟧.", "[文档](⟦5⟧)与⟦6⟧。");
  write(["work", "readme.zh.skeleton.md"], skeleton);
  const restore = cli(["restore", "--manifest", path("work", "readme.manifest.json"), "--translated", path("work", "readme.zh.skeleton.md"), "--out", path("README.zh.md"), "--target", "zh"]);
  assert.equal(restore.code, 0, restore.out);
  assert.deepEqual(restore.warnings ?? [], []);
  const zh = read("README.zh.md");
  assert.equal(zh, README.replace("# Quick Start", "# 快速开始").replace("Welcome back, {{name}}! You have %d new messages.", "欢迎回来，{{name}}！你有 %d 条新消息。").replace("{count, plural, one {# item} other {# items}}", "{count, plural, other {# 项}}").replace("[docs](https://example.com/guide) and <https://example.com/x>.", "[文档](https://example.com/guide)与<https://example.com/x>。"));
  assert.match(restore.out, /\[通过\] 0 个错误/u);
  const verify = cli(["verify", "--in", path("README.md"), "--translated", path("README.zh.md"), "--target", "zh"]);
  assert.equal(verify.code, 0, verify.out);
  assert.doesNotMatch(verify.out, /[\u0000-\u0008\u000e-\u001f]/u, "报告里没有控制字符");
  assert.equal(verify.report.includes("[通过] 0 个错误"), true, "报告文件内容完整");
});

test("restore：有问题时退出码为 1 且不写出文件，报告指出问题", () => {
  const skeleton = read("work", "readme.skeleton.md").replace("欢迎", "欢迎").replace("Welcome back, ⟦2⟧!", "Welcome back!").replace("{count, plural, one {# item} other {# items}}", "{count, plural, one {# item}}");
  write(["work", "readme.bad.skeleton.md"], skeleton);
  const restore = cli(["restore", "--manifest", path("work", "readme.manifest.json"), "--translated", path("work", "readme.bad.skeleton.md"), "--out", path("README.bad.md")]);
  assert.equal(restore.code, 1);
  assert.equal(existsSync(path("README.bad.md")), false, "有错误时不写出输出文件");
  assert.match(restore.out, /标记 ⟦2⟧ 丢失：⟦2⟧ 占位符 \{\{name\}\}/u);
  assert.match(restore.out, /缺少 other 分支/u);
  assert.match(restore.out, /有错误，没有写出输出文件/u);
  const forced = cli(["restore", "--manifest", path("work", "readme.manifest.json"), "--translated", path("work", "readme.bad.skeleton.md"), "--out", path("README.bad.md"), "--force"]);
  assert.equal(forced.code, 1, "--force 仍然返回 1");
  assert.equal(existsSync(path("README.bad.md")), true, "--force 才写出");
});

test("verify：直接改写出来的译文被改动时能查出来", () => {
  const tampered = read("README.zh.md").replace("@scope/pkg", "@scope/package").replace("%d 条", "%s 条");
  write("README.tampered.md", tampered);
  const verify = cli(["verify", "--in", path("README.md"), "--translated", path("README.tampered.md"), "--target", "zh"]);
  assert.equal(verify.code, 1);
  assert.match(verify.out, /代码块第 1 块（原文第 9-11 行）第 2 行被改动/u);
  assert.match(verify.out, /缺少printf 风格占位符「%d」/u);
  assert.match(verify.out, /多出printf 风格占位符「%s」/u);
  const skeletonLeft = cli(["verify", "--in", path("README.md"), "--translated", path("work", "readme.skeleton.md")]);
  assert.equal(skeletonLeft.code, 1);
  assert.match(skeletonLeft.out, /还有未还原的标记/u);
});

test("分部分：--parts N 切开，restore 按顺序合并", () => {
  const long = Array.from({ length: 12 }, (unused, k) => `## 第 ${k + 1} 节\n\n这是第 ${k + 1} 段文字，里面有 {{var${k}}} 和 \`code${k}\`。\n`).join("\n");
  write("LONG.md", long);
  const protect = cli(["protect", "--in", path("LONG.md"), "--out", path("work", "long"), "--parts", "4"]);
  assert.equal(protect.code, 0, protect.out);
  assert.match(protect.out, /part01.skeleton.md；.*part04.skeleton.md/u);
  assert.match(read("work", "long.part02.skeleton.md"), /这是第 2 部分/u);
  assert.match(read("work", "long.part02.skeleton.md"), /标记清单：\n⟦7⟧ 占位符 \{\{var3\}\}/u, "每一部分只列自己用到的标记");
  const merged = cli(["restore", "--manifest", path("work", "long.manifest.json"), "--translated", path("work", "long.part01.skeleton.md"), "--translated", path("work", "long.part02.skeleton.md"), "--translated", path("work", "long.part03.skeleton.md"), "--translated", path("work", "long.part04.skeleton.md"), "--out", path("LONG.same.md")]);
  assert.equal(merged.code, 0, merged.out);
  assert.equal(read("LONG.same.md"), long);
  write("ONE.md", "Just one paragraph.\n");
  const short = cli(["protect", "--in", path("ONE.md"), "--out", path("work", "short"), "--parts", "50"]);
  assert.equal(short.code, 0, short.out);
  assert.ok(!existsSync(path("work", "short.part01.skeleton.md")), "段落不够时不硬切");
  assert.ok(existsSync(path("work", "short.skeleton.md")));
  const six = cli(["protect", "--in", path("README.md"), "--out", path("work", "six"), "--parts", "50"]);
  assert.equal(six.code, 0, six.out);
  assert.ok(existsSync(path("work", "six.part06.skeleton.md")) && !existsSync(path("work", "six.part07.skeleton.md")), "要的份数多于段落数时，按段落数切");
});

test("换行符与 BOM：原文是 CRLF 加 BOM 时输出保持一致", () => {
  const crlf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(README.replace(/\n/gu, "\r\n"), "utf8")]);
  write("CRLF.md", crlf);
  const protect = cli(["protect", "--in", path("CRLF.md"), "--out", path("work", "crlf")]);
  assert.equal(protect.code, 0, protect.out);
  assert.match(protect.out, /CRLF 换行/u);
  assert.ok(!read("work", "crlf.skeleton.md").includes("\r"), "骨架统一成 LF，方便阅读和改写");
  const restore = cli(["restore", "--manifest", path("work", "crlf.manifest.json"), "--translated", path("work", "crlf.skeleton.md"), "--out", path("CRLF.same.md")]);
  assert.equal(restore.code, 0, restore.out);
  assert.deepEqual(readFileSync(path("CRLF.same.md")), crlf);
  const noBom = cli(["restore", "--manifest", path("work", "readme.manifest.json"), "--translated", path("work", "readme.skeleton.md"), "--out", path("README.bom.md"), "--bom"]);
  assert.equal(noBom.code, 0, noBom.out);
  assert.equal(readFileSync(path("README.bom.md")).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), true, "--bom 给不带 BOM 的原文加上 BOM");
  assert.equal(readFileSync(path("out", "README.same.md")).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false, "默认不加 BOM");
});

test("非 UTF-8 原文：--encoding 指定后能读，输出是 UTF-8", () => {
  // "中文" 的 GBK 编码是 D6 D0 CE C4
  const gbk = Buffer.concat([Buffer.from("plain ascii then ", "utf8"), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from(" end\n", "utf8")]);
  write("GBK.md", gbk);
  const failed = cli(["protect", "--in", path("GBK.md"), "--out", path("work", "gbk")]);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /不是有效的 utf-8.*--encoding gb18030/u);
  const ok = cli(["protect", "--in", path("GBK.md"), "--out", path("work", "gbk"), "--encoding", "gb18030"]);
  assert.equal(ok.code, 0, ok.out);
  assert.ok(read("work", "gbk.skeleton.md").endsWith("precision-translator:skeleton-end -->\nplain ascii then 中文 end\n"), "骨架是 UTF-8");
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hi\n", "utf16le")]);
  write("U16.txt", utf16);
  const hinted = cli(["protect", "--in", path("U16.txt"), "--out", path("work", "u16")]);
  assert.match(hinted.out, /UTF-16 编码，请加 --encoding utf-16le/u);
  const decoded = cli(["protect", "--in", path("U16.txt"), "--out", path("work", "u16"), "--encoding", "utf-16le"]);
  assert.equal(decoded.code, 0, decoded.out);
});

test("JSON 资源文件：extract 抽出字符串，restore 原样回写", () => {
  const en = [
    "{",
    '  "app": { "name": "Tasks", "tagline": "Get things done" },',
    '  "items": "You have {count, plural, one {# item} other {# items}}",',
    '  "errors": { "network": "Network error (%1$s)", "quota": "Used {used} of {total}" },',
    '  "list": ["One", "Two items"],',
    '  "flags": { "enabled": true, "retries": 3, "ratio": 1.50, "id": null },',
    '  "meta": { "code": "en-US", "url": "https://example.com" },',
    '  "empty": "",',
    '  "note": "Line one\\nLine two \\"q\\" \\u4f60\\u597d"',
    "}",
    "",
  ].join("\n");
  write("en.json", en);
  const extract = cli(["extract", "--in", path("en.json"), "--out", path("work", "strings"), "--keep", "code,url", "--target", "ja"]);
  assert.equal(extract.code, 0, extract.out);
  assert.match(extract.out, /需要翻译的字符串：8 条；受保护标记 3 个/u);
  const strings = read("work", "strings.strings.txt");
  assert.match(strings, /@@\[3\] \$\.items\nYou have \{count, plural, one \{# item\} other \{# items\}\}\n/u);
  assert.match(strings, /@@\[4\] \$\.errors\.network\nNetwork error \(⟦1⟧\)\n/u);
  assert.match(strings, /@@\[8\] \$\.note\nLine one\nLine two "q" 你好\n$/u, "多行字符串按真实换行展示");
  const map = [
    ["Tasks", "タスク"],
    ["Get things done", "やることを片付ける"],
    ["You have {count, plural, one {# item} other {# items}}", "{count, plural, other {# 件のアイテムがあります}}"],
    ["Network error (⟦1⟧)", "ネットワークエラー（⟦1⟧）"],
    ["Used ⟦2⟧ of ⟦3⟧", "⟦3⟧ のうち ⟦2⟧ を消費"],
    ["One", "一つ"],
    ["Two items", "二つ"],
    ['Line one\nLine two "q" 你好', '一行目\n二行目「引用符」こんにちは'],
  ];
  let ja = strings;
  for (const [from, to] of map) ja = ja.replace(from, to);
  write(["work", "strings.ja.txt"], ja);
  const merge = cli(["restore", "--manifest", path("work", "strings.manifest.json"), "--translated", path("work", "strings.ja.txt"), "--out", path("ja.json"), "--target", "ja"]);
  assert.equal(merge.code, 0, merge.out);
  const expected = en
    .replace('"Tasks"', '"タスク"')
    .replace('"Get things done"', '"やることを片付ける"')
    .replace('"You have {count, plural, one {# item} other {# items}}"', '"{count, plural, other {# 件のアイテムがあります}}"')
    .replace('"Network error (%1$s)"', '"ネットワークエラー（%1$s）"')
    .replace('"Used {used} of {total}"', '"{total} のうち {used} を消費"')
    .replace('["One", "Two items"]', '["一つ", "二つ"]')
    .replace('"Line one\\nLine two \\"q\\" \\u4f60\\u597d"', '"一行目\\n二行目「引用符」こんにちは"');
  assert.equal(read("ja.json"), expected, "除字符串值以外逐字符相同");
  assert.deepEqual(JSON.parse(read("ja.json")).flags, { enabled: true, retries: 3, ratio: 1.5, id: null });
});

test("JSON：protect 对 .json 自动走 extract；条目缺失或占位符丢失时不回写", () => {
  const routed = cli(["protect", "--in", path("en.json"), "--out", path("work", "auto")]);
  assert.equal(routed.code, 0, routed.out);
  assert.match(routed.out, /按多语言资源文件处理/u);
  assert.ok(existsSync(path("work", "auto.strings.txt")));
  const whole = cli(["protect", "--in", path("en.json"), "--out", path("work", "whole"), "--preset", "plain"]);
  assert.equal(whole.code, 0, whole.out);
  assert.ok(existsSync(path("work", "whole.skeleton.json")), "--preset 可以强制整篇保护");
  // Flutter 的 ARB 文件：@ 开头的是元数据条目，用 --keep "@*" 整批排除
  write("app_en.arb", `${JSON.stringify({ "@@locale": "en", title: "Hello", "@title": { description: "Greeting" }, "@@last_modified": "2026-12-14", subtitle: "World {name}" }, null, 2)}\n`);
  const arb = cli(["extract", "--in", path("app_en.arb"), "--out", path("work", "arb"), "--keep", "@*"]);
  assert.equal(arb.code, 0, arb.out);
  assert.match(arb.out, /需要翻译的字符串：2 条；受保护标记 1 个/u);
  assert.match(read("work", "arb.strings.txt"), /@@\[1\] \$\.title\nHello\n@@\[2\] \$\.subtitle\nWorld ⟦1⟧\n$/u);
  const arbAuto = cli(["protect", "--in", path("app_en.arb"), "--out", path("work", "arb2")]);
  assert.equal(arbAuto.code, 0, arbAuto.out);
  assert.ok(existsSync(path("work", "arb2.strings.txt")), ".arb 也按资源文件处理");
  assert.equal(cli(["extract", "--in", path("app_en.arb"), "--out", path("work", "arb3"), "--keep", "meta*,app.name"]).code, 0);
  assert.match(read("work", "arb3.strings.txt"), /不翻译的键：meta\*、app\.name\n/u, "前缀通配与完整路径可以混用，并写进字符串清单的说明里");
  const strings = read("work", "auto.strings.txt");
  write(["work", "dropped.txt"], strings.replace("@@[3] $.items\nYou have {count, plural, one {# item} other {# items}}\n", "").replace("Network error (⟦1⟧)", "Network error"));
  const broken = cli(["restore", "--manifest", path("work", "auto.manifest.json"), "--translated", path("work", "dropped.txt"), "--out", path("broken.json")]);
  assert.equal(broken.code, 1);
  assert.equal(existsSync(path("broken.json")), false);
  assert.match(broken.out, /缺少条目 3：\$\.items/u);
  assert.match(broken.out, /\$\.errors\.network：标记 ⟦1⟧ 丢失/u);
  write(["work", "invalid.json"], "{ not json }");
  const invalid = cli(["extract", "--in", path("work", "invalid.json"), "--out", path("work", "invalid")]);
  assert.equal(invalid.code, 1);
  assert.match(invalid.out, /不是严格的 JSON/u);
});

test("字幕与 HTML 预设", () => {
  const srt = "1\n00:00:01,000 --> 00:00:04,000\nHello <i>world</i>, {\\an8}you have %d messages\n\n2\n00:00:04,200 --> 00:00:06,500\nBye\n";
  write("film.srt", srt);
  const protect = cli(["protect", "--in", path("film.srt"), "--out", path("work", "film")]);
  assert.equal(protect.code, 0, protect.out);
  assert.match(protect.out, /预设：字幕/u);
  assert.match(read("work", "film.skeleton.srt"), /⟦1⟧\n⟦2⟧\nHello ⟦3⟧world⟦4⟧, ⟦5⟧you have ⟦6⟧ messages\n\n⟦7⟧\n⟦8⟧\nBye\n$/u);
  const html = '<!DOCTYPE html>\n<html lang="en">\n<body><img src="a.png" alt="Select all"><p>Hello <b>world</b></p></body>\n</html>\n';
  write("index.html", html);
  const page = cli(["protect", "--in", path("index.html"), "--out", path("work", "page")]);
  assert.equal(page.code, 0, page.out);
  assert.match(read("work", "page.skeleton.html"), /⟦3⟧⟦4⟧⟦5⟧Select all⟦\/5⟧⟦6⟧⟦7⟧Hello ⟦8⟧world⟦9⟧⟦10⟧/u);
  write(["work", "page.fr.skeleton.html"], read("work", "page.skeleton.html").replace("Select all", "Tout sélectionner").replace("Hello ⟦8⟧world⟦9⟧", "Bonjour ⟦8⟧le monde⟦9⟧"));
  const restore = cli(["restore", "--manifest", path("work", "page.manifest.json"), "--translated", path("work", "page.fr.skeleton.html"), "--out", path("index.fr.html"), "--target", "fr"]);
  assert.equal(restore.code, 0, restore.out);
  assert.equal(read("index.fr.html"), html.replace("Select all", "Tout sélectionner").replace("Hello <b>world</b>", "Bonjour <b>le monde</b>"));
  assert.match(restore.out, /<html lang="en"> 与目标语不一致/u);
});

test("plurals：查规则、判数字、查区间；不认识的代码退出码为 1", () => {
  const ru = cli(["plurals", "ru", "--for", "0,1,2,5,21,1.5", "--range", "3,5"]);
  assert.equal(ru.code, 0, ru.out);
  assert.match(ru.out, /语言：俄语 \(Russian\)（数据 ru，CLDR \d+）/u);
  assert.match(ru.out, /复数分支：one \/ few \/ many \/ other/u);
  assert.match(ru.out, /many {2,}v = 0 and i % 10 = 0 or v = 0 and i % 10 = 5\.\.9 or v = 0 and i % 100 = 11\.\.14/u);
  assert.match(ru.out, /  1 → one\n  2 → few\n  5 → many\n  21 → one\n  1\.5 → other/u);
  assert.match(ru.out, /区间 3–5 → 名词用 many 分支的形式/u);
  const ordinal = cli(["plurals", "en", "--type", "ordinal", "--for", "1,2,3,4,11,21"]);
  assert.match(ordinal.out, /序数词分支：one \/ two \/ few \/ other/u);
  assert.match(ordinal.out, /  1 → one\n  2 → two\n  3 → few\n  4 → other\n  11 → other\n  21 → one/u);
  const zhOrdinal = cli(["plurals", "zh", "--type", "ordinal"]);
  assert.equal(zhOrdinal.code, 0, zhOrdinal.out);
  assert.match(zhOrdinal.out, /序数词分支：other/u);
  // 有复数规则但没有序数词规则的语言不能崩溃
  const noOrdinal = allLanguages("cardinal").find((row) => !allLanguages("ordinal").some((other) => other.id === row.id));
  assert.ok(noOrdinal, "数据里应当存在没有序数词规则的语言");
  const generic = cli(["plurals", noOrdinal.id, "--type", "ordinal", "--for", "1,2,3"]);
  assert.equal(generic.code, 0, generic.out);
  assert.match(generic.out, /序数词分支：other/u);
  assert.match(generic.out, /没有专门的序数词规则/u);
  assert.match(generic.out, /  1 → other\n  2 → other\n  3 → other/u);
  const all = cli(["plurals", "all"]);
  assert.equal(all.code, 0);
  assert.ok(all.out.split("\n").length > 200);
  const json = spawnSync(process.execPath, [GUARD, "plurals", "ru", "--json"], { encoding: "utf8" });
  const payload = JSON.parse(json.stdout);
  assert.deepEqual(payload.results.categories, ["one", "few", "many", "other"]);
  assert.equal(payload.cldr, all.out.match(/CLDR (\d+)/u)[1]);
  assert.equal(cli(["plurals", "xx"]).code, 1);
});

test("帮助、缺参数、未知命令、JSON 输出", () => {
  assert.equal(spawnSync(process.execPath, [GUARD, "--help"], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync(process.execPath, [GUARD], { encoding: "utf8" }).status, 2);
  const unknown = spawnSync(process.execPath, [GUARD, "frobnicate"], { encoding: "utf8" });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stdout, /不认识的命令：frobnicate/u);
  const badOption = spawnSync(process.execPath, [GUARD, "plurals", "ru", "--nope"], { encoding: "utf8" });
  assert.equal(badOption.status, 2);
  const missing = cli(["restore", "--manifest", path("work", "readme.manifest.json")]);
  assert.equal(missing.code, 1);
  assert.match(missing.out, /请用 --translated 指定译文骨架文件/u);
  const json = spawnSync(process.execPath, [GUARD, "verify", "--in", path("README.md"), "--translated", path("README.zh.md"), "--json"], { encoding: "utf8" });
  assert.equal(json.status, 0, json.stdout);
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.errors, []);
  const reportJson = spawnSync(process.execPath, [GUARD, "verify", "--in", path("README.md"), "--translated", path("README.zh.md"), "--json", "--report", path("r.json")], { encoding: "utf8" });
  assert.equal(reportJson.status, 0);
  assert.equal(JSON.parse(read("r.json")).ok, true, "--json 时报告文件也是 JSON");
});
