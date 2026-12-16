// 测试公用：临时目录（退出时清理）、XML 良构性检查、调用生成器、读取 Office 文件的内部部件。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzip } from "../skills/k12-courseware-studio/scripts/lib/deps.mjs";

export const SKILL = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills", "k12-courseware-studio");
export const PLUGIN = resolve(SKILL, "..", "..");
export const BUILD = join(SKILL, "scripts", "build-courseware.mjs");
export const EXAMPLE = join(SKILL, "references", "examples");

const tempDirs = [];
process.on("exit", () => { for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
// 建一个本进程退出时自动删除的临时目录
export function tmp(prefix = "k12cw-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
export const json = (file) => JSON.parse(readFileSync(file, "utf8"));

// XML 良构性：标签配对、标签闭合、属性引号成对、文本里没有落单的尖括号。返回空串表示没问题。
export function xmlProblem(xml) {
  const s = String(xml).replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g, "");
  const stack = [];
  const tag = /<(\/)?([A-Za-z_][\w.:-]*)([^>]*?)(\/)?>/g;
  let m;
  while ((m = tag.exec(s))) {
    const [, closing, name, attrs, selfClosing] = m;
    if ((attrs.match(/"/g) || []).length % 2) return `<${name}> 的属性引号不成对`;
    if (closing) {
      const top = stack.pop();
      if (top !== name) return `标签不配对：期待 </${top}>，遇到 </${name}>`;
    } else if (!selfClosing) stack.push(name);
  }
  if (/[<>]/.test(s.replace(tag, ""))) return "文本里有没转义的尖括号";
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(s.replace(/<!DOCTYPE[^>]*>/g, ""))) return "文本里有没转义的 &";
  return stack.length ? `标签没闭合：${stack.join(", ")}` : "";
}

// 运行生成器，返回 { status, out }
export function run(args, { cwd } = {}) {
  const r = spawnSync(process.execPath, [BUILD, ...args], { encoding: "utf8", timeout: 120000, cwd });
  if (r.error) throw r.error;
  return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, stderr: r.stderr };
}

// 读取 .pptx 或 .docx 里的全部部件：{ 部件名: 文本或 Buffer }
export function parts(file) {
  const out = {};
  for (const p of unzip(readFileSync(file))) out[p.name] = /\.(xml|rels)$/.test(p.name) ? p.data.toString("utf8") : p.data;
  return out;
}
export const listFiles = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

// 复制示例课时到临时目录，返回课时目录
export function copyExample(dir, name = "lesson") {
  const lesson = join(dir, name);
  mkdirSync(join(lesson, "assets"), { recursive: true });
  for (const f of ["design.json", "slides.json"]) writeFileSync(join(lesson, f), readFileSync(join(EXAMPLE, f)));
  copyFileSync(join(EXAMPLE, "assets", "balance.jpg"), join(lesson, "assets", "balance.jpg"));
  return lesson;
}
