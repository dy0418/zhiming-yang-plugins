// 极简 ZIP 读取：只为 EPUB 和 DOCX 取出单个条目，不依赖第三方库。不支持 ZIP64、分卷和加密。
import { inflateRawSync } from "node:zlib";
import { CliError } from "./errors.mjs";

const END_OF_CENTRAL_DIR = 0x06054b50;
const CENTRAL_DIR_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

export function readZip(bytes) {
  let eocd = -1;
  const floor = Math.max(0, bytes.length - 22 - 65535);
  for (let at = bytes.length - 22; at >= floor; at -= 1) {
    if (bytes.readUInt32LE(at) === END_OF_CENTRAL_DIR) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new CliError("不是有效的 ZIP 文件：找不到中央目录结尾记录");
  if (bytes.readUInt16LE(eocd + 4)) throw new CliError("暂不支持分卷 ZIP");
  const total = bytes.readUInt16LE(eocd + 10);
  let at = bytes.readUInt32LE(eocd + 16);
  if (total === 0xffff || at === 0xffffffff) throw new CliError("暂不支持 ZIP64 格式");

  const entries = new Map();
  for (let n = 0; n < total; n += 1) {
    if (bytes.readUInt32LE(at) !== CENTRAL_DIR_ENTRY) throw new CliError("ZIP 文件损坏：中央目录无法解析");
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extraLength + commentLength;
    entries.set(name, { flags, method, size, local });
  }

  return {
    names: [...entries.keys()],
    read(name) {
      const entry = entries.get(name);
      if (!entry) return undefined;
      if (entry.flags & 1) throw new CliError(`ZIP 条目已加密，无法读取：${name}`);
      if (bytes.readUInt32LE(entry.local) !== LOCAL_FILE_HEADER) throw new CliError(`ZIP 文件损坏：${name}`);
      const start = entry.local + 30 + bytes.readUInt16LE(entry.local + 26) + bytes.readUInt16LE(entry.local + 28);
      const packed = bytes.subarray(start, start + entry.size);
      if (entry.method === 0) return packed;
      if (entry.method === 8) return inflateRawSync(packed);
      throw new CliError(`ZIP 压缩方式不支持（${entry.method}）：${name}`);
    },
  };
}
