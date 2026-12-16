#!/usr/bin/env node
// 资格体检与职位表筛选。零依赖，需要 Node.js 18 及以上。
//
//   node filter-positions.mjs profile [--out <profile.json>]
//   node filter-positions.mjs check --profile <profile.json> [--json]
//   node filter-positions.mjs match --positions <职位表.xlsx|csv|json> --profile <profile.json>
//                                 [--sheet <工作表名>] [--sort competition|code] [--limit 40]
//                                 [--out <短名单.json>] [--xlsx <短名单.xlsx>]
//
// 体检按当年公告和《报考指南》的硬条件逐条判断；规则出处见 references/eligibility-rules.md。
// 年龄窗口、报名节点等年份相关的数字取自内置预设（--exam guokao2027，默认），
// 省考等用 --exam custom 并在档案里给出 ageMax / ageAnchor / regEnd 自己的数字。
// 脚本不联网：职位表是官方发布的文件，公告类信息由对话里的联网检索补充。

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyDir, die, mdTable, num, parseArgs, pct, r1, readJson, today, writeJson } from "./lib/cli.mjs";
import { GUOKAO_2027, PRESETS, bornBetween, bornFrom } from "./lib/presets.mjs";
import { field, mapColumns, parseCount, parseRatio, readPositionTable } from "./lib/sheet-io.mjs";
import { Workbook } from "./lib/xlsx.mjs";

const USAGE = `node filter-positions.mjs profile [--out <profile.json>]
node filter-positions.mjs check --profile <profile.json> [--json]
node filter-positions.mjs match --positions <职位表.xlsx|csv|json> --profile <profile.json>
                              [--sheet <工作表>] [--exam guokao2027|custom] [--sort competition|code]
                              [--limit 40] [--out <短名单.json>] [--xlsx <短名单.xlsx>]`;

// 只有直接运行本文件时才走命令行流程；被测试 import 时只提供下面的判定函数。
const isMain = (() => {
  try {
    return process.argv[1] ? resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
  } catch {
    return false;
  }
})();
void isMain;

// ---------- 档案 ----------

const PROFILE_TEMPLATE = {  称呼: "示例考生",
  exam: "guokao2027",
  birthDate: "1999-06",
  gender: "女",
  degree: "本科",
  hasDegree: true,
  majors: ["法学"],
  politics: "中共党员",
  isFresh: true,
  freshMasterDegree: false,
  baseWorkYears: 0,
  serviceProjectOk: false,
  veteran5y: false,
  civilServantStatus: "无",
  disqualified: [],
  acceptPolice: true,
  acceptRemote: true,
  homeCity: "杭州",
  preferredProvinces: ["浙江", "上海"],
  healthNotes: [],
  ageMax: null,
  ageAnchor: null,
};

const degreeRank = { 大专: 1, 中专: 1, 高中: 0, 本科: 2, 硕士: 3, 博士: 4 };

/** 考生的学历档位（1 大专 → 4 博士）；非法值直接终止。 */
function rankOf(profile) {
  return degreeRank[profile.degree] ?? die(`档案里 degree 要是大专/本科/硕士/博士，收到：${profile.degree}`);
}

// ---------- 通用判定函数（导出给测试用） ----------

export const norm = (s) => String(s ?? "").toLowerCase().replace(/[\s\u3000]/g, "");

/** 学历要求的判定。返回 { ok, mode, required, note } 或 null（没有学历列）。 */
export function checkEdu(requireText, candidateRank) {
  const t = norm(requireText);
  if (!t || /不限|无要求|无$/.test(t)) return { ok: true, mode: "none", required: 0 };
  const found = [];
  for (const [name, rank] of Object.entries(degreeRank)) {
    if (rank >= 1 && t.includes(norm(name))) found.push(rank);
  }
  if (/研究生/.test(t) && !found.length) found.push(3);
  if (!found.length) return { ok: true, mode: "unknown", required: 0, note: `学历要求「${requireText}」没识别出层次，请人工核对` };
  const min = Math.min(...found);
  const only = /仅限|只限|仅面向/.test(t);
  if (only) return { ok: candidateRank === min, mode: "only", required: min, note: candidateRank === min ? "" : `仅限「${rankName(min)}」，你是「${rankName(candidateRank)}」` };
  if (/及以上|以上/.test(t)) return { ok: candidateRank >= min, mode: "min", required: min, note: candidateRank >= min ? "" : `要求「${rankName(min)}及以上」` };
  // 没写"及以上"的多选列表（如"大专或本科"）按集合判断
  return { ok: found.includes(candidateRank), mode: "set", required: min, note: found.includes(candidateRank) ? "" : `学历要求是「${requireText}」` };
}

