// 已核实的考试预设（来源与核验日期写在 references/eligibility-rules.md 与 process-timeline.md）。
// 这些数字只用于 2027 年度国考；省考、事业单位的日期与年龄口径各省不同，必须由当年公告提供，
// 用 --custom 或在档案里自行给出，不要把这里的数字用到别的考试上。

export const GUOKAO_2027 = {
  key: "guokao2027",
  label: "中央机关及其直属机构2027年度考试录用公务员",
  // 年龄窗口（公告原文：一般为 1987年10月至2008年10月期间出生；2027年应届硕博放宽到 1982年10月以后出生）
  ageFrom: "1987-10",
  ageTo: "2008-10",
  ageRelaxedFrom: "1982-10",
  // 人民警察职位的年龄口径（报考指南第 13 问）
  police: {
    provinceLevelFrom: "1987-10", // 省级及以上公安、监狱、戒毒管理机关：38 周岁以下
    cityLevelFrom: "1995-10", // 市（地）级及以下公安：30 周岁以下
    cityLevelRelaxedFrom: "1990-10", // 应届硕博和法医职位放宽到 35 周岁以下
    swatFrom: "2000-10", // 公安特警：25 周岁以下
    prisonFrom: "1995-10", // 监狱、戒毒一线干警：30 周岁以下
    prisonRelaxedFrom: "1990-10", // 狱医、心理矫正等特殊职位放宽到 35 周岁以下
  },
  // 资质条件截止时间（除 2027 届毕业生的学历学位外，均截止 2026 年 10 月）
  qualificationCutoff: "2026-10",
  graduateYearCutoff: "2027-07",
  // 时间线
  registerStart: "2026-10-15",
  registerStartClerk: "2026-10-14", // 注册认证开始
  registerAuthEnd: "2026-10-23 18:00",
  registerEnd: "2026-10-24 18:00",
  reviewEnd: "2026-10-26 18:00",
  seqNoFrom: "2026-10-28",
  confirmStart: "2026-11-01",
  confirmEnd: "2026-11-06 24:00",
  ticketStart: "2026-11-23",
  writtenSpecial: "2026-11-28", // 8个非通用语、金融监管、证监会、公安专业科目
  written: "2026-11-29",
  scoreTime: "2027-01",
  interviewBy: "2027-03-31", // 报考指南：一般在 2027 年 3 月底前
  topicSite: "http://bm.scs.gov.cn/kl2027",
};

export const PRESETS = { [GUOKAO_2027.key]: GUOKAO_2027 };

/** 生日 "YYYY-MM" 或 "YYYY-MM-DD" 是否不早于 "YYYY-MM"（含当月）。 */
export function bornFrom(birth, from) {
  const b = /^(\d{4})[-./](\d{1,2})/.exec(String(birth || "").trim());
  const f = /^(\d{4})[-./](\d{1,2})/.exec(String(from || "").trim());
  if (!b || !f) return null;
  return Number(b[1]) * 12 + Number(b[2]) >= Number(f[1]) * 12 + Number(f[2]);
}

/** 生日是否在 [from, to] 窗口内（都含当月）。 */
export function bornBetween(birth, from, to) {
  const a = bornFrom(birth, from);
  const b = bornFrom(to, birth); // birth ≤ to 等价于 to 不早于 birth
  if (a === null || b === null) return null;
  return a && b;
}
