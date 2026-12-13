import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  allLanguages,
  categoryOf,
  expandSamples,
  languageName,
  operands,
  pluralInfo,
  rangeCategory,
  resolveLang,
} from "../skills/precision-translator/scripts/lib/plurals.mjs";

const DATA = JSON.parse(
  readFileSync(new URL("../skills/precision-translator/scripts/data/cldr-plurals.json", import.meta.url), "utf8"),
);

test("操作数按 CLDR 定义拆分（可见小数位决定 v w f t）", () => {
  assert.deepEqual(operands("1"), { n: { units: 1n, scale: 0n }, i: 1n, v: 0n, w: 0n, f: 0n, t: 0n, e: 0n, c: 0n });
  assert.deepEqual(operands("1.0"), { n: { units: 10n, scale: 1n }, i: 1n, v: 1n, w: 0n, f: 0n, t: 0n, e: 0n, c: 0n });
  assert.deepEqual(operands("1.30"), { n: { units: 130n, scale: 2n }, i: 1n, v: 2n, w: 1n, f: 30n, t: 3n, e: 0n, c: 0n });
  assert.deepEqual(operands("1.03"), { n: { units: 103n, scale: 2n }, i: 1n, v: 2n, w: 2n, f: 3n, t: 3n, e: 0n, c: 0n });
  assert.deepEqual(operands("1.3c6"), { n: { units: 13000000n, scale: 1n }, i: 1300000n, v: 1n, w: 1n, f: 3n, t: 3n, e: 6n, c: 6n });
  assert.deepEqual(operands("1.5c-3"), { n: { units: 15n, scale: 4n }, i: 0n, v: 1n, w: 1n, f: 5n, t: 5n, e: -3n, c: -3n }); // 0.0015
  assert.throws(() => operands("abc"), /无法识别的数字/u);
});