function rankName(rank) {
  return Object.entries(degreeRank).find(([, r]) => r === rank)?.[0] || `${rank}`;
}

/** 专业匹配。返回 { status: pass|fail|verify, matched } */
export function checkMajor(requireText, candidateMajors) {
  const t = String(requireText ?? "").trim();
  if (!t || /^(不限|无|专业不限|不限专业)$/.test(t.replace(/（[^）]*）/g, "").trim())) return { status: "pass", matched: "不限" };
  const mine = (Array.isArray(candidateMajors) ? candidateMajors : String(candidateMajors ?? "").split(/[、，,;；\s]+/)).map(norm).filter(Boolean);
  if (!mine.length) return { status: "verify", matched: "" };
  const positions = t.split(/[、，,;；]+/).map((s) => s.trim()).filter(Boolean);
  for (const pos of positions) {
    const p = norm(pos);
    if (!p || /^不限$/.test(p)) continue;
    for (const m of mine) {
      if (!m) continue;
      if (p === m || (p.includes(m) && m.length >= 2) || (m.includes(p) && p.length >= 2)) return { status: "pass", matched: pos };
    }
  }
  // 没有直接命中：职位写的是大类（以"类"结尾）时，需要人工对照专业目录
  const isCategory = positions.some((p) => /类$/.test(p.trim()));
  return { status: isCategory ? "verify" : "fail", matched: "" };
}

/** 政治面貌。 */
export function checkPolitics(requireText, candidate) {
  const t = norm(requireText);
  if (!t || /不限|无要求|无$/.test(t)) return { status: "pass" };
  const isMember = /党员/.test(String(candidate.politics ?? ""));
  const isLeague = /团员/.test(String(candidate.politics ?? ""));
  if (/党员/.test(t)) return { status: isMember ? "pass" : "fail" };
  if (/团员/.test(t)) {
    if (isMember) return { status: "pass", note: "中共党员报要求共青团员的职位是通行做法，以招录机关答复为准" };
    return { status: isLeague ? "pass" : "fail" };
  }
  if (/群众/.test(t)) return { status: "pass" };
  return { status: "verify", note: `政治面貌要求「${requireText}」，请对照自己的身份并咨询招录机关` };
}

/** 基层工作经历年限要求（返回要求的年数）。 */
export function requiredBaseYears(requireText) {
  const t = norm(requireText);
  if (!t || /不限|无限制|无$/.test(t)) return 0;
  const m = /(\d+)\s*年/.exec(String(requireText));
  if (m) return Number(m[1]);
  if (/两年|二年/.test(t)) return 2;
  if (/三年/.test(t)) return 3;
  if (/一年/.test(t)) return 1;
  return 0;
}

// ---------- 红线体检（不依赖职位表） ----------

const RED_LINES = [
  ["刑事处罚", "因犯罪受过刑事处罚的人员不得报考（公告：报考条件后禁止性条款；公务员法第二十六条）"],
  ["开除党籍", "被开除中国共产党党籍的人员不得报考（公告；公务员法第二十六条）"],
  ["开除公职", "被开除公职的人员不得报考（公告；公务员法第二十六条）"],
  ["失信联合惩戒", "被依法列为失信联合惩戒对象的人员不得报考（公告；公务员法第二十六条）"],
  ["舞弊", "在各级公务员招考中被认定有舞弊等严重违反录用纪律行为的人员不得报考（公告）"],
  ["辞退未满5年", "公务员和参照公务员法管理的机关（单位）工作人员被辞退未满5年的不得报考（公告）"],
];

