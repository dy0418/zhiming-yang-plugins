// 命令行解析与 JSON 读取的容错
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, loadJson } from "../skills/k12-courseware-studio/scripts/lib/cli.mjs";
import { tmp } from "./helpers.mjs";

const spec = { flags: ["out", "only"], switches: ["check", "render"], short: { out: "o" } };

test("parseArgs：位置参数、带值选项、短名、开关、等号写法、-- 之后的都算位置参数", () => {
  const a = parseArgs(["dir", "--only", "slides,handout", "-o", "out dir", "--render=false", "--check"], spec);
  assert.deepEqual(a._, ["dir"]);
  assert.equal(a.flags.only, "slides,handout");
  assert.equal(a.flags.out, "out dir");
  assert.equal(a.switches.render, false);
  assert.equal(a.switches.check, true);
  const b = parseArgs(["x", "--out=y", "--", "--not-an-option", "-o"], spec);
  assert.deepEqual(b._, ["x", "--not-an-option", "-o"]);
  assert.equal(b.flags.out, "y");
  assert.deepEqual(parseArgs(["-5", "dir"], spec)._, ["-5", "dir"], "负数不是选项");
  assert.deepEqual(parseArgs([], spec), { _: [], flags: {}, switches: {} });
});

test("parseArgs：不认识的选项、缺值都会报错", () => {
  assert.throws(() => parseArgs(["dir", "--bogus"], spec), /不认识的选项：--bogus/);
  assert.throws(() => parseArgs(["dir", "--out"], spec), /选项 --out 后面要跟一个值/);
  assert.throws(() => parseArgs(["dir", "--out", "--check"], spec), /后面要跟一个值/);
  assert.throws(() => parseArgs(["dir", "--dpi=72"], spec), /不认识的选项：--dpi=72/);
});

test("loadJson：标准 JSON 原样读取（带 BOM 也行）", () => {
  const file = join(tmp(), "a.json");
  writeFileSync(file, '\uFEFF{"a": 1, "b": [1, 2]}');
  assert.deepEqual(loadJson(file), { data: { a: 1, b: [1, 2] }, fixed: "" });
});

test("loadJson：自动修掉多余的结尾逗号和字符串里的裸换行，并说明改了什么", () => {
  const file = join(tmp(), "b.json");
  writeFileSync(file, '{"a": 1, "list": [1, 2,], "text": "第一行\n第二行\r\n第三行\t结尾", "n": {"x": 0,},}');
  const r = loadJson(file);
  assert.deepEqual(r.data, { a: 1, list: [1, 2], text: "第一行\n第二行\n第三行\t结尾", n: { x: 0 } });
  assert.match(r.fixed, /3 个多余的结尾逗号/);
  assert.match(r.fixed, /2 处裸回车/);
});

test("loadJson：修不好的 JSON 报错时带行列号", () => {
  const file = join(tmp(), "c.json");
  writeFileSync(file, '{\n  "a": "少了引号,\n  "b": 1\n}');
  assert.throws(() => loadJson(file), /位置：第 2 行第 \d+ 列/);
  writeFileSync(file, '{"a": "字符串里的英文"双引号"}');
  assert.throws(() => loadJson(file), /位置：第 1 行/);
  writeFileSync(file, "这不是 JSON");
  assert.throws(() => loadJson(file), /位置：第 1 行第 1 列/, "完全不是 JSON 的内容也要报出位置");
});

test("loadJson：修正时不碰字符串里的转义引号和转义反斜杠", () => {
  const file = join(tmp(), "d.json");
  const tricky = '他说："hi"，然后是反斜杠 \\ 和转义引号 \" 结束';
  writeFileSync(file, JSON.stringify({ a: tricky, b: "第二行\n换行" }).slice(0, -1) + ",}");
  assert.deepEqual(loadJson(file).data, { a: tricky, b: "第二行\n换行" });
  assert.match(loadJson(file).fixed, /1 个多余的结尾逗号/);
});
