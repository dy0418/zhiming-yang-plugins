#!/usr/bin/env node
/**
 * 开发用：由 CLDR 数据生成 skills/precision-translator/scripts/data/cldr-plurals.json。
 *
 * 用法：node tools/build-plural-data.mjs <cldr-core 解压后的 supplemental 目录> <输出 json> [LICENSE 文件]
 * 取数来源：npm 包 cldr-core 的 supplemental/plurals.json、ordinals.json、pluralRanges.json。
 * 脚本只读取并解析 JSON，不执行数据包里的任何内容。CLDR 数据适用 Unicode License，
 * 许可见数据目录下的 LICENSE-CLDR.txt。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const [dir, outFile, licenseFile] = process.argv.slice(2);
if (!dir || !outFile) {
  console.error("用法：node build-plural-data.mjs <supplemental 目录> <输出 json> [LICENSE 文件]");
  process.exit(2);
}

const CATEGORIES = ["zero", "one", "two", "few", "many", "other"];
const read = (name) => JSON.parse(readFileSync(join(dir, name), "utf8")).supplemental;
const plurals = read("plurals.json");
const ordinals = read("ordinals.json");
const pluralRanges = read("pluralRanges.json");

/** CLDR 49 把样例直接接在规则后面（"i = 1 and v = 0 @integer 1 @decimal 0.0~1.5, …"），这里拆开。 */
function splitRule(raw) {
  const at = raw.search(/\s@(?:integer|decimal)\b/u);
  if (at < 0) return { rule: raw.trim(), integer: "", decimal: "" };
  const rest = raw.slice(at);
  const integer = /@integer\s+(.*?)(?=\s*@decimal\s|$)/su.exec(rest);
  const decimal = /@decimal\s+(.*)$/su.exec(rest);
  return { rule: raw.slice(0, at).trim(), integer: (integer?.[1] ?? "").trim(), decimal: (decimal?.[1] ?? "").trim() };
}

const out = {
  _cldrVersion: plurals.version._cldrVersion,
  _unicodeVersion: plurals.version._unicodeVersion,
  _source: "cldr-core (npm) supplemental/plurals.json, ordinals.json, pluralRanges.json",
  _license: "Unicode License — see LICENSE-CLDR.txt",
  cardinal: {},
  ordinal: {},
  ranges: {},
  samples: { cardinal: {}, ordinal: {} },
};

const summary = { cardinal: 0, ordinal: 0, ranges: 0, samples: 0 };
// CLDR 新版的语言 ID 用连字符（pt-PT、kok-Latn），旧版用下划线；统一成连字符。
const hyphenate = (id) => id.replace(/_/gu, "-");
for (const [type, table] of [
  ["cardinal", plurals["plurals-type-cardinal"]],
  ["ordinal", ordinals["plurals-type-ordinal"]],
]) {
  for (const [langId, entry] of Object.entries(table)) {
    const lang = hyphenate(langId);
    const rules = {};
    const samples = {};
    for (const category of CATEGORIES) {
      const raw = entry[`pluralRule-count-${category}`];
      if (raw === undefined) continue;
      const { rule, integer, decimal } = splitRule(raw);
      rules[category] = rule;
      samples[category] = { integer, decimal };
      summary.samples += integer.split(/[~,]/u).filter(Boolean).length + decimal.split(/[~,]/u).filter(Boolean).length;
    }
    if (!("other" in rules)) throw new Error(`${type}/${lang} 没有 other 分支`);
    out[type][lang] = rules;
    out.samples[type][lang] = samples;
    summary[type] += 1;
  }
}

for (const [langId, entry] of Object.entries(pluralRanges.plurals)) {
  const ranges = {};
  for (const [key, value] of Object.entries(entry)) {
    const match = /^pluralRange-start-(\w+)-end-(\w+)$/u.exec(key);
    if (!match) continue;
    ranges[`${match[1]}-${match[2]}`] = value;
  }
  out.ranges[hyphenate(langId)] = ranges;
  summary.ranges += 1;
}

const target = resolve(outFile);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify(out, null, 1)}\n`, "utf8");
if (licenseFile) {
  writeFileSync(join(dirname(target), "LICENSE-CLDR.txt"), readFileSync(licenseFile), "utf8");
}
console.log(
  `CLDR ${out._cldrVersion} (Unicode ${out._unicodeVersion}): ` +
    `cardinal ${summary.cardinal} languages, ordinal ${summary.ordinal}, ranges ${summary.ranges}, ` +
    `${summary.samples} sample groups -> ${target}`,
);
