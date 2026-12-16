// Where files live and how they are written. Every write goes through a temp file and
// a rename so an interrupted run never leaves a half-written issue.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
}

// Exit codes: 0 ok, 2 usage or environment, 3 a gate refused (prompt guard, image check, release).
export const EXIT = { ok: 0, unexpected: 1, usage: 2, gate: 3 };

export const workspaceDir = () => resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
export const studioDir = (override) => resolve(override || join(workspaceDir(), "ootd-studio"));
export const issueDir = (studio, issueId) => join(studio, issueId);

export function assertIssueId(issueId) {
  if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,24}$/.test(String(issueId ?? ""))) {
    throw new InputError(`期刊编号格式不对：${issueId}（应为 日期-造型编号，例如 2026-12-15-w01）`);
  }
  return issueId;
}

export function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new InputError(`${file} 不是合法的 JSON：${error.message}`);
  }
}

// Move the finished temporary file over the target. On Windows the rename can be refused
// for a moment when something else (an indexer, a virus scanner) has the target open,
// so it is tried a few times before the error is reported.
export function replaceFile(tmp, file) {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (error) {
      if (attempt >= 4 || !["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (attempt + 1));
    }
  }
}

export function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1) + "\n");
  replaceFile(tmp, file);
}

export function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text.endsWith("\n") ? text : text + "\n");
  replaceFile(tmp, file);
}

export function readText(file) {
  if (!existsSync(file)) throw new InputError(`找不到文件：${file}`);
  return readFileSync(file, "utf8");
}

export function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readText(file).split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new InputError(`${file} 第 ${index + 1} 行不是合法的 JSON`);
    }
  });
}

export function appendJsonl(file, entry) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(entry) + "\n");
}

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function listIssues(studio) {
  if (!existsSync(studio)) return [];
  return readdirSync(studio).filter((name) => /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/.test(name) && existsSync(join(studio, name, "issue.json"))).sort();
}
