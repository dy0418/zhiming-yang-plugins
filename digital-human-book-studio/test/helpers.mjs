// 自测用的辅助：临时工作区、命令行调用、假 ZIP、假书稿、用 ffmpeg 造的测试素材。
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { findTools } from "../skills/digital-human-book-studio/scripts/lib/compose.mjs";

export const CLI = fileURLToPath(new URL("../skills/digital-human-book-studio/scripts/book.mjs", import.meta.url));

export async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), "book-studio-test-"));
  return { dir, clean: () => rm(dir, { recursive: true, force: true }) };
}

export function cli(args, cwd) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 26 });
  return { code: result.status, out: result.stdout ?? "", err: result.stderr ?? "" };
}

export function hasFfmpeg() {
  try {
    findTools();
    return true;
  } catch {
    return false;
  }
}

export function ffmpeg(args, cwd) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`ffmpeg 失败：${result.stderr}`);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    let value = (crc ^ byte) & 0xff;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    crc = (crc >>> 8) ^ value;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 造一个最小的 ZIP（全部 deflate），用来测 EPUB 和 DOCX 的读取。 */
export function zip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuffer = Buffer.from(name);
    const raw = Buffer.from(data);
    const packed = deflateRawSync(raw);
    const crc = crc32(raw);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(nameBuffer.length, 26);
    header.writeUInt16LE(0, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBuffer.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, nameBuffer, packed);
    central.push(entry, nameBuffer);
    offset += header.length + nameBuffer.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const SENTENCES = [
  "人并不是每时每刻都在理性地做判断，大多数时候靠的是直觉。",
  "先出现的数字会悄悄拉动后面的估计，哪怕那个数字毫无道理。",
  "把一个复杂的问题换成一个简单的问题来回答，自己却察觉不到。",
  "过度自信来自于只看得见已知的部分，看不见没发生过的可能。",
  "改变一个人的决定，往往只需要换一种说法。",
];

/** 造足够长的中文正文：按句循环，每三句一段。 */
export function filler(chars, { prefix = "" } = {}) {
  const paragraphs = [];
  let size = 0;
  for (let n = 0; size < chars; n += 3) {
    const paragraph = [0, 1, 2].map((k) => SENTENCES[(n + k) % SENTENCES.length]).join("");
    paragraphs.push(`${prefix}${paragraph}`);
    size += paragraph.length;
  }
  return paragraphs.join("\n\n");
}

/** 一本带章节的小书（txt 用），正文足够切出多块。 */
export function bookText({ chapters = 3, charsPerChapter = 700, preamble = true } = {}) {
  const parts = [];
  if (preamble) parts.push("前言", filler(300));
  for (let n = 1; n <= chapters; n += 1) parts.push(`第${"一二三四五六七八九十"[n - 1]}章 第${n}章的标题`, filler(charsPerChapter, { prefix: `这是第${n}章。` }));
  parts.push("后记", filler(200));
  return parts.join("\n\n");
}
