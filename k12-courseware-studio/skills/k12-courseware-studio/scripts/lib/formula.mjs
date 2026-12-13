// 展示公式的图片渲染：找一个带 matplotlib 的 Python，把整份课件里的公式一次性交给 formula.py，结果缓存在内存里。
// 公式里有汉字时 mathtext 排不了，这类公式和 Python 不可用时的全部公式都退回文字近似写法。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const BASE_PT = 100; // formula.py 的渲染字号；像素尺寸除以 DPI 换算成英寸后，再乘 目标字号 / BASE_PT
export const DPI = 300;
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

// ZCode 自带的 zcode-python 优先（带 matplotlib），其次是系统里的 python3 / python
export function findPython() {
  const exe = process.platform === "win32" ? ".exe" : "";
  const bundled = join(homedir(), ".zcode", "preinstalled-tools", "production", "bin", `zcode-python${exe}`);
  const candidates = [process.env.K12CW_PYTHON, "zcode-python", bundled, "python3", "python"].filter(Boolean);
  for (const cmd of candidates) {
    if (cmd === bundled && !existsSync(bundled)) continue;
    let probe;
    try {
      probe = spawnSync(cmd, ["-I", "-c", "import matplotlib, PIL"], { encoding: "utf8", timeout: 30000, windowsHide: true });
    } catch {
      continue;
    }
    if (probe.status === 0) return cmd;
  }
  return "";
}

export function createFormulas({ ink = "1B2430", warn = () => {} } = {}) {
  const python = findPython();
  const cache = new Map(); // latex → { w, h, data } | { error }
  return {
    get available() {
      return !!python;
    },
    // 在排版之前把所有公式渲染好。latte 是去重后的 LaTeX 字符串数组。
    prepare(latexList) {
      const todo = [...new Set(latexList.map((s) => String(s).trim()).filter((s) => s && !cache.has(s) && !CJK.test(s)))];
      if (!todo.length) return;
      if (!python) {
        warn("没有找到带 matplotlib 的 Python（ZCode 自带的 Python 不可用或被关闭），展示公式改用文字近似写法");
        return;
      }
      const run = spawnSync(python, ["-I", join(here, "formula.py")], {
        input: JSON.stringify({ color: `#${ink}`, items: todo.map((latex) => ({ latex })) }),
        encoding: "utf8",
        timeout: 180000,
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
      });
      let results = [];
      try {
        results = JSON.parse(run.stdout).results;
      } catch {
        warn(`公式渲染进程失败：${String(run.stderr || run.error || "没有输出").slice(0, 300)}`);
        results = todo.map(() => ({ ok: false }));
      }
      todo.forEach((latex, i) => cache.set(latex, results[i]?.ok ? results[i] : { error: results[i]?.error || "渲染失败" }));
      for (const latex of todo) {
        const hit = cache.get(latex);
        if (hit.error) warn(`公式「${latex}」渲染失败，已改用文字近似：${hit.error}`);
      }
    },
    // 取某条公式的图片信息；返回 null 表示应当用文字写法
    get(latex) {
      const key = String(latex).trim();
      if (CJK.test(key)) return null;
      const hit = cache.get(key);
      return hit && !hit.error ? { w: hit.w, h: hit.h, data: `image/png;base64,${hit.png}` } : null;
    },
  };
}
