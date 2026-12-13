// 各脚本共用的小工具：读命令行参数、校验数字、对齐输出、解析颜色。
// 零依赖，需要 Node.js 18 及以上。

import { normalizeHex } from "./color.mjs";
import { lookupColorName } from "./color-names.mjs";

export const out = (s = "") => process.stdout.write(s + "\n");
export function fail(msg) {
  console.error(msg);
  process.exit(1);
}

// --name value、--name=value 和单横线的 -o value 都认
export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = /^(--?[a-zA-Z][\w-]*)(?:=([\s\S]*))?$/.exec(a);
    if (m) {
      const name = m[1].replace(/^--?/, "");
      const next = argv[i + 1];
      flags[name] = m[2] !== undefined ? m[2] : next !== undefined && !/^(--?[a-zA-Z]|-\d)/.test(next) ? argv[++i] : true;
    } else pos.push(a);
  }
  return { pos, flags };
}

// 必填数字
export function num(v, name, min, max) {
  const n = Number(v);
  if (v === undefined || v === true || !Number.isFinite(n) || n < min || n > max) fail(`参数 ${name} 需要 ${min} 到 ${max} 之间的数字`);
  return n;
}
// 可选数字：没给返回 undefined
export function optNum(v, name, min, max) {
  if (v === undefined) return undefined;
  return num(v, name, min, max);
}

// 终端里一个汉字占两格，按显示宽度对齐标签
export function width(s) {
  let w = 0;
  for (const ch of s) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return w;
}
export function row(label, value, size = 14) {
  out(label + " ".repeat(Math.max(1, size - width(label))) + value);
}

// 保留 n 位小数，去掉多余的 0
export function round(n, digits = 1) {
  return String(Number(n.toFixed(digits)));
}

// 颜色写法：#RGB、#RRGGBB、RRGGBB，或色名表里的中文名（藏青、驼色、雾霾蓝、黑色、纯白）
// 返回大写 hex；认不出时 fail，并提示怎么写
export function colorOf(value, label = "颜色") {
  const s = String(value ?? "").trim();
  if (s === "") fail(`没有给${label}`);
  if (normalizeHex(s)) return normalizeHex(s);
  const byName = lookupColorName(s);
  if (byName) return byName;
  fail(`认不出${label}「${s}」：请写 #RRGGBB，或色名表里的中文名，如 藏青、驼色、雾霾蓝、黑色、纯白`);
}

// 读 JSON 文件并给出友好的报错
export async function readJson(path, { readFile }) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    fail(`读不了文件 ${path}：${e.code === "ENOENT" ? "文件不存在" : e.message}`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    fail(`${path} 不是合法的 JSON：${e.message}`);
  }
}
