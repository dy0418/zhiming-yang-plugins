// 职位表读取与列识别：支持 .xlsx / .csv / .json，自动按表头关键词识别职位表的列。
// xlsx 解析只用 Node 自带模块（zip 用 zlib 解压，字符串在 sharedStrings 或单元格里）。
// 真实职位表来自官方下载，各年份、各省份的列名不完全一致，所以识别用同义词表 + 包含匹配，
// 识别不了的列会原样列出，由报告写明"未识别"，不猜。
import { inflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { die } from "./cli.mjs";

// ---------- zip 读取（只读本地文件头记录的条目，够解 xlsx 用） ----------

function readZipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 xlsx（zip）文件：找不到 zip 结束记录。老版 .xls 文件本脚本读不了，请另存为 .xlsx 或 .csv。");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = {};
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    entries[name] = method === 0 ? data : inflateRawSync(data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const xmlText = (s) =>
  String(s ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** 把一个 <si> 片段里所有 <t> 的文字拼起来（富文本单元格拆成多个 run）。 */
function siText(si) {
  return [...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join("");
}

/** 列字母（A、AB）转 0 起始的列号。 */
export function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || "");
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** 解析 xlsx 的一个工作表，返回二维数组（值：字符串或数字）。 */
function parseSheet(sheetXml, shared) {
  const rows = [];
  for (const rowMatch of sheetXml.matchAll(/<row[^>]*?>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    let fallbackCol = 0;
    for (const c of rowMatch[1].matchAll(/<c\b([^>]*?)\/>|<c\b([^>]*?)>([\s\S]*?)<\/c>/g)) {
      const attrs = c[1] !== undefined ? c[1] : c[2];
      const inner = c[3] || "";
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs);
      let col = ref ? colIndex(ref[1]) : fallbackCol;
      fallbackCol = Math.max(fallbackCol, col) + 1;
      const type = /\bt="(\w+)"/.exec(attrs);
      let value = "";
      const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
      const is = /<is>([\s\S]*?)<\/is>/.exec(inner);
      if ((type && type[1] === "inlineStr") || (!type && is)) {
        value = siText(is ? is[1] : inner);
      } else if (type && type[1] === "s" && v && shared[Number(v[1])] !== undefined) {
        value = shared[Number(v[1])];
      } else if (type && type[1] === "str" && v) {
        value = xmlText(v[1]);
      } else if (type && type[1] === "b" && v) {
        value = v[1] === "1" ? "TRUE" : "FALSE";
      } else if (v && Number.isFinite(Number(v[1]))) {
        const n = Number(v[1]);
        value = Number.isInteger(n) ? n : n;
      } else if (v) {
        value = xmlText(v[1]);
      }
      cells[col] = value;
    }
    rows.push(cells);
  }
  return rows;
}

/** 读 xlsx 的所有工作表；sheetName 指定表名或序号（1 起始）。 */
export function readXlsx(path, { sheet } = {}) {
  const entries = readZipEntries(readFileSync(path));
  const shared = [];
  if (entries["xl/sharedStrings.xml"]) {
    const xml = entries["xl/sharedStrings.xml"].toString("utf8");
    for (const si of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(siText(si[1]));
  }
  const wbXml = entries["xl/workbook.xml"] ? entries["xl/workbook.xml"].toString("utf8") : "";
  const relsXml = entries["xl/_rels/workbook.xml.rels"] ? entries["xl/_rels/workbook.xml.rels"].toString("utf8") : "";
  const relTarget = {};
  for (const rel of relsXml.matchAll(/<Relationship\b[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"[^>]*?\/>/g)) relTarget[rel[1]] = rel[2].replace(/^\//, "").replace(/^xl\//, "");
  const sheets = [];
  for (const s of wbXml.matchAll(/<sheet\b[^>]*?name="([^"]+)"[^>]*?r:id="([^"]+)"[^>]*?\/>/g)) sheets.push({ name: xmlText(s[1]), rid: s[2] });
  if (!sheets.length) {
    // 个别生成器把属性顺序写反，兜底按顺序找 sheet 条目
    for (const s of wbXml.matchAll(/<sheet\b[^>]*?>/g)) {
      const name = /name="([^"]+)"/.exec(s[0]);
      const rid = /r:id="([^"]+)"/.exec(s[0]);
      if (name && rid) sheets.push({ name: xmlText(name[1]), rid: rid[1] });
    }
  }
  if (!sheets.length) die("xlsx 里找不到工作表（workbook.xml 解析失败）");
  let chosen = sheets[0];
  if (sheet !== undefined && !/^\d+$/.test(String(sheet))) {
    const byName = sheets.find((s) => s.name === String(sheet) || s.name.includes(String(sheet)));
    if (!byName) die(`找不到名为「${sheet}」的工作表；这个文件里有：${sheets.map((s) => s.name).join("、")}`);
    chosen = byName;
  } else if (sheet !== undefined) {
    chosen = sheets[Number(sheet) - 1] || sheets[0];
  }
  const target = relTarget[chosen.rid] || `worksheets/sheet${sheets.indexOf(chosen) + 1}.xml`;
  const key = target.includes("/") ? target : `xl/${target}`;
  const xml = (entries[key] || entries[`xl/${target}`])?.toString("utf8");
  if (xml === undefined) die(`xlsx 里找不到工作表数据：${target}`);
  return { sheets: sheets.map((s) => s.name), sheetName: chosen.name, rows: parseSheet(xml, shared) };
}

// ---------- CSV / JSON ----------

function decodeMaybeGbk(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.toString("utf8").replace(/^\uFEFF/, "");
  const utf8 = buf.toString("utf8");
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad === 0) return utf8;
  try {
    const gbk = new TextDecoder("gbk").decode(buf);
    if (!(gbk.match(/\uFFFD/g) || []).length) return gbk;
  } catch {
    /* 没有 gbk 解码器时按 utf8 结果返回 */
  }
  return utf8;
}

/** 按引号规则切一行 CSV；delimiter 是一个字符。 */
function splitCsvLine(line, d) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === d) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function readCsv(path) {
  const text = decodeMaybeGbk(readFileSync(path)).replace(/\r\n?/g, "\n");
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  if (!lines.length) die(`CSV 是空的：${path}`);
  const head = lines[0];
  const cand = [",", "\t", ";", "|"];
  let best = ",";
  let bestCount = 0;
  for (const d of cand) {
    const n = splitCsvLine(head, d).length;
    if (n > bestCount) {
      bestCount = n;
      best = d;
    }
  }
  const rows = lines.map((l) => splitCsvLine(l, best));
  return { sheetName: "csv", rows };
}

export function readJsonRows(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    die(`文件不是合法的 JSON：${path}（${e.message}）`);
  }
  if (!Array.isArray(data) || !data.length || typeof data[0] !== "object") die("JSON 职位表应是一个对象数组，第一项也要是对象");
  const headers = Object.keys(data[0]);
  const rows = data.map((obj) => headers.map((h) => (obj[h] === undefined || obj[h] === null ? "" : obj[h])));
  return { sheetName: "json", rows: [headers, ...rows] };
}