export function checkRedLines(profile) {
  const disqualified = Array.isArray(profile.disqualified) ? profile.disqualified : [];
  const hits = [];
  for (const [key, text] of RED_LINES) if (disqualified.includes(key)) hits.push({ key, text });
  if (/在职|公务员$/.test(norm(profile.civilServantStatus)) && norm(profile.civilServantStatus) !== "无") hits.push({ key: "在职公务员", text: "现役军人、在读的非应届高校毕业生、在职公务员和参照公务员法管理的机关（单位）工作人员，不能报考（公告）" });
  return hits;
}

export function checkAge(profile, preset) {
  const birth = String(profile.birthDate ?? "").trim();
  if (!/^\d{4}[-./]\d{1,2}/.test(birth)) return { status: "unknown", note: "档案里没有出生年月（birthDate），没法核年龄" };
  if (preset) {
    const relaxed = profile.freshMasterDegree === true;
    const inWindow = bornBetween(birth, preset.ageFrom, preset.ageTo);
    const inRelaxed = relaxed && bornFrom(birth, preset.ageRelaxedFrom);
    if (inWindow === null) return { status: "unknown", note: "出生年月格式应是 YYYY-MM" };
    if (inWindow || inRelaxed) return { status: "pass", window: relaxed && !inWindow ? `${preset.ageRelaxedFrom} 之后（应届硕博放宽）` : `${preset.ageFrom} 至 ${preset.ageTo}`, note: relaxed && !inWindow ? "按应届硕博放宽口径；非应届硕博不适用" : "" };
    return { status: "fail", note: `2027 国考年龄窗口是 ${preset.ageFrom} 至 ${preset.ageTo}${relaxed ? "（应届硕博放宽到 " + preset.ageRelaxedFrom + " 之后）" : ""}，你的出生年月 ${birth} 在窗口外` };
  }
  // 自定义：按档案里的 ageMax / ageAnchor 算
  const ageMax = profile.ageMax;
  const anchor = profile.ageAnchor;
  if (!ageMax || !anchor) return { status: "unknown", note: "自定义考试要在档案里给 ageMax（年龄上限）和 ageAnchor（计算截止日 YYYY-MM-DD）" };
  const b = /^(\d{4})[-./](\d{1,2})/.exec(birth);
  const a = /^(\d{4})[-./](\d{1,2})/.exec(String(anchor));
  if (!b || !a) return { status: "unknown", note: "出生年月或 ageAnchor 格式不对" };
  const months = (Number(a[1]) - Number(b[1])) * 12 + Number(a[2]) - Number(b[2]);
  const age = Math.floor(months / 12);
  return age <= ageMax ? { status: "pass", age } : { status: "fail", age, note: `按 ${anchor} 算 ${age} 周岁，超过自定义上限 ${ageMax}` };
}

// ---------- 警察职位年龄 ----------

export function checkPoliceAge(profile, preset, text) {
  const t = norm(text);
  const birth = String(profile.birthDate ?? "").trim();
  if (!preset || !/警察|公安|监狱|戒毒|特警/.test(t) || !/^\d{4}[-./]\d{1,2}/.test(birth)) return [];
  const notes = [];
  const relaxed = profile.freshMasterDegree === true;
  const isSwat = /特警/.test(t);
  const isPrison = /监狱|戒毒/.test(t);
  const isForensic = /法医|狱医|心理矫正/.test(t);
  const levelHigh = /中央|省级|自治区|部级/.test(t) || /省级/.test(t);
  if (isSwat) {
    if (!bornFrom(birth, preset.police.swatFrom)) notes.push("公安特警职位要求 25 周岁以下（2000年10月以后出生），你的出生年月在范围外");
  } else if (isPrison) {
    const from = isForensic ? preset.police.prisonRelaxedFrom : preset.police.prisonFrom;
    if (!bornFrom(birth, from)) notes.push(`监狱、强制隔离戒毒所一线干警职位一般要求 30 周岁以下${isForensic ? "（狱医、心理矫正等放宽到35）" : ""}，你的出生年月不在窗口内`);
  } else if (!levelHigh) {
    const from = relaxed || isForensic ? preset.police.cityLevelRelaxedFrom : preset.police.cityLevelFrom;
    if (!bornFrom(birth, from)) notes.push("市（地）级及以下公安机关职位一般要求 30 周岁以下（应届硕博和法医放宽到35）；若该职位属省级及以上机关则放宽到38，请按职位所属层级核对");
  }
  return notes;
}

