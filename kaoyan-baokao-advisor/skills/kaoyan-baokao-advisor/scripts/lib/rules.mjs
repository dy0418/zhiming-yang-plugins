// 规则查询：学科目录、国家线、调剂资格预检。
// 只内置核对过的官方数据（见 data/ 下的 source 字段）；内置表覆盖不到的，明确说“需联网核对”，不外推。
import { loadData } from "./cli.mjs";

// 《2027年全国硕士研究生招生工作管理规定》第三十三条、第五十四条、第六十条提到的 7 个专业学位，代码取自学科目录
export const MGMT7 = ["1251", "1252", "1253", "1254", "1255", "1256", "1257"];
export const MGMT7_NAMES = ["工商管理", "公共管理", "会计", "旅游管理", "图书情报", "工程管理", "审计"];
// 2024 至 2026 三年的国家线表都把这两个代码单列一行；它们是否就是规定所说的“教育学照顾专业”，以当年文件为准
export const EDUCATION_SINGLE = ["0403", "0452"];

export const RULE_SOURCE = {
  title: "2027年全国硕士研究生招生工作管理规定",
  document: "教学〔2026〕2号",
  issuer: "教育部",
  dated: "2026-09-21",
  url: "http://www.moe.gov.cn/srcsite/A15/moe_778/s3261/202609/t20260923_1451734.html",
  verifiedOn: "2026-12-13",
};

// 研招网的报名公告：唯一志愿、报名信息的修改规则出自这里
export const NOTICE_SOURCE = {
  title: "2027年全国硕士研究生招生考试公告",
  issuer: "中国研究生招生信息网",
  published: "2026-09-27",
  url: "https://yz.chsi.com.cn/kyzx/other/202609/20260927/2293973606.html",
  verifiedOn: "2026-12-13",
};

// 用到的条文原文（逐字摘自上述文件），adjusted 预检的每条结论都引用其中一句
export const QUOTES = {
  adjustChannel: "招生单位接受所有考生（含报考“退役大学生士兵计划”与普通计划之间调剂的考生等）调剂申请均须通过教育部“全国硕士生招生复试调剂服务系统”（网址：https://yz.chsi.com.cn/yztj）进行，严禁通过其他渠道接受考生调剂申请。",
  adjustScope: "调剂考生初试成绩须符合第一志愿报考专业在调入地区的国家分数线，并符合调入专业的报考条件。原则上，调剂考生第一志愿专业与调入专业相同相近，或初试科目与调入专业初试科目相同相近。",
  adjustNoBias: "招生单位要规范制订调剂考生进入复试的遴选规则，不得将考生第一志愿报考单位、毕业院校、提交调剂志愿的时间先后顺序等非学术标准作为遴选依据。",
  adjustCare: "考生在照顾专业与非照顾专业之间调剂，其初试成绩均须符合调入地区第一志愿报考专业所在学科门类的非照顾专业国家分数线。",
  adjustCareSame: "考生在工学照顾专业之间，教育学照顾专业之间调剂，按本类照顾专业国家分数线执行。",
  adjustMgmt: "报考工商管理、公共管理、会计、旅游管理、图书情报、工程管理、审计等7个专业学位的考生，在满足调入专业报考条件、且初试成绩同时符合调出专业和调入专业在调入地区的国家分数线的基础上，可申请相互调剂，但不得调入其他专业；报考其他专业的考生不得调入该7个专业学位。",
  adjustSoldierOut: "报考“退役大学生士兵计划”的考生，申请调剂到普通计划，其初试成绩须达到调入地区相关专业所在学科门类的国家分数线。符合条件的，可按规定享受退役大学生士兵初试加分政策。",
  adjustSoldierIn: "报考普通计划的考生，若符合“退役大学生士兵计划”报考条件，可申请调剂到该专项计划，其初试成绩须符合相关招生单位确定的接受“退役大学生士兵计划”考生调剂的初试成绩要求。",
  adjustSoldierApply: "报考普通计划的考生，若报名时申请享受退役大学生士兵初试加分并审核通过，调剂阶段可按规定申请调剂“退役大学生士兵计划”；若报名时未申请退役大学生士兵初试加分的，不可参加“退役大学生士兵计划”调剂。",
  adjustClinicalOut: "报考临床医学类专业学位的考生可按相关政策调剂到其他学科专业",
  adjustClinicalIn: "报考其他学科专业（含医学学术学位）的考生不可调剂到临床医学类专业学位。",
  adjustMinority: "报考“少数民族高层次骨干人才计划”的考生不得调剂到该专项计划以外；未报考“少数民族高层次骨干人才计划”的考生不得调剂到该专项计划（南疆高校教师项目除外）。",
  adjustSolo: "参加单独考试（含强军计划、援藏计划）的考生不得调剂。",
  retestWeight: "考试综合成绩由初试成绩和复试成绩按权重相加，初试成绩占综合成绩的权重一般不低于50%，具体由招生单位自定",
  retestRatio: "复试采取差额形式，差额比例由招生单位自主确定并提前公布，进入复试的考生人数不少于各学科专业已公布招生计划的120%。",
  oneChoice: "每名考生只能填报一个招生单位的一个专业志愿。",
};

