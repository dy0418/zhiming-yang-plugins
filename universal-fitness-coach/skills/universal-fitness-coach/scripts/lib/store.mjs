// 档案目录的约定。所有数据都在 <工作区>/fitness/profiles/<档案编号>/ 下：
//   profile.json    档案
//   plan.json       当前计划
//   log.jsonl       训练记录，一行一次训练课
//   checkins.jsonl  身体与恢复打卡，一行一次
//   tests.jsonl     体能测试，一行一项
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fail, readJsonFile, readJsonlFile, writeTextAtomic } from "./util.mjs";

export const ID_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
export const FILES = {
  profile: "profile.json",
  plan: "plan.json",
  log: "log.jsonl",
  checkin: "checkins.jsonl",
  test: "tests.jsonl",
};

/** 工作区的确定顺序：--root 参数、CLAUDE_PROJECT_DIR、当前目录。 */
export function dataRoot(flags = {}) {
  const root = flags.root ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  return join(resolve(String(root)), "fitness");
}

export function checkId(id) {
  if (!ID_RE.test(String(id ?? ""))) {
    fail("档案编号只能用小写字母、数字、连字符和下划线，以字母或数字开头，例如 me、zhangsan");
  }
  return String(id);
}

export const dirOf = (root, id) => join(root, "profiles", id);
export const hasProfile = (root, id) => existsSync(join(dirOf(root, id), FILES.profile));

export function needProfile(root, id) {
  if (!hasProfile(root, id)) {
    fail(`没有找到档案「${id}」。先用 init 建档，例如：node fitness.mjs init ${id} --name 姓名 --age 30 --sex 男 --height 175 --weight 70`);
  }
}

export const readProfile = (root, id) => readJsonFile(join(dirOf(root, id), FILES.profile), "档案 profile.json");
export const readPlan = (root, id) => readJsonFile(join(dirOf(root, id), FILES.plan), "计划 plan.json");
export const readLogs = (root, id) => readJsonlFile(join(dirOf(root, id), FILES.log)).map((record) => record.data);
export const readCheckins = (root, id) => readJsonlFile(join(dirOf(root, id), FILES.checkin)).map((record) => record.data);
export const readTests = (root, id) => readJsonlFile(join(dirOf(root, id), FILES.test)).map((record) => record.data);

export function listProfiles(root) {
  const dir = join(root, "profiles");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => hasProfile(root, name))
    .map((id) => {
      const profile = readProfile(root, id) ?? {};
      return { id, name: profile.name ?? "", goal: profile.goal ?? "", updatedAt: profile.updatedAt ?? "" };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function writeJson(dir, file, data) {
  mkdirSync(dir, { recursive: true });
  writeTextAtomic(join(dir, file), JSON.stringify(data, null, 2) + "\n");
}

export function appendRecord(root, id, file, record) {
  const dir = dirOf(root, id);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, file), JSON.stringify(record) + "\n", "utf8");
}

/** 删除第 number 条记录（按非空行从 1 数起，和 entries 命令显示的序号一致），返回被删的记录。 */
export function removeRecord(root, id, file, number) {
  const path = join(dirOf(root, id), file);
  const lines = (existsSync(path) ? readFileSync(path, "utf8") : "").split(/\r?\n/);
  const records = readJsonlFile(path);
  if (!Number.isInteger(number) || number < 1 || number > records.length) {
    fail(`序号应是 1 到 ${records.length} 之间的整数，收到的是「${number}」`);
  }
  const target = records[number - 1];
  const kept = lines.filter((_, i) => i !== target.line);
  writeTextAtomic(path, kept.join("\n"));
  return target.data;
}