// ---------- 单个职位的完整判定 ----------

export function evaluatePosition(record, mapping, profile, preset) {
  const get = (key) => field(record, mapping, key);
  const fails = [];
  const verify = [];
  const notes = [];
  // 红线优先：在职公务员、禁报情形直接判死，其他条件不用再看
  for (const red of checkRedLines(profile)) fails.push({ rule: "红线", reason: red.text });
  const textBlob = [get("post"), get("attrs"), get("note"), get("subDept"), get("nature")].join(" ");
  const candRank = rankOf(profile);
  const edu = checkEdu(get("edu"), candRank);
  if (edu && !edu.ok) fails.push({ rule: "学历", reason: edu.note || "学历不符合要求" });
  else if (edu && edu.note) verify.push(edu.note);
  const degreeReq = norm(get("degree"));
  if (degreeReq && !/不限|无要求|无$/.test(degreeReq) && profile.hasDegree === false) fails.push({ rule: "学位", reason: "职位要求学位而档案里 hasDegree=false" });
  const major = checkMajor(get("major"), profile.majors);
  if (major.status === "fail") fails.push({ rule: "专业", reason: `职位专业要求「${get("major")}」与档案专业（${(profile.majors || []).join("、") || "未填"}）没有匹配` });
  if (major.status === "verify") verify.push(`专业要求「${get("major")}」写的是大类或没直接匹配上，请对照教育部专业目录，或直接电话问招录机关（报考指南明确支持咨询）`);
  const pol = checkPolitics(get("politics"), profile);
  if (pol.status === "fail") fails.push({ rule: "政治面貌", reason: `要求「${get("politics")}」，档案里是「${profile.politics || "未填"}」` });
  if (pol.note) notes.push(pol.note);
  const needYears = requiredBaseYears(get("baseYears"));
  const years = Number(profile.baseWorkYears) || 0;
  if (needYears > years) fails.push({ rule: "基层经历", reason: `要求基层工作经历 ${needYears} 年，档案里 ${years} 年` });
  const sp = norm(get("serviceProject")) + " " + norm(get("note"));
  const targeted = /服务基层项目|定向|大学生村官|三支一扶|西部计划|特岗教师|退役士兵/.test(sp);
  if (targeted && !(profile.serviceProjectOk || profile.veteran5y)) fails.push({ rule: "定向岗", reason: "这个职位面向服务基层项目人员（或服役5年以上高校毕业生退役士兵）定向招考，档案里两个标志都是 false" });
  const freshRequired = /应届/.test(textBlob);
  if (freshRequired && !profile.isFresh) fails.push({ rule: "应届", reason: "职位仅限应届高校毕业生，档案里 isFresh=false" });
  const noteText = get("note") + " " + get("attrs");
  if (/男性|女性|男生|女生/.test(noteText) && profile.gender) {
    if (/不限|均可/.test(noteText)) {
      // 明确写了不限性别，不处理
    } else if (/优先|为宜/.test(noteText)) {
      notes.push(`备注写着「${/男性|男生/.test(noteText) ? "男性" : "女性"}优先」，不是硬性限制，但面试和体能环节可能受影响`);
    } else {
      const wantMale = /男性|男生/.test(noteText);
      const candMale = /男/.test(String(profile.gender));
      if (wantMale !== candMale) fails.push({ rule: "性别", reason: `备注限定${wantMale ? "男性" : "女性"}` });
    }
  }
  if (/艰苦边远|边远地区/.test(textBlob) && profile.acceptRemote === false) fails.push({ rule: "地域偏好", reason: "艰苦边远地区职位，档案里 acceptRemote=false（这是你的偏好，不是硬条件，可调）" });
  if (/警察|公安|监狱|戒毒|特警/.test(textBlob) && profile.acceptPolice === false) fails.push({ rule: "岗位类型", reason: "人民警察职位（体能测评、特殊体检标准），档案里 acceptPolice=false（这是你的偏好，可调）" });
  notes.push(...checkPoliceAge(profile, preset, textBlob));
  const hidden = [];
  for (const [label, re, hint] of [
    ["法律职业资格", /法考|法律职业资格|司法考试/, "要求取得法律职业资格（录用规定：行政处罚决定审核、行政复议、行政裁决、法律顾问等职位应取得法律职业资格）"],
    ["英语等级", /四级|六级|CET/, "备注里提到英语等级要求"],
    ["驾驶证", /驾驶证|驾照/, "备注里提到驾驶证要求"],
    ["最低服务年限", /最低服务年限|服务满(\d+)年|最低(\d+)年服务/, "备注里写明最低服务年限，期满前不能交流（含遴选）、不能辞职随意离开"],
    ["出差驻外", /经常出差|驻外|夜班|野外|一线/, "备注提到出差、夜班、野外或一线工作，按报考指南可向招录机关问清工作强度"],
    ["体能测评", /体能测评|体能测试/, "职位要做体能测评，标准见《公安机关录用人民警察体能测评项目和标准》"],
    ["心理测评", /心理测评|心理测试/, "职位要做心理素质测评，结果作为择优参考（公告）"],
  ]) {
    if (re.test(textBlob)) hidden.push(`${label}：${hint}`);
  }
  const count = parseCount(get("count"));
  const applied = parseCount(get("applied"));
  const ratio = parseRatio(get("interviewRatio"));
  return {
    dept: get("dept"),
    subDept: get("subDept"),
    post: get("post"),
    code: get("code"),
    level: get("level"),
    location: get("location"),
    count,
    applied: applied || "",
    competition: applied && count ? r1(applied / count) : "",
    interviewRatio: ratio ? `${ratio}:1` : get("interviewRatio"),
    edu: get("edu"),
    major: get("major"),
    politics: get("politics"),
    baseYearsReq: get("baseYears"),
    status: fails.length ? "fail" : verify.length ? "verify" : "pass",
    fails,
    verify,
    notes,
    hidden,
  };
}

