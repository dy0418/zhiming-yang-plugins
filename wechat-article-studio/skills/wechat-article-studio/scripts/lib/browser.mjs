// 无头浏览器截图：调用本机的 Chrome / Edge / Chromium，不依赖任何 npm 包。
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { CliError } from "./cli.mjs";

const NAMES = ["chrome", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "msedge", "microsoft-edge"];
const ENTITY = { "&quot;": '"', "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": " " };

function onPath(name) {
  const extensions = process.platform === "win32" ? (process.env.PATHEXT || ".EXE").split(delimiter) : [""];
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    for (const extension of extensions) {
      const candidate = join(dir || ".", `${name}${extension}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** 本机上可能的浏览器，按优先级排列，只返回确实存在的。 */
export function candidateBrowsers() {
  const out = [];
  const env = process.env;
  if (process.platform === "win32") {
    if (env.LOCALAPPDATA) {
      for (const part of ["Google/Chrome/Application/chrome.exe", "Chromium/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"]) {
        out.push(join(env.LOCALAPPDATA, part));
      }
    }
    for (const variable of ["ProgramFiles", "ProgramFiles(x86)"]) {
      if (!env[variable]) continue;
      for (const part of ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe", "Chromium/Application/chrome.exe"]) {
        out.push(join(env[variable], part));
      }
    }
  } else if (process.platform === "darwin") {
    const apps = [
      ["Google Chrome", "Google Chrome"],
      ["Microsoft Edge", "Microsoft Edge"],
      ["Chromium", "Chromium"],
      ["Brave Browser", "Brave Browser"],
    ];
    for (const root of ["/Applications", join(env.HOME || "", "Applications")]) {
      for (const [name, exe] of apps) out.push(join(root, name, "Contents", "MacOS", exe));
    }
  }
  for (const name of NAMES) {
    const found = onPath(name);
    if (found) out.push(found);
  }
  return [...new Set(out)].filter((path) => existsSync(path));
}

export function findBrowser(explicit) {
  const wanted = explicit || process.env.GZH_BROWSER;
  if (wanted) {
    if (existsSync(wanted)) return wanted;
    throw new CliError(`--browser 指定的文件不存在：${wanted}`);
  }
  const found = candidateBrowsers();
  if (!found.length) {
    throw new CliError("没有找到 Chromium 内核浏览器（Chrome、Edge 或 Chromium）。装一个，或用 --browser 指定浏览器可执行文件的路径，或设置环境变量 GZH_BROWSER。");
  }
  return found[0];
}

/** 读 PNG 文件头里的宽高；不是 PNG 时返回 null。 */
export function pngSize(path) {
  const buffer = readFileSync(path);
  if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeDir(path) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      sleep(200);
    }
  }
}

/**
 * 打开一个本地 HTML 并截图。页面里的脚本把检测结果写在 <body data-fit> 上，
 * 这里从 --dump-dom 的输出里把它取回来。返回 { fit, error }，两者只有一个非空。
 */
export function screenshot({ browser, htmlPath, pngPath, width, height, scale = 2, timeout = 60000 }) {
  const profile = mkdtempSync(join(tmpdir(), "gzh-cover-"));
  const args = [
    "--headless",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--mute-audio",
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    `--force-device-scale-factor=${scale}`,
    "--virtual-time-budget=5000",
    `--screenshot=${pngPath}`,
    "--dump-dom",
    pathToFileURL(htmlPath).href,
  ];
  let result;
  try {
    result = spawnSync(browser, args, { timeout, maxBuffer: 128 * 1024 * 1024 });
  } finally {
    removeDir(profile);
  }
  if (result.error) return { fit: null, error: `浏览器没有响应：${result.error.message}` };
  const dom = result.stdout.toString("utf8");
  const found = /data-ready="1"[^>]*data-fit="([^"]*)"|data-fit="([^"]*)"[^>]*data-ready="1"/u.exec(dom);
  if (!found) {
    const tail = result.stderr.toString("utf8").replace(/\s+/gu, " ").slice(-240);
    return { fit: null, error: `页面没有渲染完成（浏览器返回码 ${result.status}）${tail ? `：${tail}` : ""}` };
  }
  const fit = JSON.parse((found[1] || found[2]).replace(/&(?:quot|amp|lt|gt|nbsp);/gu, (entity) => ENTITY[entity]));
  return { fit, error: null };
}