// ---------- 列识别 ----------

const norm = (s) => String(s ?? "").toLowerCase().replace(/[\s\u3000]/g, "").replace(/[（(].*?[)）]/g, "");

/** 职位表列 → 字段 的同义词表。匹配顺序：先精确后包含；同名列按 fields 里的先后优先。 */
export const FIELDS = [
  ["dept", ["部门名称", "招录机关", "用人单位", "招聘单位", "单位名称", "主管部门"]],
  ["subDept", ["用人司局", "内设机构", "司局"]],
  ["post", ["职位名称", "招考职位", "岗位名称", "职位简称", "岗位"]],
  ["code", ["职位代码", "岗位代码", "职位编号"]],
  ["attrs", ["职位属性", "岗位类别", "职位类别"]],
  ["nature", ["机构性质", "单位性质"]],
  ["level", ["机构层级", "单位层级"]],
  ["examType", ["考试类别", "试卷类别", "笔试类别"]],
  ["count", ["招考人数", "招录人数", "计划招录人数", "招聘人数", "招考数量", "计划数"]],
  ["applied", ["报名人数", "报考人数", "审查通过人数", "过审人数", "缴费人数", "报名合格人数"]],
  ["major", ["专业要求", "所学专业", "招聘专业", "专业名称", "专业"]],
  ["edu", ["学历要求", "学历层次", "学历"]],
  ["degree", ["学位要求", "学位"]],
  ["politics", ["政治面貌要求", "政治面貌"]],
  ["baseYears", ["基层工作最低年限", "基层工作年限", "最低工作年限", "基层工作经历"]],
  ["serviceProject", ["服务基层项目工作经历", "服务基层项目", "定向招考", "定向"]],
  ["interviewRatio", ["面试人选比例", "面试人员比例", "面试比例"]],
  ["location", ["工作地点", "工作城市", "工作地区"]],
  ["age", ["年龄要求", "年龄"]],
  ["gender", ["性别要求", "性别"]],
  ["hukou", ["户籍要求", "户籍", "生源地要求"]],
  ["note", ["职位备注", "其他条件", "其他要求", "备注", "岗位要求", "职位要求", "备注说明"]],
  ["phone", ["咨询电话", "联系电话"]],
];

