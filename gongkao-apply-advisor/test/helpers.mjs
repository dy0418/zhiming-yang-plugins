// 自测共用的小工具：跑脚本、建临时文件、读 .docx/.xlsx 的 zip 包、XML 良构检查。
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { inflateRawSync } from "node:zlib";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const scripts = join(root, "skills", "gongkao-apply-advisor", "scripts");
export const tmp = mkdtempSync(join(tmpdir(), "gongkao-apply-test-"));
// 测试进程退出时清掉临时目录（rmSync 同步删，异步的收尾函数在退出时不会跑）
const created = new Set([tmp]);
process.on("exit", () => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
export function trackTemp(dir) {
  created.add(String(dir));
  return dir;
}

/** 跑一个脚本，返回退出码和输出；非零退出不抛错，方便测报错。 */
export function run(name, args = [], opts = {}) {
  const r = spawnSync(process.execPath, [join(scripts, name), ...args], { encoding: "utf8", cwd: opts.cwd || tmp, timeout: 60000, input: opts.input || "" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, text: r.stdout + r.stderr };
}

/** 跑脚本并解析 --json 输出；失败时把输出带进错误信息。 */
export function runJson(name, args = [], opts = {}) {
  const r = run(name, args, opts);
  if (r.code !== 0) throw new Error(`${name} 退出码 ${r.code}：${r.text}`);
  const match = /\{[\s\S]*\}/.exec(r.stdout);
  if (!match) throw new Error(`${name} 的输出里没有 JSON：${r.stdout.slice(0, 300)}`);
  return JSON.parse(match[0]);
}

/** 在临时目录里写一个文件，返回绝对路径。name 里可以带子目录。Buffer 按二进制写。 */
export function write(name, content) {
  const p = join(tmp, name);
  mkdirSync(dirname(p), { recursive: true });
  if (Buffer.isBuffer(content)) writeFileSync(p, content);
  else writeFileSync(p, String(content), "utf8");
  return p;
}

/** 只要临时目录里的路径，不创建文件（脚本会自己写，或按"拒绝覆盖"语义要求文件不存在）。 */
export function path(name) {
  return join(tmp, name);
}

/** 读 zip（docx/xlsx），返回 { 条目名: Buffer }。只认写死的或 deflate 压缩的条目。 */
export function readZip(path) {
  const buf = readFileSync(path);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("找不到 zip 的结束记录");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    out[name] = method === 0 ? data : inflateRawSync(data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 一个简单的 XML 良构性检查：标签配对。自闭合按整段匹配是否以 /> 结尾判断（捕获组在这里不可靠）。 */
export function wellFormed(xml) {
  const text = String(xml);
  const stack = [];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)(?:\s[^>]*?)?>/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[2];
    if (m[1] === "/") {
      const top = stack.pop();
      if (top !== name) return `闭合不配对：期待 </${top}>，遇到 </${name}>`;
    } else if (!m[0].endsWith("/>")) stack.push(name);
  }
  if (stack.length) return `未闭合的标签：${stack.join(", ")}`;
  return null;
}

/** 取出 document.xml 里每个段落的纯文字。 */
export function paragraphs(documentXml) {
  const out = [];
  for (const [, p] of documentXml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)) {
    out.push([...p.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join(""));
  }
  return out;
}

export const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;