// ---------- 命令行入口 ----------

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || args.help) die(USAGE, cmd ? 0 : 1);

  if (cmd === "profile") {
    const text = JSON.stringify(PROFILE_TEMPLATE, null, 2).replace(/:\s*"示例考生"/, ': "示例考生（改掉示例值再用）"');
    if (args.out) {
      writeFileSync(resolve(String(args.out)), text + "\n");
      console.log(`已写出档案模板：${resolve(String(args.out))}`);
    } else console.log(text);
    process.exit(0);
  }

  if (!args.profile) die("缺少 --profile <profile.json>");
  const profile = readJson(String(args.profile));
  const presetKey = args.exam ? String(args.exam) : profile.exam || "guokao2027";
  const preset = presetKey === "custom" ? null : PRESETS[presetKey] || die(`没有「${presetKey}」这个预设；可用：${Object.keys(PRESETS).join("、")} 或 --exam custom`);

if (cmd === "check") {
  const red = checkRedLines(profile);
  const age = checkAge(profile, preset);
  const rows = [];
  if (red.length) for (const h of red) rows.push(["❌ 红线", h.key, h.text]);
  if (age.status === "fail") rows.push(["❌ 年龄", "年龄窗口", age.note]);
  if (age.status === "unknown") rows.push(["⚠️ 待补", "年龄", age.note]);
  if (age.status === "pass") rows.push(["✅ 年龄", age.window || "", age.note || "在年龄窗口内"]);
  if (!red.length && age.status === "pass") rows.push(["✅ 红线", "禁报情形", "档案里没有勾选任何禁报情形；回避情况需自查家庭亲属任职（公告：不得报考录用后即构成回避关系的职位，以及近亲属担任领导成员的用人单位的职位）"]);
  const label = preset ? `${preset.label}` : "自定义考试（按档案里的 ageMax/ageAnchor 核年龄）";
  console.log(`资格体检　${profile.称呼 || ""}　${label}`);
  console.log(mdTable(["结论", "项目", "依据/说明"], rows));
  console.log("提醒：资格审查贯穿录用全过程，任一环节发现不符合都可取消资格（公告）；材料不实认定报名无效（违规违纪处理办法第五条）。");
  if (args.json) console.log(JSON.stringify({ red, age, profile: { 称呼: profile.称呼 } }, null, 2));
  process.exit(0);
}