/** 给一组表头找出各字段对应的列名。返回 { mapping, unmatched }。 */
export function mapColumns(headers) {
  const normalized = headers.map((h) => ({ raw: String(h ?? "").trim(), n: norm(h) }));
  const used = new Set();
  const mapping = {};
  // 第一轮：精确匹配
  for (const [field, syns] of FIELDS) {
    for (const cell of normalized) {
      if (used.has(cell.raw) || !cell.n) continue;
      if (syns.some((s) => norm(s) === cell.n)) {
        mapping[field] = cell.raw;
        used.add(cell.raw);
        break;
      }
    }
  }
  // 第二轮：包含匹配（同义词越长越优先，避免"专业"抢走"专业名称"）
  const remaining = normalized.filter((c) => c.n && !used.has(c.raw));
  for (const [field, syns] of FIELDS) {
    if (mapping[field]) continue;
    const withLen = syns.map((s) => [s, norm(s).length]).sort((a, b) => b[1] - a[1]);
    for (const [s] of withLen) {
      const hit = remaining.find((c) => !used.has(c.raw) && (c.n.includes(norm(s)) || norm(s).includes(c.n)) && Math.min(c.n.length, norm(s).length) >= 2);
      if (hit) {
        mapping[field] = hit.raw;
        used.add(hit.raw);
        break;
      }
    }
  }
  const unmatched = normalized.filter((c) => c.raw && !used.has(c.raw)).map((c) => c.raw);
  return { mapping, unmatched: [...new Set(unmatched)] };
}

/**
 * 读一份职位表，返回标准化结果：
 *   { source, sheetName, headerRowNo, headers, mapping, unmatched, records }
 * records 是 { 字段: 值 } 的对象数组（字段名用识别到的原始表头）。
 */
export function readPositionTable(path, { sheet } = {}) {
  const lower = String(path).toLowerCase();
  let parsed;
  if (lower.endsWith(".xlsx")) parsed = readXlsx(path, { sheet });
  else if (lower.endsWith(".csv") || lower.endsWith(".txt")) parsed = readCsv(path);
  else if (lower.endsWith(".json")) parsed = readJsonRows(path);
  else die(`职位表只支持 .xlsx / .csv / .json，收到：${path}（老版 .xls 请先另存为 .xlsx）`);

  const { rows } = parsed;
  // 在前 15 行里找表头行：匹配到同义词最多、非空单元格也多的那一行
  let headerIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const cells = rows[i].map((v) => String(v ?? "").trim());
    const nonEmpty = cells.filter(Boolean).length;
    const matched = FIELDS.reduce((n, [, syns]) => n + (cells.some((c) => syns.some((s) => norm(s) === norm(c))) ? 1 : 0), 0);
    const score = matched * 100 + nonEmpty;
    if (score > bestScore) {
      bestScore = score;
      headerIdx = i;
    }
  }
  const headers = rows[headerIdx].map((v) => String(v ?? "").trim());
  const width = headers.length;
  const records = rows
    .slice(headerIdx + 1)
    .map((r) => {
      const obj = {};
      headers.forEach((h, i) => {
        const v = r[i];
        obj[h] = v === undefined || v === null ? "" : typeof v === "string" ? v.trim() : v;
      });
      return obj;
    })
    .filter((obj) => Object.values(obj).some((v) => v !== "" && v !== undefined));
  const { mapping, unmatched } = mapColumns(headers);
  return { source: String(path), sheetName: parsed.sheetName, headerRowNo: headerIdx + 1, headers, mapping, unmatched, records };
}

/** 按字段名取职位记录里的值；字段没识别到就返回空串。 */
export function field(record, mapping, key) {
  const col = mapping[key];
  if (!col) return "";
  const v = record[col];
  return v === undefined || v === null ? "" : String(v).trim();
}

/** 从"2""2人""1（面向残疾人）"里取第一个整数；取不到返回 0。 */
export function parseCount(v) {
  const m = /(\d+)\s*人?/.exec(String(v ?? "").replace(/[，,]/g, (c) => (c === "，" ? "," : c)));
  return m ? Number(m[1]) : 0;
}

/** 3:1 / 4比1 这样的面试比例，返回倍数（数字）；识别不了返回 3（最常见的默认值）并提示。 */
export function parseRatio(v) {
  const m = /(\d+)\s*[:：比]\s*(\d+)/.exec(String(v ?? ""));
  if (m && Number(m[2]) > 0) return Number(m[1]) / Number(m[2]);
  return null;
}
