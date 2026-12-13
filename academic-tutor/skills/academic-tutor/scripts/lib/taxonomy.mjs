// 学业辅导统一使用的几套口径：错因分类、归因依据、学科名称、学段与作息线。零依赖。
//
// 错因七类和“待定”是本插件自己的归纳口径，用来让统计、对策、报告说法一致，不是官方分类。
// 就寝时间和睡眠时长出自教育部办公厅《关于进一步加强中小学生睡眠管理工作的通知》
//（教基厅函〔2021〕11号，2021 年 3 月 30 日），2026-12-13 对过原文。
// 每天的学习时长上限、连续专注时长上限是经验值，不是官方标准。

export const ERROR_TYPES = {
  K: {
    name: "概念不清",
    meaning: "知识点本身没掌握：定义、公式、定理、字词、语法记错或者不理解",
    probe: "不看书画得出这个知识点吗？它能用在什么地方？",
    fix: "回到教材把概念重学一遍，用自己的话复述，再做几道最基础的题",
  },
  R: {
    name: "审题偏差",
    meaning: "没读准题目：漏条件、看错限定词、答非所问，或者单位没换算就开始做",
    probe: "题目的每个条件都用上了吗？问的到底是什么？",
    fix: "读题时圈出已知、所求和限定词，做完回头对照题目检查一遍",
  },
  M: {
    name: "方法缺失",
    meaning: "知识点都会，但不知道这类题从哪里下手、该选哪种方法",
    probe: "这题第一步该做什么？你是怎么想到的？",
    fix: "按题型整理“看到什么特征、用什么方法”，每种题型做一组同类型的题",
  },
  C: {
    name: "运算失误",
    meaning: "思路是对的，但计算、化简、移项、符号出了错",
    probe: "是哪一步算错的？当时是口算还是笔算？",
    fix: "草稿按行写、一步一步来；每天 10 分钟基础运算，做完代回检验",
  },
  T: {
    name: "迁移受阻",
    meaning: "原题会做，换个情境、多一步综合就不会了",
    probe: "这题和做过的哪道题像？不一样的地方在哪？",
    fix: "做变式题，每做一道就比较它和原题的相同点与不同点",
  },
  F: {
    name: "规范丢分",
    meaning: "会做，但步骤、术语、书写、答题卡填涂不规范被扣分",
    probe: "对照评分标准，分丢在哪一步？",
    fix: "对照评分标准把答案重写一遍，记住每个得分点该怎么写",
  },
  S: {
    name: "状态影响",
    meaning: "时间不够、紧张、疲劳、注意力分散导致的失误",
    probe: "做到这题时还剩多少时间？当时的状态怎样？",
    fix: "限时训练，固定做题顺序和节奏；调整作息与考前安排",
  },
  U: {
    name: "待定",
    meaning: "证据不足，暂时定不了，要等学生讲过当时的思路再归因",
    probe: "你当时是怎么想的？写到哪里卡住了？",
    fix: "先补证据：让学生讲当时的思路，或保留解题过程",
  },
};

export const TYPE_CODES = Object.keys(ERROR_TYPES);

const TYPE_ALIAS = (() => {
  const m = {};
  for (const [code, t] of Object.entries(ERROR_TYPES)) {
    m[code] = code;
    m[code.toLowerCase()] = code;
    m[t.name] = code;
  }
  return m;
})();

/** “粗心”“马虎”这类说法不是归因结论，要拆到审题、运算、规范、状态里的一类。 */
export function isCarelessLabel(s) {
  return /^(粗心|马虎|大意|不小心|不仔细|没看清)[了所的]?$/.test(String(s ?? "").trim());
}

/** 把错因写法（代码、小写代码、中文名称）规范成代码；认不出返回 null。 */
export function typeCode(s) {
  const t = String(s ?? "").trim();
  if (isCarelessLabel(t)) return null;
  return TYPE_ALIAS[t] || null;
}