const PLANS = ["普通", "退役大学生士兵计划", "少数民族高层次骨干人才计划", "单独考试"];
const PLAN_ALIASES = {
  "": "普通",
  普通: "普通",
  普通计划: "普通",
  统考: "普通",
  退役: "退役大学生士兵计划",
  退役大学生士兵计划: "退役大学生士兵计划",
  退役大学生士兵: "退役大学生士兵计划",
  士兵计划: "退役大学生士兵计划",
  骨干: "少数民族高层次骨干人才计划",
  骨干计划: "少数民族高层次骨干人才计划",
  少数民族骨干: "少数民族高层次骨干人才计划",
  少数民族高层次骨干人才计划: "少数民族高层次骨干人才计划",
  单独考试: "单独考试",
  强军计划: "单独考试",
  援藏计划: "单独考试",
};

/** 把各种写法归一成四类报考计划；认不出的原样返回并标记。 */
export function normalizePlan(value) {
  const key = String(value ?? "").trim();
  if (PLAN_ALIASES[key]) return { plan: PLAN_ALIASES[key], known: true };
  if (PLANS.includes(key)) return { plan: key, known: true };
  return { plan: key || "普通", known: false };
}

/** 专业代码：接受 4 位（一级学科或专业学位类别）或 6 位（含招生单位设置的二级学科或领域代码）。 */
export function parseCode(input) {
  const c = String(input ?? "").trim();
  if (/^\d{6}$/.test(c)) return { ok: true, code: c, disc: c.slice(0, 2), field: c.slice(0, 4), tail: c.slice(4) };
  if (/^\d{4}$/.test(c)) return { ok: true, code: c, disc: c.slice(0, 2), field: c, tail: "" };
  return { ok: false, message: `专业代码应是 4 位或 6 位数字，收到的是：${input}` };
}

export const disciplines = () => loadData("disciplines.json").disciplines;
export const disciplineOf = (code) => disciplines().find((d) => d.code === code) || null;
export const fieldOf = (code4) => {
  for (const d of disciplines()) {
    const f = d.fields.find((x) => x.code === code4);
    if (f) return { ...f, discipline: { code: d.code, name: d.name } };
  }
  return null;
};

/** 内置国家线覆盖的年度，从旧到新。 */
export const lineYears = () => Object.keys(loadData("national-lines.json").years).sort();
/** 某年度被注释为“临床医学类专业学位”的专业学位类别代码。 */
export const clinicalCodes = (year) => {
  const data = loadData("national-lines.json");
  if (data.clinicalByYear[year]) return data.clinicalByYear[year];
  const latest = lineYears()[lineYears().length - 1];
  return data.clinicalByYear[latest];
};
export const workCareCodes = () => loadData("national-lines.json").workCare;
const isCare = (parsed) =>
  (parsed.disc === "08" && workCareCodes().includes(parsed.field)) || (parsed.disc === "04" && EDUCATION_SINGLE.includes(parsed.field));
const isMgmt = (parsed) => MGMT7.includes(parsed.field);

