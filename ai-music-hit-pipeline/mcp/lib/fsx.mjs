// 工作区内的路径处理：读写都限定在工作区内（按真实路径判断，符号链接不能带出去）。
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ToolError } from "./errors.mjs";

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
  // 解析出来等于工作区根本身（空串）也允许：它就是工作区内的一个合法位置
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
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

/** 把下载好的音频先放到系统临时目录（独占创建），登记进项目后再删。 */
export async function writeTempFile(bytes, extension) {
  const path = join(tmpdir(), `ai-music-${randomUUID()}${extension}`);
  const handle = await open(path, "wx");
  try {
    await handle.writeFile(bytes);
  } catch (error) {
    // 写到一半失败：把已经建出来的文件删掉再报错，不留空壳
    await handle.close().catch(() => {});
    await rm(path, { force: true }).catch(() => {});
    throw error;
  }
  await handle.close();
  return path;
}

export async function removeQuietly(path) {
  await rm(path, { force: true });
}

/** 先写临时文件再改名，中断了也不会留下半截的登记文件。 */
export async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  const handle = await open(temporary, "w");
  try {
    await handle.writeFile(JSON.stringify(value, null, 2) + "\n");
  } finally {
    await handle.close();
  }
  await rename(temporary, path);
}

export async function readJsonIfPresent(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}
