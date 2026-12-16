// 命令行公用部分：读 JSON（容忍手写时的常见小错）、解析参数、报错退出。
import { readFileSync } from "node:fs";

// 读 JSON。手写的大文件常有两类小错：多写了结尾逗号、字符串里直接敲了回车。先按标准解析，失败后修掉这两类再试一次。
// 返回 { data, fixed }，fixed 是自动修正的说明；修不好就抛出带行列号的错误。
export function loadJson(path) {
  const raw = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  const attempt = (text) => {
    try {
      return { data: JSON.parse(text) };
    } catch (error) {
      // Node 的报错多数带 position；完全没有 JSON 样子的内容不带，按第 1 行第 1 列报
      const at = /position (\d+)/.exec(error.message);
      const pos = at ? Number(at[1]) : 0;
      const before = text.slice(0, pos);
      const line = before.split("\n").length;
      const col = pos - before.lastIndexOf("\n");
      throw new Error(`${error.message}\n  位置：第 ${line} 行第 ${col} 列`);
    }
  };
  try {
    return { ...attempt(raw), fixed: "" };
  } catch (first) {
    let commas = 0, breaks = 0;
    const out = [];
    let inString = false;
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i];
      if (inString) {
        if (ch === "\\") { out.push(ch, raw[i + 1] ?? ""); i += 1; continue; }
        if (ch === '"') inString = false;
        if (ch === "\n" || ch === "\r") { // 字符串里的裸回车改成转义的换行
          if (ch === "\r" && raw[i + 1] === "\n") continue;
          out.push("\\n");
          breaks += 1;
          continue;
        }
        if (ch === "\t") { out.push("\\t"); continue; }
        out.push(ch);
        continue;
      }
      if (ch === '"') { inString = true; out.push(ch); continue; }
      if (ch === ",") { // 结尾逗号：后面只剩空白和 } 或 ]
        const rest = raw.slice(i + 1).match(/^\s*/)[0];
        const next = raw[i + 1 + rest.length];
        if (next === "}" || next === "]") { commas += 1; continue; }
      }
      out.push(ch);
    }
    const second = attempt(out.join(""));
    const fixed = [commas ? `去掉了 ${commas} 个多余的结尾逗号` : "", breaks ? `把字符串里的 ${breaks} 处裸回车改成了换行符` : ""].filter(Boolean).join("，");
    return { ...second, fixed };
  }
}

// 解析命令行参数。flags 是带值的选项名，switches 是开关，short 是短名（如 { out: "o" }）。
// 遇到不认识的参数直接报错，免得把拼错的选项当成输入文件。
export function parseArgs(argv, { flags = [], switches = [], short = {} } = {}) {
  const out = { _: [], flags: {}, switches: {} };
  const alias = Object.fromEntries(Object.entries(short).map(([name, s]) => [s, name]));
  const isOption = (s) => /^--?[a-z]/i.test(s);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") { out._.push(...argv.slice(i + 1)); break; }
    if (!isOption(a)) { out._.push(a); continue; }
    const [head, inline] = a.split("=");
    const name = alias[head.replace(/^-+/, "")] ?? head.replace(/^-+/, "");
    if (flags.includes(name)) {
      const value = inline ?? argv[i + 1];
      if (value === undefined || isOption(value)) throw new Error(`选项 ${head} 后面要跟一个值`);
      out.flags[name] = value;
      if (inline === undefined) i += 1;
    } else if (switches.includes(name)) out.switches[name] = inline ? inline !== "false" : true;
    else throw new Error(`不认识的选项：${a}`);
  }
  return out;
}