/** 解释一个专业代码：属于哪个门类、哪个一级学科或专业学位类别，以及它命中的特别规定。 */
export function explainCode(input) {
  const p = parseCode(input);
  if (!p.ok) return { ok: false, message: p.message };
  const d = disciplineOf(p.disc);
  if (!d) return { ok: false, message: `门类代码 ${p.disc} 不在 01 到 14 之间（按《研究生教育学科专业目录（2022年）》）` };
  const f = fieldOf(p.field);
  const out = {
    ok: true,
    code: p.code,
    discipline: { code: d.code, name: d.name },
    field: f ? { code: f.code, name: f.name, professional: f.professional, masterOnly: f.masterOnly, also: f.also, pairedProfessional: f.pairedProfessional } : null,
    type: f ? (f.professional ? "专业学位" : "学术学位") : "未知",
    flags: [],
    notes: [],
  };
  if (!f) out.notes.push(`四位代码 ${p.field} 不在 2022 年版目录的${d.name}门类下：可能是目录增补或招生单位自设，名称以当年招生章程为准`);
  if (isMgmt(p)) out.flags.push(`管理类 7 个专业学位之一（初试两门，复试考思想政治理论，调剂只能在 7 个类别之间进行）`);
  if (clinicalCodes(lineYears()[lineYears().length - 1]).includes(p.field)) out.flags.push("临床医学类专业学位（国家线仅供参考，分数线由招生单位自主确定）");
  if (p.disc === "08" && workCareCodes().includes(p.field)) out.flags.push("工学照顾专业（国家线单独划线）");
  if (p.disc === "04" && EDUCATION_SINGLE.includes(p.field)) out.flags.push("国家线表里单列一行（是否属于教育学照顾专业以当年文件为准）");
  if (f && f.masterOnly) out.notes.push("名称后带 * 的类别仅可授硕士专业学位");
  if (f && f.also.length) out.notes.push(`可授${f.also.join("、")}学位，可分属不同学科门类，由学位授予单位学位评定委员会决定`);
  if (f && f.pairedProfessional) out.notes.push(`同时设专业学位类别，代码 ${f.pairedProfessional}`);
  if (p.tail) out.notes.push(`末两位 ${p.tail} 是招生单位设置的二级学科或专业领域代码（通行做法），名称以当年招生章程为准`);
  return out;
}

function rowFor(block, parsed, data) {
  const rows = block.rows.filter((r) => r.disc === parsed.disc);
  if (!rows.length) return { row: null, how: "" };
  let row = rows.find((r) => r.group === "codes" && r.codes.includes(parsed.field));
  let how = "按学科专业代码单列的一行";
  if (!row && parsed.disc === "08" && data.workCare.includes(parsed.field)) {
    row = rows.find((r) => r.group === "care");
    how = "工学照顾专业";
  }
  if (!row && rows.some((r) => r.group === "other")) {
    row = rows.find((r) => r.group === "other");
    how = "该门类下的其他学科专业";
  }
  if (!row) {
    row = rows.find((r) => r.group === "all");
    how = "该门类各学科专业统一划线";
  }
  return { row: row || null, how };
}

/**
 * 查国家线。zone 取 A（一区）或 B（二区）。内置表没有的年度返回 ok:false，并提示联网核对。
 * “非照顾专业”那一行（need:"nonCare"）用于照顾专业与非照顾专业之间调剂的判定。
 */