if (cmd !== "match") die(USAGE);
if (!args.positions) die("缺少 --positions <职位表文件>");
const table = readPositionTable(String(args.positions), { sheet: args.sheet });
if (!table.records.length) die("职位表里没有读到数据行（表头行都找不到或后面是空的）");
if (!Object.keys(table.mapping).length) die("职位表的表头一个都识别不了；把表头发给对话看一眼，或确认下载的是职位表而不是说明文件");

const results = table.records.map((record) => evaluatePosition(record, table.mapping, profile, preset));
const passed = results.filter((r) => r.status !== "fail");
const failed = results.filter((r) => r.status === "fail");
if (args.sort === "code") passed.sort((a, b) => String(a.code).localeCompare(String(b.code)));
else if (args.sort !== "code" && args.sort) passed.sort((a, b) => (Number(b.competition) || 0) - (Number(a.competition) || 0));
const limit = num(args.limit, "--limit", { min: 1, max: 500, fallback: 40 });
const shown = passed.slice(0, limit);

// 落选统计
const byRule = new Map();
for (const f of failed) for (const fail of f.fails) {
  if (!byRule.has(fail.rule)) byRule.set(fail.rule, { count: 0, examples: [] });
  const entry = byRule.get(fail.rule);
  entry.count += 1;
  if (entry.examples.length < 3) entry.examples.push(f.code || f.post || "（无代码）");
}

console.log(`职位表筛选　${table.source}${table.sheetName ? " · " + table.sheetName : ""}（表头在第 ${table.headerRowNo} 行）`);
console.log(`共 ${results.length} 个职位：符合 ${passed.filter((r) => r.status === "pass").length}，需核对 ${passed.filter((r) => r.status === "verify").length}，不符合 ${failed.length}`);
if (table.unmatched.length) console.log(`未识别用途的列（不影响筛选）：${table.unmatched.join("、")}`);
const missing = ["major", "edu", "count", "dept", "post"].filter((k) => !table.mapping[k]);
if (missing.length) console.log(`⚠️ 这些关键列没识别到：${missing.join("、")}——筛选会漏判，请先人工确认表头`);

console.log(mdTable(
  ["部门", "职位", "代码", "人数", "报名", "竞争比", "层级", "地点", "学历", "专业", "状态"],
  shown.map((r) => [r.dept, r.post, r.code, r.count, r.applied, r.competition, r.level, r.location, r.edu, r.major, r.status === "pass" ? "符合" : "需核对"])
));
if (passed.length > shown.length) console.log(`（只展示前 ${limit} 个，完整清单看 --xlsx / --out 输出）`);
if (byRule.size) {
  console.log("\n落选原因统计（卡得最多的一条放最上面，想扩大范围就先放宽它）：");
  console.log(mdTable(["条件", "卡掉职位数", "示例职位代码"], [...byRule.entries()].sort((a, b) => b[1].count - a[1].count).map(([rule, v]) => [rule, v.count, v.examples.join("、")])));
}
const remind = [];
remind.push("回避自查：不得报考录用后即构成回避关系的职位，也不得报考与本人有夫妻关系、直系血亲关系、三代以内旁系血亲关系以及近姻亲关系的人员担任领导成员的用人单位的职位（公告）。");
remind.push(`报名窗口：${preset ? `${preset.registerStart} 8:00 至 ${preset.registerEnd}；${preset.registerEnd} 前未通过审查可改报（不可再报原职位），${preset.registerEnd} 后未通过不能再改报；通过审查就不能再改` : "按当年公告"}`);
remind.push("资质截止：除应届毕业生的学历学位外，政治面貌、学历、学位、基层工作经历、资格证书等截止时间均为报名当月（2027 国考是 2026 年 10 月）。");
for (const h of profile.healthNotes || []) remind.push(`健康自查：${h}——对照 references/health-standards.md 的现行标准提前确认。`);
const hiddenAll = [...new Set(passed.flatMap((r) => r.hidden))];
for (const h of hiddenAll) remind.push(`备注门槛：${h}`);
console.log("\n提醒：");
for (const r of remind) console.log(`- ${r}`);

