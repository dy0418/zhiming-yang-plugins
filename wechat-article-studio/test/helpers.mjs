// 测试辅助：启动命令行、建临时工作区、生成测试图片。
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

export const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const SCRIPTS = join(PLUGIN, "skills", "wechat-article-studio", "scripts");
export const GZH = join(SCRIPTS, "gzh.mjs");
export const FIXTURES = join(PLUGIN, "test", "fixtures");

const created = [];

function removeDir(dir) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      // Windows 上文件句柄释放得慢，等一下再试
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    }
  }
}

// 测试进程退出时删掉自己建的工作区，不给系统临时目录留垃圾
process.on("exit", () => {
  created.splice(0).forEach(removeDir);
});

/** 建一个临时工作区，进程退出时自动删除。keep 为 true 时保留，用来事后看产物。 */
export function workspace({ keep = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gzh-test-"));
  if (!keep) created.push(dir);
  return dir;
}

export function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

export function fixture(name) {
  return readFileSync(join(FIXTURES, name), "utf8");
}

/** 跑一次命令行：临时工作区通过 CLAUDE_PROJECT_DIR 传入，样本库不会落到真实工作区。 */
export function run(args, { cwd, env } = {}) {
  const dir = cwd || workspace();
  const result = spawnSync(process.execPath, [GZH, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  let json = null;
  try {
    json = JSON.parse(result.stdout);
  } catch (error) {
    json = null;
  }
  return { code: result.status, json, stdout: result.stdout, stderr: result.stderr, dir };
}

/** 生成一张渐变 PNG，用来测试配图和照片版式。 */
export function gradientPng(path, width = 900, height = 600) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) {
      const at = rowStart + 1 + x * 3;
      raw[at] = Math.round((x / width) * 255);
      raw[at + 1] = Math.round((y / height) * 200 + 30);
      raw[at + 2] = 180 - Math.round((x / width) * 120);
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, png);
  return png;
}

/**
 * 造一个样本库：viral 条爆款和 sub 条非爆款，爆款标题都带数字、提问、利害等要素，非爆款标题什么都不带。
 * 两组各支持到 40 条（5 轮 × 8 个基础标题），后缀里故意不放阿拉伯数字，免得干扰要素统计。
 */
export function syntheticCorpus({ viral = 24, sub = 24, category = "职场" } = {}) {
  const ORDINALS = ["二", "三", "四", "五"];
  const suffix = (index) => {
    const round = Math.floor(index / 8);
    return round === 0 ? "" : `（备选${ORDINALS[(round - 1) % ORDINALS.length]}${"续".repeat(Math.floor((round - 1) / ORDINALS.length))}）`;
  };
  const viralTitles = [
    "月薪5千和2万的人，差的不是上班的8小时",
    "为什么越努力的人，越不敢准时下班？",
    "千万别把加班当成努力",
    "下班后的2小时，我用这3招多读52本书",
    "被裁员那天，我才看懂公司的聊天群",
    "35岁的职场人，最怕接到猎头电话",
    "辞职回县城半年，我比在北京时更忙了",
    "真正拉开差距的，是下班后的2小时",
  ];
  const subTitles = [
    "关于团队协作的一些体会",
    "谈谈最近的部门调整",
    "季度总结与下季度安排",
    "会议纪要格式说明",
    "关于报销流程的调整",
    "读书笔记分享",
    "新人入职指引",
    "年度培训安排",
  ];
  const rows = [];
  for (let i = 0; i < viral; i += 1) {
    rows.push({ title: `${viralTitles[i % viralTitles.length]}${suffix(i)}`, category, reads: 100000 });
  }
  for (let i = 0; i < sub; i += 1) {
    rows.push({ title: `${subTitles[i % subTitles.length]}${suffix(i)}`, category, reads: 32000 });
  }
  return rows;
}