export function nationalLine(codeInput, year, zone = "A", { need = "" } = {}) {
  const data = loadData("national-lines.json");
  const p = parseCode(codeInput);
  if (!p.ok) return { ok: false, message: p.message };
  const y = String(year ?? "").trim();
  const block = data.years[y];
  if (!block) return { ok: false, message: `内置表只有 ${lineYears().join("、")} 三个年度的国家线，没有 ${y || "（空）"} 年。请联网查教育部或研招网当年公布的《考生进入复试的初试成绩基本要求》。`, years: lineYears() };
  const z = String(zone ?? "A").trim().toUpperCase();
  if (z !== "A" && z !== "B") return { ok: false, message: "地区只能是 A（一区）或 B（二区）" };
  const d = disciplineOf(p.disc);
  if (!d) return { ok: false, message: `门类代码 ${p.disc} 不在 01 到 14 之间` };
  let { row, how } = rowFor(block, p, data);
  if (need === "nonCare" && row && (row.group === "care" || (p.disc === "04" && row.group === "codes"))) {
    const plain = block.rows.find((r) => r.disc === p.disc && r.group === "other") || block.rows.find((r) => r.disc === p.disc && r.group === "all");
    if (plain) {
      row = plain;
      how = "该门类非照顾专业";
    }
  }
  if (!row) return { ok: false, message: `${y} 年的表里没有 ${d.name}[${p.disc}] 门类的国家线行` };
  const f = fieldOf(p.field);
  const v = z === "A" ? row.a : row.b;
  const clinical = (data.clinicalByYear[y] || []).includes(p.field);
  const out = {
    ok: true,
    year: y,
    zone: z,
    zoneName: z === "A" ? "一区" : "二区",
    published: block.published,
    url: block.url,
    discipline: { code: d.code, name: d.name },
    field: f ? { code: f.code, name: f.name, professional: f.professional } : { code: p.field, name: "", professional: null },
    group: how,
    label: row.group === "all" ? "各学科专业" : row.group === "care" ? "工学照顾专业" : row.group === "other" ? "其他学科专业" : (row.codes || []).join("、"),
    total: v[0],
    sub100: v[1],
    subOver100: v[2],
    minority: row.minority ?? null,
    clinical,
    note: row.note || "",
  };
  if (clinical) out.clinicalNote = data.clinicalNote;
  return out;
}

/** 某门学科该看哪条单科线：满分 100 分及以下的看 sub100，满分超过 100 分的看 subOver100。 */
export const subjectLine = (line, full) => (Number(full) > 100 ? line.subOver100 : line.sub100);

/** 国家线表里的一行写成一句话。 */
export function lineText(line) {
  if (!line.ok) return line.message;
  return `${line.year} 年${line.zoneName}（${line.zone}类）${line.discipline.name}[${line.discipline.code}]${line.label}：总分 ${line.total}，单科（满分=100 分）${line.sub100}，单科（满分>100 分）${line.subOver100}`;
}

function checkScores(subjects, line, label) {
  // 返回 { ok, items: [] }；没有成绩时 ok 为 null
  if (!subjects || !subjects.length) return { ok: null, items: [] };
  const items = [];
  let ok = true;
  for (const s of subjects) {
    if (s.score == null || s.full == null) continue;
    const need = subjectLine(line, s.full);
    const pass = Number(s.score) >= need;
    if (!pass) ok = false;
    items.push({ name: s.name || s.full + "分科目", score: Number(s.score), need, pass });
  }
  return { ok, items, label };
}

/**
 * 调剂资格预检：按《2027 年全国硕士研究生招生工作管理规定》第五十九、六十、二十六条逐条比对。
 * 结论分三档：不符合（命中禁止性条款）、需核对（要查成绩或招生单位调剂办法）、初步符合。
 * 这是预检，不是结论：招生单位的调剂办法还会规定第一志愿专业范围、初试科目和成绩要求。
 */
