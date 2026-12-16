// 共享 CLI 小工具：参数解析、输出、Markdown 表格、文件写出。零依赖。
import { readFileSync, writeFileSync } from "node:fs";

export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      flags[a.slice(2)] = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    } else pos.push(a);
  }
  return { pos, flags };
}

export function usage(text) {
  console.log(text);
}

export function fail(msg, code = 1) {
  console.error("错误：" + msg);
  process.exit(code);
}

export function todayStr(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

export function mdTable(headers, rows) {
  const lines = [];
  lines.push("| " + headers.join(" | ") + " |");
  lines.push("|" + headers.map(() => "---").join("|") + "|");
  for (const row of rows) {
    lines.push("| " + row.map((c) => String(c ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ")).join(" | ") + " |");
  }
  return lines.join("\n");
}

// 读取 JSON 文件，解析失败时报错退出。
export function readJson(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    fail("读不到文件 " + path + "（" + e.message + "）", 2);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    fail("JSON 解析失败 " + path + "（" + e.message + "）", 2);
  }
}

// 写 JSON 文件（带换行收尾）。
export function writeJson(path, obj) {
  writeFileSync(path, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

// 保存 Markdown：写入 `# 标题` + 生成头 + 正文，返回写入的路径。
export function saveMd(path, title, body, meta = {}) {
  const parts = ["# " + title, "", "> 由智驾全链路技术专家脚本生成于 " + todayStr()];
  for (const [k, v] of Object.entries(meta)) {
    if (v !== undefined && v !== null && v !== "") parts.push("> " + k + "：" + v);
  }
  parts.push("", body.trimEnd(), "");
  writeFileSync(path, parts.join("\n"), "utf8");
  return path;
}
