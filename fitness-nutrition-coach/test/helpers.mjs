// 自测共用的小工具：跑脚本、建临时文件、读 .docx 的 zip 包、检查 XML 是否闭合。
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { inflateRawSync } from "node:zlib";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const skill = join(root, "skills", "fitness-nutrition-coach");
export const scripts = join(skill, "scripts");
export const tmp = mkdtempSync(join(tmpdir(), "fitness-coach-test-"));
// 测试进程退出时清掉临时目录
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

/** 跑一个脚本，返回退出码和输出；非零退出不抛错，方便测报错。工作区指向临时目录，不会写进真实工作区。 */
export function run(name, args = [], opts = {}) {
  const r = spawnSync(process.execPath, [join(scripts, name), ...args], {
    encoding: "utf8",
    cwd: opts.cwd || tmp,
    timeout: 60000,
    env: { ...process.env, CLAUDE_PROJECT_DIR: tmp },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, text: r.stdout + r.stderr };
}

/** 跑脚本并解析 --json 输出；失败时把输出带进错误信息。 */
export function runJson(name, args = [], opts = {}) {
  const r = run(name, [...args, "--json"], opts);
  if (r.code !== 0) throw new Error(`${name} 退出码 ${r.code}：${r.text}`);
  return JSON.parse(r.stdout);
}

/** 在临时目录里写一个文件，返回绝对路径。name 里可以带子目录。 */
export function write(name, content) {
  const p = join(tmp, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content, null, 2), "utf8");
  return p;
}

/** 读 .docx（zip），返回 { 条目名: 内容 }。只认写死的或 deflate 压缩的条目。 */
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
    out[name] = method === 0 ? data.toString("utf8") : inflateRawSync(data).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 取出 document.xml 里每个段落的纯文字。 */
export function paragraphs(documentXml) {
  const out = [];
  for (const [, p] of documentXml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)) {
    out.push([...p.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join(""));
  }
  return out;
}

/** XML 的标签是否都配对闭合（Word 打不开的文件多半是这里出了错）。 */
export function wellFormed(xml) {
  const stack = [];
  const re = /<(\/?)([A-Za-z][\w:-]*)(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[0].startsWith("<?") || m[0].startsWith("<!")) continue;
    if (m[3] === "/") continue;
    if (m[1] === "/") {
      if (stack.pop() !== m[2]) return false;
    } else stack.push(m[2]);
  }
  return stack.length === 0;
}

export const near = (a, b, eps = 0.051) => Math.abs(a - b) <= eps;
