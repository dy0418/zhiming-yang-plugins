// 工作区内的路径处理：读写都限定在工作区内（按真实路径判断，符号链接不能带出去），
// 输出文件一律独占创建、不覆盖已有文件。
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ToolError } from "./errors.mjs";
import { slug } from "./text.mjs";

export function projectDir(env = process.env) {
  return env.ZCODE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || process.cwd();
}

async function realpathOfNearest(path) {
  const missing = [];
  for (let current = path; ; current = dirname(current)) {
    try {
      return join(await realpath(current), ...missing.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT" || dirname(current) === current) throw error;
      missing.push(basename(current));
    }
  }
}

/** 工作区内的绝对真实路径。目标还不存在时取最近的已存在祖先来判断，所以新文件的保存位置同样受限。 */
export async function resolveInWorkspace(value, label, base) {
  const absolute = isAbsolute(value) ? value : resolve(base, value);
  let root;
  let real;
  try {
    root = await realpath(base);
    real = await realpathOfNearest(absolute);
  } catch {
    throw new ToolError(`${label} 无法访问：${value}`);
  }
  const rel = relative(root, real);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ToolError(`${label} 必须在工作区内：${value}`);
  }
  return real;
}

export async function pathExists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 用户指定的保存位置：必须在工作区内、不能已存在。扩展名可以不写（按实际格式补），
 * 写了就必须是 .mp3 / .wav；实际格式和写的扩展名不一致时，保存阶段会改成实际格式。
 */
export async function resolveOutputPath(value, base) {
  const target = await resolveInWorkspace(value, "output_path", base);
  // .mp3 这种只有扩展名的名字，Node 当成没有扩展名，会存出 .mp3.mp3。
  if (basename(target).startsWith(".")) throw new ToolError(`output_path 的文件名不能以 . 开头：${value}`);
  const extension = extname(target).toLowerCase();
  if (extension && extension !== ".mp3" && extension !== ".wav") {
    throw new ToolError(`output_path 只支持 .mp3 或 .wav 扩展名：${value}`);
  }
  if (await pathExists(target)) throw new ToolError(`output_path 已存在，不会覆盖：${value}`);
  return target;
}

/** 独占写入；目标刚好被占用（并发调用、改扩展名后撞上已有文件）时不覆盖，改用 -2 … -9 后缀。返回实际路径。 */
export async function saveNewFile(target, bytes) {
  try {
    await mkdir(dirname(target), { recursive: true });
    const stem = target.slice(0, target.length - extname(target).length);
    const extension = extname(target);
    for (let n = 1; ; n += 1) {
      const candidate = n === 1 ? target : `${stem}-${n}${extension}`;
      try {
        await writeFile(candidate, bytes, { flag: "wx" });
        return candidate;
      } catch (error) {
        if (error?.code !== "EEXIST" || n >= 9) throw error;
      }
    }
  } catch (error) {
    throw new ToolError(`音频已生成，但写入工作区失败：${error?.code ?? "写入错误"}`);
  }
}

/** 读取工作区里的普通文件，超过 maxBytes 的不读进内存。 */
export async function readWorkspaceFile(value, label, maxBytes, base) {
  const absolute = await resolveInWorkspace(value, label, base);
  let info;
  try {
    info = await lstat(absolute);
  } catch {
    throw new ToolError(`${label} 读不到：${value}`);
  }
  if (!info.isFile()) throw new ToolError(`${label} 不是普通文件：${value}`);
  if (info.size > maxBytes) throw new ToolError(`${label} 超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限：${value}`);
  return readFile(absolute);
}

/** 默认保存位置：工作区 generated-audio/ 下，时间戳 + 角色名 + 文本开头。 */
export function defaultOutputPath(base, parts, extension) {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..+$/, "")
    .replace("T", "-");
  return join(base, "generated-audio", `${stamp}-${parts.map((part) => slug(part)).join("-")}${extension}`);
}
