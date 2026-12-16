#!/usr/bin/env node
/**
 * 开发用：变异检查。逐个把关键逻辑改坏，跑一遍测试，确认测试能抓到；每次改完都恢复原样。
 * 用法：node tools/mutation-check.mjs
 *
 * 没有列进来的三处，是明知测不到的：
 * - protect 里 Math.min(wanted, blocks)：splitSkeleton 自己会丢掉空的部分，结果一样，这行只是省掉无谓的循环；
 * - JSON 回写后的结构自检：它是永远不该触发的守卫，底层 jsonShape 在 test/json.test.mjs 里有测试；
 * - blank 里保留换行的那一行：现有的识别规则下观察不到差别，留着是为了以后加按行识别的规则时不出错。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lib = (name) => resolve(root, "skills/precision-translator/scripts", name === "translation-guard.mjs" ? name : `lib/${name}`);
const N_LINES = ["const n =", "    exponent >= 0n", "      ? { units: mantissa * pow10(exponent), scale: BigInt(fracRaw.length) }", "      : { units: mantissa, scale: BigInt(fracRaw.length) - exponent };"].join("\n");
const mutations = [
  ["detect.mjs", "if (count === 0) errors.push(`标记", "if (false) errors.push(`标记", "丢失的标记不报"],
  ["detect.mjs", "else if (count > 1) errors.push(`标记", "else if (count > 2) errors.push(`标记", "重复的标记放宽到 3 次"],
  ["detect.mjs", `if (bare && /[A-Za-z]/u.test(s[m.index + m[0].length] ?? "")) continue;`, "", "50% salt 被当成占位符"],
  ["detect.mjs", `if (!m[0].toLowerCase().startsWith("www") && /[\\w@]/u.test(s[start - 1] ?? "")) continue;`, "", "链接前的字母数字不再拦"],
  ["detect.mjs", `".,;:!?'\\"".includes(tail) || unbalanced`, "false || unbalanced", "链接结尾的标点不剥离"],
  ["detect.mjs", `if (!isBlank(lines[i - 1])) continue;`, "", "骨架可以在段落中间切"],
  ["detect.mjs", `if (/["']/u.test(value)) errors.push(`, "if (false) errors.push(", "属性值里的引号不拦"],
  ["detect.mjs", "if (arg.kind === \"simple\") out.push([i, arg.end]);", "out.push([i, arg.end]);", "ICU 分支参数整体被保护"],
  ["icu.mjs", "if (s[i] !== \",\") return null;", "", "分支参数类型名后的逗号不再要求"],
  ["icu.mjs", `"{}|".includes(text[i + 1] ?? "")`, `"}|".includes(text[i + 1] ?? "")`, "撇号后面是 { 时不再算危险"],
  ["check.mjs", "if (ordered(a).join(\"\\u0001\") !== ordered(b).join(\"\\u0001\")) {", "if (false) {", "printf 顺序不查"],
  ["check.mjs", "if (missing.length) {", "if (false) {", "select 丢分支不报"],
  ["check.mjs", "if (!keysB.includes(\"other\")) {", "if (false) {", "缺 other 不报"],
  ["check.mjs", "if (!re.test(sourcePlain) || allowed.includes(base)) continue;", "if (!re.test(sourcePlain)) continue;", "目标语允许的文字系统也报"],
  ["check.mjs", "if (pa.length !== pb.length) warnings.push(", "if (false) warnings.push(", "段落数变化不提醒"],
  ["check.mjs", "if (tagProblems(source, lineA).length === 0) errors.push(", "if (true) errors.push(", "原文本来就不配对时也怪译文"],
  ["check.mjs", "if (to < from * 0.3) warnings.push(", "if (to < from * 0.03) warnings.push(", "过短的译文几乎不提醒"],
  ["check.mjs", "if (riskyAllB > riskyAllA) {", "if (false) {", "危险撇号不报"],
  ["plurals.mjs", "if (!isInteger(x)) return false;", "", "小数也能命中整数区间"],
  ["plurals.mjs", N_LINES, "const n = { units: mantissa, scale: BigInt(fracRaw.length) };", "紧凑数的指数不再并入 n"],
  ["json-strings.mjs", "i += 6;\n          // 代理对", "i += 5;\n          // 代理对", "\\u 转义少走一位"],
  ["translation-guard.mjs", "if (errors.length && !values.force) {\n    errors.push(\"有错误，没有写出输出文件。改好译文骨架", "if (false) {\n    errors.push(\"有错误，没有写出输出文件。改好译文骨架", "有错误也写出输出文件"],
];

const runTests = () => {
  const result = spawnSync(process.execPath, ["--test", "test/*.test.mjs"], { cwd: root, encoding: "utf8" });
  const output = `${result.stdout}${result.stderr}`;
  const tests = Number(/ℹ tests (\d+)/u.exec(output)?.[1] ?? 0);
  return { ok: result.status === 0, tests, failed: Number(/ℹ fail (\d+)/u.exec(output)?.[1] ?? 0) };
};

const baseline = runTests();
console.log(`基线：${baseline.ok ? "通过" : "失败"}，${baseline.tests} 条测试`);
const survivors = [];
for (const [file, from, to, note] of mutations) {
  const path = lib(file);
  const original = readFileSync(path, "utf8");
  const count = original.split(from).length - 1;
  if (count !== 1) {
    survivors.push(`${file}：${note}（要改的代码出现 ${count} 次，变异没有生效）`);
    continue;
  }
  writeFileSync(path, original.replace(from, to));
  let result;
  try {
    result = runTests();
  } finally {
    writeFileSync(path, original);
  }
  const caught = !result.ok && result.tests === baseline.tests;
  console.log(`${caught ? "抓到" : "漏掉"}  ${file}：${note}（失败 ${result.failed} 条，共 ${result.tests} 条）`);
  if (!caught) survivors.push(`${file}：${note}`);
}
console.log(survivors.length ? `存活 ${survivors.length} 个：\n${survivors.join("\n")}` : `全部 ${mutations.length} 个变异都被抓到`);
process.exit(survivors.length ? 1 : 0);
