// 渲染检查：把课件或文档转成逐页图片，方便检查版式。走 LibreOffice（ZCode 自带的 zcode-soffice，或系统里的 soffice）加 pdftoppm。
// 找不到工具时返回原因，由调用方提示手工打开检查。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// 在 PATH（以及 ZCode 预装工具目录）里找一个可执行文件，返回绝对路径；找不到返回空串
export function findTool(name) {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const dirs = [...(process.env.PATH || "").split(delimiter), join(homedir(), ".zcode", "preinstalled-tools", "production", "bin")];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return "";
}

export function renderTools() {
  const soffice = findTool("zcode-soffice") || findTool("soffice");
  const pdftoppm = findTool("pdftoppm");
  return { soffice, pdftoppm, ok: !!soffice && !!pdftoppm };
}

const pad2 = (n) => String(n).padStart(2, "0");

/**
 * 把 .pptx 或 .docx 渲染成图片。返回 { dir, images, error }；error 非空时 images 为空并说明原因。
 * 图片写到 <outDir>/<主文件名>-01.png、-02.png …… 渲染用的中间 PDF 会删掉。
 */
export function render(file, { outDir, dpi = 96, timeout = 240000 } = {}) {
  const input = resolve(file);
  const tools = renderTools();
  if (!tools.ok) return { dir: "", images: [], error: `找不到 ${tools.soffice ? "" : "LibreOffice（zcode-soffice / soffice）"}${!tools.soffice && !tools.pdftoppm ? "和" : ""}${tools.pdftoppm ? "" : "pdftoppm"}，无法自动渲染` };
  if (!existsSync(input)) return { dir: "", images: [], error: `找不到文件：${input}` };
  const stem = basename(input, extname(input));
  const dir = resolve(outDir || join(input, "..", "render"));
  mkdirSync(dir, { recursive: true });
  // 只清掉上一次为这个文件生成的图和中间 PDF，目录里别的东西不动
  for (const name of readdirSync(dir)) if (name.startsWith(`${stem}-`) && name.endsWith(".png")) rmSync(join(dir, name));
  const pdf = join(dir, `${stem}.pdf`);
  rmSync(pdf, { force: true, maxRetries: 3 });
  // 每次转换用独立的临时配置目录：LibreOffice 同一个配置目录只能跑一个实例，几个进程同时渲染时共用会互相打断。
  // 首次调用偶尔会遇到预装工具没就绪，所以失败后隔两秒再试一次。
  const profile = mkdtempSync(join(tmpdir(), "k12cw-lo-"));
  let failure = "";
  try {
    for (let attempt = 1; attempt <= 2 && !existsSync(pdf); attempt += 1) {
      const run = spawnSync(tools.soffice, ["--headless", `-env:UserInstallation=${pathToFileURL(profile).href}`, "--convert-to", "pdf", "--outdir", dir, input], { encoding: "utf8", timeout, windowsHide: true });
      if (run.status === 0 && existsSync(pdf)) break;
      const detail = String(run.stderr || run.stdout || run.error?.message || "").replace(/\s+/g, " ").trim().slice(-240);
      failure = `LibreOffice 转换失败${detail ? `：${detail}` : ""}。已自动重试过一次；多半是预装工具一时没就绪，稍后重新运行即可，或直接双击文件打开检查`;
      if (attempt === 1) spawnSync(process.execPath, ["-e", "setTimeout(() => process.exit(0), 2000)"]);
    }
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10 });
  }
  if (failure || !existsSync(pdf)) return { dir, images: [], error: failure || "LibreOffice 转换失败" };
  const prefix = `${stem}-page`;
  const png = spawnSync(tools.pdftoppm, ["-png", "-r", String(dpi), pdf, join(dir, prefix)], { encoding: "utf8", timeout, windowsHide: true });
  rmSync(pdf, { force: true, maxRetries: 3 });
  if (png.status !== 0) return { dir, images: [], error: `pdftoppm 转图失败：${String(png.stderr || png.error || "").slice(0, 240)}` };
  // pdftoppm 的页码补零位数随总页数变化，这里统一改成两位
  const pages = readdirSync(dir).filter((name) => new RegExp(`^${prefix}-\\d+\\.png$`).test(name)).sort((a, b) => parseInt(a.match(/(\d+)\.png$/)[1], 10) - parseInt(b.match(/(\d+)\.png$/)[1], 10));
  const images = pages.map((name, i) => {
    const target = join(dir, `${stem}-${pad2(i + 1)}.png`);
    renameSync(join(dir, name), target);
    return target;
  });
  if (!images.length) return { dir, images: [], error: "转换生成了 PDF，但没有得到页面图片" };
  return { dir, images };
}