test("样例展开：整数、小数区间、紧凑写法、遇省略号停止", () => {
  assert.deepEqual(expandSamples("1, 21, 31, 41, 51, 61, 71, 81, 101, 1001, …"), ["1", "21", "31", "41", "51", "61", "71", "81", "101", "1001"]);
  assert.deepEqual(expandSamples("2~16, 100, …", 30), ["2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "100"]);
  assert.deepEqual(expandSamples("0.0~1.5, 10.0, …"), ["0.0", "0.1", "0.2", "0.3", "0.4", "0.5", "0.6", "0.7", "0.8", "0.9", "1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "10.0"]);
  assert.deepEqual(expandSamples("0.00~0.04"), ["0.00", "0.01", "0.02", "0.03", "0.04"]);
  assert.deepEqual(expandSamples("1.0000001c6, 1.1c6, …"), ["1.0000001c6", "1.1c6"]);
  assert.deepEqual(expandSamples(""), []);
});

test("CLDR 官方样例全部命中对应分支（基数与序数词）", () => {
  const failures = [];
  let checked = 0;
  for (const type of ["cardinal", "ordinal"]) {
    for (const [lang, samples] of Object.entries(DATA.samples[type])) {
      for (const [category, list] of Object.entries(samples)) {
        for (const value of [...expandSamples(list.integer, 30), ...expandSamples(list.decimal, 30)]) {
          checked += 1;
          const got = categoryOf(lang, value, type);
          if (got !== category) failures.push(`${type} ${lang} ${category} ${value} -> ${got}`);
        }
      }
    }
  }
  assert.ok(checked > 10000, `只核对了 ${checked} 个样例`);
  assert.deepEqual(failures.slice(0, 20), [], `共 ${failures.length} 个样例不符（核对 ${checked} 个）`);
});

test("分支判定：常见语言的代表性数字", () => {
  assert.equal(categoryOf("en", "1"), "one");
  assert.equal(categoryOf("en", "0"), "other");
  assert.equal(categoryOf("en", "1.0"), "other"); // 数字一律按字符串传：1.0 在 JS 里会变成 "1"
  assert.equal(categoryOf("fr", "0"), "one");
  assert.equal(categoryOf("fr", "2"), "other");
  assert.equal(categoryOf("fr", "1000000"), "many");
  assert.equal(categoryOf("fr", "1c6"), "many");
  assert.equal(categoryOf("fr", "1c3"), "other");
  assert.deepEqual(["1", "2", "5", "21", "101", "111", "1.5"].map((n) => categoryOf("ru", n)), ["one", "few", "many", "one", "one", "many", "other"]);
  assert.deepEqual(["0", "1", "2", "3", "11", "100"].map((n) => categoryOf("ar", n)), ["zero", "one", "two", "few", "many", "other"]);
  assert.deepEqual(["1", "2", "3", "5"].map((n) => categoryOf("cs", n)), ["one", "few", "few", "other"]);
  assert.equal(categoryOf("cs", "1.5"), "many");
  assert.equal(categoryOf("ja", "1"), "other");
  assert.equal(categoryOf("zh", "2"), "other");
  assert.equal(categoryOf("pt-BR", "0"), "one");
  assert.equal(categoryOf("pt-PT", "0"), "other"); // CLDR 对 pt-PT 单独取则：只有 1 属于 one
  assert.equal(categoryOf("pt-PT", "1"), "one");
  assert.equal(categoryOf("pt-pt", "0"), "other"); // 大小写不敏感
  assert.equal(categoryOf("en", "21", "ordinal"), "one");
  assert.equal(categoryOf("en", "2", "ordinal"), "two");
  assert.equal(categoryOf("en", "3", "ordinal"), "few");
  assert.equal(categoryOf("en", "11", "ordinal"), "other");
  assert.equal(categoryOf("xx-nonsense", "1"), null);
  // hr/bs/sr：小数按小数部分的末位判定，如 1.1、2.1 归 one
  assert.equal(categoryOf("hr", "1.1"), "one");
  assert.equal(categoryOf("hr", "1.2"), "few");
});

test("语言标签解析与名称", () => {
  assert.equal(resolveLang("zh-Hant-TW"), "zh");
  assert.equal(resolveLang("pt-PT"), "pt-PT");
  assert.equal(resolveLang("pt_BR"), "pt");
  assert.equal(resolveLang("pt-BR"), "pt");
  assert.equal(resolveLang("es-419"), "es");
  assert.equal(resolveLang("sr-Latn-RS"), "sr");
  assert.equal(resolveLang("fil-PH"), "fil");
  assert.equal(resolveLang("xx"), null);
  assert.equal(languageName("ru"), "俄语 (Russian)");
  assert.equal(languageName("pt-BR"), "巴西葡萄牙语 (Brazilian Portuguese)");
  assert.equal(languageName("zh-Hant-TW"), "台湾繁体中文 (Traditional Chinese (Taiwan))");
  assert.equal(languageName("xx"), "xx");
  assert.deepEqual(pluralInfo("ru").categories, ["one", "few", "many", "other"]);
  assert.deepEqual(pluralInfo("ja").categories, ["other"]);
  assert.equal(pluralInfo("en", "ordinal").categories.join(","), "one,two,few,other");
});

test("区间取则：名词形式由起点和终点共同决定", () => {
  assert.equal(rangeCategory("ru", 2, 4), "few");
  assert.equal(rangeCategory("ru", 3, 5), "many");
  assert.equal(rangeCategory("ru", 1, 1), "one");
  assert.equal(rangeCategory("de", 2, 4), "other");
  assert.equal(rangeCategory("de", 1, 1), "one");
  assert.equal(rangeCategory("ar", 0, 2), "zero");
  assert.equal(rangeCategory("ja", 1, 3), "other");
  assert.equal(rangeCategory("xx", 1, 2), null);
});

test("数据覆盖面", () => {
  assert.ok(allLanguages("cardinal").length > 200);
  assert.ok(allLanguages("ordinal").length > 90);
  for (const { id, categories } of allLanguages("cardinal")) assert.ok(categories.includes("other"), `${id} 缺 other`);
});
