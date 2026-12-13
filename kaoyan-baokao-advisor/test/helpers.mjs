// 自测共用的小工具：跑脚本、建临时文件、读 .pptx 的 zip 包、检查 XML 是否闭合。
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { inflateRawSync } from "node:zlib";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const skill = join(root, "skills", "kaoyan-baokao-advisor");
export const scripts = join(skill, "scripts");
export const lib = join(scripts, "lib");
export const refs = join(skill, "references");
export const data = join(skill, "data");
const dirs = [];
const temp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
export const tmp = temp("kaoyan-test-");
// 测试进程退出时清掉临时目录（node:test 每个文件是一个进程，每个进程各清各的）
process.on("exit", () => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** 跑一个脚本，返回退出码和输出；非零退出不抛错，方便测报错。 */
export function run(name, args = [], opts = {}) {
  const file = join(scripts, name);
  const r = spawnSync(process.execPath, [file, ...args], { encoding: "utf8", cwd: opts.cwd || tmp, timeout: 120000 });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, text: r.stdout + r.stderr };
}

/** 跑脚本并解析 --json 输出；失败时把输出带进错误信息。 */
export function runJson(name, args = [], opts = {}) {
  const r = run(name, args, opts);
  if (r.code !== 0) throw new Error(`${name} 退出码 ${r.code}：${r.text}`);
  return JSON.parse(r.stdout);
}

/** 在主临时目录里写一个文件，返回绝对路径。name 里可以带子目录。 */
export function write(name, content) {
  const p = join(tmp, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
  return p;
}

export const readRef = (name) => readFileSync(join(refs, name), "utf8");

/** 列出目录下的全部文件（递归），返回相对于基目录的 POSIX 风格路径。 */
export function listFiles(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(p.slice(base.length + 1).replace(/\\/g, "/"));
  }
  return out;
}

/** 读 zip（.pptx 就是 zip），返回 { 条目名: 内容 }。只认写死的或 deflate 压缩的条目。 */
export function readZip(path) {
  const buf = readFileSync(path);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("找不到 zip 的结束记录");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i += 1) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const bytes = buf.subarray(start, start + csize);
    out[name] = method === 0 ? bytes.toString("utf8") : inflateRawSync(bytes).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 检查 XML 的标签是否配对闭合。返回空字符串表示没问题。 */
export function xmlClosed(xml) {
  const stack = [];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>|<\/([^>]+)>|<([^>/\s]+)([^>]*)>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[1] !== undefined) {
      const top = stack.pop();
      if (top !== m[1]) return `闭合标签 </${m[1]}> 对应的是 <${top}>`;
    } else if (m[2] !== undefined && !/\/\s*$/.test(m[3])) {
      stack.push(m[2]);
    }
  }
  return stack.length ? `标签 <${stack[stack.length - 1]}> 没有闭合` : "";
}

/** 取出 .pptx 的幻灯片，按页码排好序。 */
export function slides(pptx) {
  const zip = readZip(pptx);
  return Object.keys(zip)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
    .map((name) => zip[name]);
}

/** 幻灯片里的纯文字。 */
export const slideText = (xml) => [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join("|");

export const near = (a, b, eps = 0.051) => Math.abs(a - b) <= eps;
export const near6 = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