export function adjustCheck(input) {
  const data = loadData("national-lines.json");
  const year = String(input.year ?? "").trim();
  const first = input.first || {};
  const fp = parseCode(first.code);
  if (!fp.ok) return { ok: false, message: "第一志愿专业代码：" + fp.message };
  if (!data.years[year]) return { ok: false, message: `内置表没有 ${year || "（空）"} 年的国家线，无法做分数比对。请把 year 设为 ${lineYears().join("、")} 之一，或联网核对当年规定与国家线。`, years: lineYears() };
  const clinical = new Set(clinicalCodes(year));
  const firstPlan = normalizePlan(first.plan);
  const firstSubjects = Array.isArray(first.subjects) ? first.subjects : [];
  const firstTotal = first.total == null ? null : Number(first.total);
  const options = Array.isArray(input.options) ? input.options : [];
  const results = options.map((option, index) => {
    const op = parseCode(option.code);
    const items = [];
    let verdict = "初步符合";
    const say = (level, text) => {
      items.push({ level, text });
      if (level === "不符合") verdict = "不符合";
      else if (level === "需核对" && verdict !== "不符合") verdict = "需核对";
    };
    if (!op.ok) {
      say("需核对", `调入专业代码有误（${op.message}），无法比对`);
      return { index, school: option.school || "", name: option.name || "", code: option.code || "", verdict, items };
    }
    const opPlan = normalizePlan(option.plan);
    if (!firstPlan.known) say("需核对", `第一志愿的报考计划写法认不出（${firstPlan.plan}），按“普通”处理，请核对`);
    if (!opPlan.known) say("需核对", `调入专业的计划类型写法认不出（${opPlan.plan}），按“普通”处理，请核对`);
    const zone = String(option.zone || "A").trim().toUpperCase();

    // 一、单独考试不得调剂
    if (firstPlan.plan === "单独考试") say("不符合", `参加单独考试（含强军计划、援藏计划）的考生不得调剂（第六十条第六项）`);
    if (opPlan.plan === "单独考试") say("需核对", `调入专业按“单独考试”填报；单独考试的招生办法由招生单位另行制定，请向招生单位确认`);

    // 二、管理类 7 个专业学位只能内部调剂
    if (isMgmt(fp) && !isMgmt(op)) say("不符合", `第一志愿是管理类 7 个专业学位之一，不得调入其他专业（第六十条第二项）`);
    if (!isMgmt(fp) && isMgmt(op)) say("不符合", `调入专业是管理类 7 个专业学位之一，报考其他专业的考生不得调入（第六十条第二项）`);

    // 三、临床医学类专业学位只出不进
    if (!clinical.has(fp.field) && clinical.has(op.field)) say("不符合", `调入专业是临床医学类专业学位，报考其他学科专业（含医学学术学位）的考生不可调剂到临床医学类专业学位（第六十条第四项）`);
    if (clinical.has(fp.field) && !clinical.has(op.field)) say("需核对", `第一志愿是临床医学类专业学位，可按相关政策调剂到其他学科专业（第六十条第四项）；招生单位自定接受条件，请查其调剂办法`);

    // 四、少数民族高层次骨干人才计划不得进出
    if (firstPlan.plan === "少数民族高层次骨干人才计划" && opPlan.plan !== "少数民族高层次骨干人才计划") say("不符合", `第一志愿是“少数民族高层次骨干人才计划”，不得调剂到该专项计划以外（南疆高校教师项目除外）（第六十条第五项）`);
    if (firstPlan.plan !== "少数民族高层次骨干人才计划" && opPlan.plan === "少数民族高层次骨干人才计划") say("不符合", `未报考“少数民族高层次骨干人才计划”的考生不得调剂到该专项计划（南疆高校教师项目除外）（第六十条第五项）`);

    // 五、退役大学生士兵计划与普通计划之间
    if (firstPlan.plan === "退役大学生士兵计划" && opPlan.plan === "普通") say("需核对", `从“退役大学生士兵计划”调剂到普通计划：初试成绩须达到调入地区相关专业所在学科门类的国家分数线；符合条件的可按规定享受退役大学生士兵初试加分政策（第六十条第三项）。加分须在报名时申请并通过审核（第二十六条）`);
    if (firstPlan.plan === "普通" && opPlan.plan === "退役大学生士兵计划") say("需核对", `从普通计划调剂到“退役大学生士兵计划”：须符合该计划报考条件，初试成绩须符合招生单位确定的接受线（第六十条第三项）；报名时未申请退役大学生士兵初试加分的不可参加（第二十六条）`);

    // 六、国家线比对（第五十九条）：看第一志愿报考专业在调入地区的国家线
    const lineFirst = nationalLine(first.code, year, zone);
    const needScores = [];
    if (!lineFirst.ok) say("需核对", `查不到第一志愿专业的国家线：${lineFirst.message}`);
    else {
      if (isCare(fp) !== isCare(op)) {
        const plain = nationalLine(first.code, year, zone, { need: "nonCare" });
        needScores.push({ line: plain.ok ? plain : lineFirst, why: "照顾专业与非照顾专业之间调剂，按第一志愿报考专业所在学科门类的非照顾专业国家分数线执行（第六十条第一项）" });
        if (!plain.ok) say("需核对", `照顾专业跨界调剂需要非照顾专业的国家线，但没有查到：${plain.message}`);
      } else if (isCare(fp) && isCare(op)) {
        needScores.push({ line: lineFirst, why: "照顾专业之间调剂，按本类照顾专业国家分数线执行（第六十条第一项）" });
      } else {
        needScores.push({ line: lineFirst, why: "调剂考生初试成绩须符合第一志愿报考专业在调入地区的国家分数线（第五十九条）" });
      }
      if (isMgmt(fp) && isMgmt(op)) {
        const lineTo = nationalLine(option.code, year, zone);
        if (lineTo.ok) needScores.push({ line: lineTo, why: "管理类 7 个专业学位之间调剂，初试成绩还要符合调入专业在调入地区的国家分数线（第六十条第二项）" });
        else say("需核对", `查不到调入专业的国家线：${lineTo.message}`);
      }
      if (clinical.has(fp.field)) say("需核对", `第一志愿是临床医学类专业学位：其国家分数线仅供参考，调剂到其他专业的基本成绩要求以教育部当年文件为准`);
      for (const { line, why } of needScores) {
        const check = checkScores(firstSubjects, line, why);
        const detail = `${why}：${lineText(line)}`;
        if (firstTotal == null && check.ok == null) say("需核对", `${detail}。没有提供初试成绩，请自行比对`);
        else {
          const totalOk = firstTotal == null || firstTotal >= line.total;
          const subjectOk = check.ok !== false;
          const parts = [];
          if (firstTotal != null) parts.push(`总分 ${firstTotal} ${totalOk ? "不低于" : "低于"} ${line.total}`);
          for (const it of check.items) parts.push(`${it.name} ${it.score} ${it.pass ? "不低于" : "低于"}单科线 ${it.need}`);
          say(totalOk && subjectOk ? "初步符合" : "不符合", `${detail}；${parts.join("，")}`);
        }
      }
    }

    // 七、招生单位调剂办法里的第一志愿专业范围
    if (Array.isArray(option.acceptsFirst) && option.acceptsFirst.length) {
      const allowed = option.acceptsFirst.map((c) => String(c).trim());
      const hit = allowed.includes(fp.field) || allowed.includes(fp.code);
      say(hit ? "初步符合" : "不符合", `招生单位调剂办法接收的第一志愿专业范围为 ${allowed.join("、")}，第一志愿 ${fp.field} ${hit ? "在其中" : "不在其中"}（第五十九条）`);
    } else {
      say("需核对", `查招生单位 ${year} 年调剂办法：第一志愿专业范围、初试科目、初试成绩要求（含加分）、进入复试的遴选规则（第五十九条）`);
    }
    return { index, school: option.school || "", name: option.name || "", code: op.code, field: fieldOf(op.field) ? fieldOf(op.field).name : "", zone, plan: opPlan.plan, verdict, items };
  });

  return {
    ok: true,
    year,
    rule: RULE_SOURCE,
    first: { code: fp.code, field: fieldOf(fp.field) ? fieldOf(fp.field).name : "", discipline: disciplineOf(fp.disc) ? disciplineOf(fp.disc).name : "", plan: firstPlan.plan, total: firstTotal, clinical: clinical.has(fp.field), care: isCare(fp), mgmt: isMgmt(fp) },
    results,
    reminders: [
      `所有调剂申请都必须通过教育部“全国硕士生招生复试调剂服务系统”（https://yz.chsi.com.cn/yztj）进行（第五十八条）`,
      `招生单位不得把第一志愿报考单位、毕业院校、提交志愿的先后作为遴选依据（第五十九条）`,
      `“原则上，调剂考生第一志愿专业与调入专业相同相近，或初试科目与调入专业初试科目相同相近”（第五十九条）；具体范围由各招生单位调剂办法规定`,
      `规定每年重新印发，国家线每年重新划定；本预检依据的是 ${RULE_SOURCE.document} 与 ${lineYears().join("、")} 年国家线，其他年度请先联网核对`,
    ],
  };
}