const out = {
  date: today(),
  exam: presetKey,
  source: table.source,
  sheetName: table.sheetName,
  headerRowNo: table.headerRowNo,
  unmatchedColumns: table.unmatched,
  profile: { 称呼: profile.称呼, degree: profile.degree, majors: profile.majors },
  totals: { all: results.length, pass: passed.filter((r) => r.status === "pass").length, verify: passed.filter((r) => r.status === "verify").length, fail: failed.length },
  exclusions: [...byRule.entries()].sort((a, b) => b[1].count - a[1].count).map(([rule, v]) => ({ rule, count: v.count, examples: v.examples })),
  reminders: remind,
  positions: results,
};
if (args.out) {
  console.log(`已写出：${writeJson(String(args.out), out)}`);
}
if (args.xlsx) {
  const wb = new Workbook({ title: "报考短名单", creator: "gongkao-apply-advisor" });
  const head = wb.style({ bold: true, fill: "dbeafe", border: true, wrap: true, align: "center", valign: "center" });
  const plain = wb.style({ border: true, valign: "top", wrap: true });
  const num_ = wb.style({ border: true, valign: "top", align: "center" });
  const ratio_ = wb.style({ border: true, valign: "top", align: "center", decimals: true });
  const sheet = [
    { cells: ["序号", "部门", "用人司局", "职位", "职位代码", "招考人数", "报名/过审", "竞争比", "机构层级", "工作地点", "学历", "专业", "政治面貌", "基层年限要求", "面试比例", "状态", "需核对/注意"].map((t) => ({ v: t, s: head })) },
    ...passed.map((r, i) => ({
      cells: [
        { v: i + 1, s: num_ },
        { v: r.dept, s: plain },
        { v: r.subDept, s: plain },
        { v: r.post, s: plain },
        { v: r.code, s: num_ },
        { v: r.count, s: num_ },
        { v: r.applied, s: num_ },
        { v: r.competition === "" ? "" : { v: Number(r.competition), s: ratio_ } },
        { v: r.level, s: plain },
        { v: r.location, s: plain },
        { v: r.edu, s: plain },
        { v: r.major, s: plain },
        { v: r.politics, s: plain },
        { v: r.baseYearsReq, s: plain },
        { v: r.interviewRatio, s: plain },
        { v: r.status === "pass" ? "符合" : "需核对", s: num_ },
        { v: [...r.verify, ...r.notes, ...r.hidden].join("\n"), s: plain },
      ],
    })),
  ];
  wb.addSheet("短名单", {
    cols: [6, 20, 16, 20, 12, 8, 9, 8, 12, 12, 14, 18, 10, 12, 8, 8, 40].map((width) => ({ width })),
    rows: sheet,
    freeze: { rows: 1, cols: 2 },
    landscape: true,
  });
  const statHead = wb.style({ bold: true, fill: "fee2e2", border: true, align: "center" });
  wb.addSheet("落选统计", {
    cols: [{ width: 14 }, { width: 12 }, { width: 34 }],
    rows: [
      { cells: ["条件", "卡掉职位数", "示例职位代码"].map((t) => ({ v: t, s: statHead })) },
      ...[...byRule.entries()].sort((a, b) => b[1].count - a[1].count).map(([rule, v]) => ({ cells: [rule, v.count, v.examples.join("、")] })),
    ],
  });
  const remHead = wb.style({ bold: true, fill: "fef9c3", border: true, align: "center" });
  wb.addSheet("报考提醒", {
    cols: [{ width: 100 }],
    rows: [{ cells: [{ v: "提醒", s: remHead }] }, ...remind.map((t) => ({ cells: [t] }))],
  });
  const outPath = resolve(String(args.xlsx));
  writeFileSync(outPath, wb.toBuffer());
  console.log(`已写出：${outPath}`);
}
if (!args.out && !args.xlsx) {
  // 没要文件时把短名单 JSON 打到 stdout 方便下一步比选
  console.log(JSON.stringify(out));
}
}

  if (isMain) {
    try {
      main();
    } catch (e) {
      die(e && e.message ? e.message : String(e));
    }
  }