/** 归因依据：这条错因是怎么得出来的。 */
export const EVIDENCE = {
  self: "学生讲过当时的思路",
  draft: "有解题过程或草稿",
  compare: "只有答案，对照正确答案推断",
  unknown: "依据不明",
};

const EVIDENCE_ALIAS = (() => {
  const m = {};
  for (const [code, label] of Object.entries(EVIDENCE)) {
    m[code] = code;
    m[label] = code;
  }
  return m;
})();

/** 归因依据的写法（代码或说明文字）规范成代码；不给或认不出返回 unknown。 */
export function evidenceCode(s) {
  const t = String(s ?? "").trim();
  return EVIDENCE_ALIAS[t] || EVIDENCE_ALIAS[t.toLowerCase()] || "unknown";
}

export const SUBJECTS = ["语文", "数学", "英语", "物理", "化学", "生物", "历史", "地理", "政治", "科学", "信息科技"];

const SUBJECT_ALIAS = (() => {
  const m = {};
  const put = (canonical, aliases) => {
    for (const a of aliases) m[a.toLowerCase()] = canonical;
  };
  put("语文", ["语文", "chinese", "yw"]);
  put("数学", ["数学", "math", "maths", "sx"]);
  put("英语", ["英语", "english", "en", "yy"]);
  put("物理", ["物理", "physics", "wl"]);
  put("化学", ["化学", "chemistry", "hx"]);
  put("生物", ["生物", "生物学", "biology", "sw"]);
  put("历史", ["历史", "history", "ls"]);
  put("地理", ["地理", "geography", "dl"]);
  put("政治", ["政治", "思想政治", "道德与法治", "道法", "politics", "zz"]);
  put("科学", ["科学", "science"]);
  put("信息科技", ["信息科技", "信息技术", "it"]);
  return m;
})();

/** 把学科名规范成统一叫法（例如“道德与法治”“思想政治”都记作“政治”）；不认识的学科原样保留。 */
export function normalizeSubject(s) {
  const t = String(s ?? "").trim();
  return SUBJECT_ALIAS[t.toLowerCase()] || t;
}

/**
 * 学段作息线。
 * bedtime 就寝时间（通知第五条：“一般不晚于”）、sleepHours 每天睡眠时长（通知第二条：“应达到”）
 * 来自上面的通知；weekdayCap、weekendCap（每天学习上限）、maxFocus（连续专注上限，分钟）是经验值。
 */
export const STAGES = {
  primary: { name: "小学", bedtime: "21:20", sleepHours: 10, weekdayCap: 90, weekendCap: 180, maxFocus: 40 },
  junior: { name: "初中", bedtime: "22:00", sleepHours: 9, weekdayCap: 150, weekendCap: 300, maxFocus: 60 },
  senior: { name: "高中", bedtime: "23:00", sleepHours: 8, weekdayCap: 210, weekendCap: 360, maxFocus: 90 },
};

const STAGE_ALIAS = { primary: "primary", 小学: "primary", junior: "junior", 初中: "junior", senior: "senior", 高中: "senior" };

/** 学段写法规范成 primary、junior、senior；认不出返回 null。 */
export function stageCode(s) {
  const t = String(s ?? "").trim();
  return STAGE_ALIAS[t] || STAGE_ALIAS[t.toLowerCase()] || null;
}

/** 从年级写法推断学段（如“五年级”“初二”“八年级”“高一”）；认不出返回 null。 */
export function stageFromGrade(g) {
  const t = String(g ?? "").trim();
  if (/小学|[一二三四五六]年级|一上|一下|二上|二下|三上|三下|四上|四下|五上|五下|六上|六下/.test(t)) return "primary";
  if (/初[一二三123]|[七八九]年级|中考/.test(t)) return "junior";
  if (/高[一二三123]|高考/.test(t)) return "senior";
  return null;
}
