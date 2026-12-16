import test from "node:test";
import assert from "node:assert/strict";
import { formatStringsFile, jsonShape, lastKey, parseStringsFile, scanJsonStrings, splice } from "../skills/precision-translator/scripts/lib/json-strings.mjs";

const SAMPLE = `{
  "app": { "name": "Tasks", "n": 3 },
  "list": ["One", "Two", 4, true, null],
  "escaped": "Line one\\nLine two \\"q\\" \\\\ \\/ \\u4f60\\u597d \\ud83d\\ude00",
  "empty": "",
  "raw": 1.50,
  "obj": {}
}
`;

test("扫描：每个字符串值的位置、路径和取值；键名不算", () => {
  const strings = scanJsonStrings(SAMPLE);
  assert.deepEqual(strings.map((s) => s.path), ["$.app.name", "$.list[0]", "$.list[1]", "$.escaped", "$.empty"]);
  assert.deepEqual(strings.map((s) => s.value), ["Tasks", "One", "Two", 'Line one\nLine two "q" \\ / 你好 😀', ""]);
  for (const s of strings) assert.equal(JSON.parse(SAMPLE.slice(s.start, s.end)), s.value, s.path, "切出来的片段正好是一个 JSON 字符串");
  assert.deepEqual(scanJsonStrings('"just a string"').map((s) => s.path), ["$"]);
  assert.deepEqual(scanJsonStrings('[["a"], {"b.c": ["x"]}]').map((s) => s.path), ["$[0][0]", '$[1]["b.c"][0]'], "带点的键用方括号写路径");
  assert.deepEqual(scanJsonStrings("[]"), []);
  assert.deepEqual(scanJsonStrings(" {} "), []);
  assert.throws(() => scanJsonStrings("[] {}"), /结尾有多余内容/u, "顶层只能有一个值");
});

test("只认严格 JSON：注释、尾逗号、没闭合的字符串都要报出位置", () => {
  const cases = ['{"a": 1 /* c */}', '{"a": 1,}', '{\n  "a": "x\n}', "{'a': 1}", '{"a": 01}', '{"a": tru}', '{"a": "x", "a"', '{"a": undefined}', '{"a": "\\q"}', '{"a": 1} extra'];
  for (const text of cases) {
    assert.throws(() => scanJsonStrings(text), (error) => error instanceof SyntaxError && /第 \d+ 行/u.test(error.message) && /严格 JSON/u.test(error.message), text);
  }
  assert.throws(() => scanJsonStrings('{\n  "a": "x\n}'), /第 2 行/u, "字符串里的裸换行：报出它所在的那一行");
});

test("回写：按位置替换，缩进、键序、数字写法原样保留", () => {
  const strings = scanJsonStrings(SAMPLE);
  const out = splice(SAMPLE, [
    { start: strings[0].start, end: strings[0].end, text: JSON.stringify("タスク") },
    { start: strings[3].start, end: strings[3].end, text: JSON.stringify('一行目\n二行目 "引用符"') },
  ]);
  assert.match(out, /"app": \{ "name": "タスク", "n": 3 \}/u);
  assert.match(out, /"raw": 1\.50/u);
  assert.ok(out.includes('"escaped": "一行目\\n二行目 \\"引用符\\""'), out.split("\n")[3]);
  assert.deepEqual(JSON.parse(out).escaped, '一行目\n二行目 "引用符"');
  assert.equal(jsonShape(SAMPLE, strings), jsonShape(out, scanJsonStrings(out)), "回写后结构与原文完全一致");
  const broken = out.replace('"n": 3', '"n": "3"');
  assert.notEqual(jsonShape(SAMPLE, strings), jsonShape(broken, scanJsonStrings(broken)), "数字被换成字符串时结构就不一致了");
  assert.equal(splice("abc", []), "abc", "没有编辑时原样返回");
  assert.equal(splice("aXbXc", [{ start: 3, end: 4, text: "Y" }, { start: 1, end: 2, text: "Y" }]), "aYbYc", "编辑顺序无关");
});

test("lastKey：路径的最后一段", () => {
  assert.equal(lastKey("$.menu.file.open"), "open");
  assert.equal(lastKey("$.list[3]"), "3");
  assert.equal(lastKey('$["a.b"].c'), "c");
  assert.equal(lastKey('$["weird key"]'), "weird key");
  assert.equal(lastKey("$"), "$");
});

test("字符串清单：解析多行内容、CRLF、结尾换行、多余内容", () => {
  const text = "@@[1] $.a\nHello\n@@[2] $.b\nLine one\nLine two\n\n@@[3] $.c\nEnds with newline\n\n";
  const parsed = parseStringsFile(text);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual([...parsed.entries], [[1, "Hello"], [2, "Line one\nLine two\n"], [3, "Ends with newline\n"]]);
  const crlf = parseStringsFile(text.replace(/\n/gu, "\r\n"));
  assert.deepEqual([...crlf.entries], [[1, "Hello"], [2, "Line one\nLine two\n"], [3, "Ends with newline\n"]], "CRLF 清单按 LF 处理");
  const noFinalNewline = parseStringsFile("@@[1] $.a\nHello");
  assert.deepEqual([...noFinalNewline.entries], [[1, "Hello"]]);
  const problems = parseStringsFile(" stray text\n@@[1] $.a\nHello\n@@[1] $.a\nAgain\n@@[2] $.b\nX\n");
  assert.equal(problems.problems.length, 2);
  assert.match(problems.problems.join("\n"), /第 1 行在第一个条目之前有多余内容/u);
  assert.match(problems.problems.join("\n"), /条目 1 出现了不止一次/u);
  assert.equal(problems.entries.get(1), "Again", "后出现的覆盖先出现的");
});

test("生成与解析互为逆操作", () => {
  const entries = [
    { index: 1, path: "$.a", skeleton: "One {x}" },
    { index: 2, path: "$.b[0]", skeleton: "Line 1\nLine 2\n" },
    { index: 3, path: "$.c", skeleton: "" },
  ];
  const text = formatStringsFile(entries);
  assert.deepEqual(
    [...parseStringsFile(text).entries].map(([index, value]) => ({ index, path: entries[index - 1].path, skeleton: value })),
    entries,
  );
});
