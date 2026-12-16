// 常用量表的计分。纯函数，不联网，所以可以单独测试。命令行入口在 ../screening-score.mjs。
// 量表原文的题目、施测说明和版权说明在 references/screening-tools.md；这里的 items 是题目大意，用来列题和回顾答案。
// 每个量表的分档都带 status：verified〔核〕 编写时在原始文献里读到过；relayed〔转〕 只来自二手来源，使用前要核对。
import { TAG } from "./cli.mjs";

export const SCALES = {
  phq9: {
    name: "PHQ-9",
    full: "患者健康问卷抑郁量表",
    time: "过去两周",
    count: 9,
    max: 3,
    options: "0 完全没有　1 有几天　2 一半以上的天数　3 几乎每天",
    items: [
      "做事时提不起劲或没有兴趣",
      "感到心情低落、沮丧或绝望",
      "入睡困难、睡不安稳或睡眠过多",
      "感觉疲倦或没有活力",
      "食欲不振，或吃太多",
      "觉得自己很糟，或觉得自己很失败，或让自己、家人失望",
      "对事物专注有困难，例如看报纸或看电视时",
      "动作或说话速度缓慢到别人已经察觉；或正好相反，烦躁或坐立不安、动来动去比平时更多",
      "有不如死掉，或用某种方式伤害自己的念头",
    ],
    bands: [
      [4, "无或极轻微的抑郁症状"],
      [9, "轻度"],
      [14, "中度"],
      [19, "中重度"],
      [Infinity, "重度"],
    ],
    source: "Kroenke K, Spitzer RL, Williams JB. The PHQ-9: validity of a brief depression severity measure. J Gen Intern Med. 2001;16(9):606-13. PMID 11556941",
    status: "verified",
    fact: "全文原文：PHQ-9 scores of 5, 10, 15, and 20 represented mild, moderate, moderately severe, and severe depression. 同一篇里：PHQ-9 ≥10 分对重性抑郁的敏感度和特异度都是 88%。",
    flag: (a) =>
      a[8] > 0
        ? "第 9 题得分大于 0：过去两周里有过不如死掉或伤害自己的念头。这是整个量表里最要紧的一题，必须进一步评估自伤和自杀风险。如果此刻有明确的计划、已经准备了手段，或者觉得快控制不住了，立即拨打 120 或 110、去最近医院的急诊，并让信得过的人陪在身边；不要让本人独处。"
        : null,
    caution: "筛查分数和严重度分级都不是诊断，诊断要靠临床面谈。阴性结果不能排除抑郁障碍。",
  },
  gad7: {
    name: "GAD-7",
    full: "广泛性焦虑障碍量表",
    time: "过去两周",
    count: 7,
    max: 3,
    options: "0 完全没有　1 有几天　2 一半以上的天数　3 几乎每天",
    items: [
      "感觉紧张、焦虑或急切",
      "不能停止或控制担忧",
      "对各种各样的事情担忧过多",
      "很难放松下来",
      "由于不安而无法静坐",
      "变得容易烦恼或急躁",
      "感到似乎将有可怕的事情发生而害怕",
    ],
    bands: [
      [4, "极轻微的焦虑症状"],
      [9, "轻度"],
      [14, "中度"],
      [Infinity, "重度"],
    ],
    source: "Spitzer RL, Kroenke K, Williams JBW, Löwe B. A brief measure for assessing generalized anxiety disorder: the GAD-7. Arch Intern Med. 2006;166(10):1092-7. PMID 16717171",
    status: "relayed",
    fact: "摘要原文：最佳界值的敏感度 89%、特异度 82%（界值是 10 分）。5、10、15 的严重度分档不在摘要里，编写时没有读到原文，只来自通行的二手来源。",
    flag: () => null,
    caution: "筛查分数和严重度分级都不是诊断。GAD-7 也能反映出其他焦虑障碍和抑郁的症状，要靠面谈区分。",
  },
  isi: {
    name: "ISI",
    full: "失眠严重程度指数",
    time: "过去两周",
    count: 7,
    max: 4,
    options: "0 到 4，分数越高表示越严重（各题的选项措辞不同，按量表原文问）",
    items: [
      "入睡困难的程度",
      "睡眠维持困难的程度",
      "早醒的程度",
      "对当前睡眠模式的满意程度",
      "睡眠问题对日常功能的影响程度",
      "别人觉察到你的生活质量受睡眠问题影响的程度",
      "对当前睡眠问题的担忧或苦恼程度",
    ],
    bands: [
      [7, "无临床意义的失眠"],
      [14, "亚临床失眠"],
      [21, "中度临床失眠"],
      [Infinity, "重度临床失眠"],
    ],
    source: "Bastien CH, Vallières A, Morin CM. Validation of the Insomnia Severity Index as an outcome measure for insomnia research. Sleep Med. 2001;2(4):297-307. PMID 11438246",
    status: "relayed",
    fact: "引文已按题名核对。摘要只报告了信度和效度，没有分档；0–7、8–14、15–21、22–28 这四档只来自通行的二手来源，编写时没有读到原文。",
    flag: () => null,
    caution: "筛查分数不是诊断。失眠的诊断要结合病程、夜间症状和日间功能，并排除其他睡眠障碍。",
  },
  auditc: {
    name: "AUDIT-C",
    full: "酒精使用障碍筛查量表饮酒量三题",
    time: "过去一年",
    count: 3,
    max: 4,
    options: "各题 0 到 4 分，选项措辞按量表原文问",
    items: ["多久喝一次含酒精的饮料", "喝酒的那天，一天通常喝几个标准杯", "多久有一次一次喝 6 个标准杯或以上"],
    bands: [],
    needsSex: true,
    positive: { m: 4, f: 3 },
    source: "Bush K, Kivlahan DR, McDonell MB, Fihn SD, Bradley KA. The AUDIT alcohol consumption questions (AUDIT-C). Arch Intern Med. 1998;158(16):1789-95. PMID 9738608",
    status: "relayed",
    fact: "摘要原文确认它是 AUDIT 里关于饮酒量的三道题，在基层医疗里是实用的筛查工具。阳性界值（男 ≥4、女 ≥3）不在摘要里，编写时没有读到原文。",
    flag: () => null,
    caution: "阳性只提示危险饮酒的可能，不是酒精依赖的诊断。阴性也不能排除问题饮酒。",
  },
  stopbang: {
    name: "STOP-Bang",
    full: "阻塞性睡眠呼吸暂停筛查问卷",
    time: "平时",
    count: 8,
    max: 1,
    binary: true,
    options: "每题回答是（1 分）或否（0 分）",
    items: [
      "打鼾响亮吗（比说话声音大，隔着关着的门也能听到）",
      "白天感到疲倦、乏力或想睡吗",
      "有人观察到你在睡觉时停止呼吸吗",
      "有高血压吗",
      "体重指数大于 35 吗",
      "年龄超过 50 岁吗",
      "颈围大于 40 厘米吗",
      "是男性吗",
    ],
    bands: [
      [2, "低危"],
      [4, "中间（需要结合其他指标）"],
      [Infinity, "高危"],
    ],
    source: "Chung F, Abdullah HR, Liao P. STOP-Bang Questionnaire: A Practical Approach to Screen for Obstructive Sleep Apnea. Chest. 2016;149(3):631-8. PMID 26378880",
    status: "verified",
    fact: "摘要原文：0 to 2 为低危、5 to 8 为高危、3 或 4 分需要其他指标；≥3 分检出中重度阻塞性睡眠呼吸暂停（AHI > 15）的敏感度 93%，检出重度（AHI > 30）的敏感度 100%。各题里的 35、50 岁、40 厘米三个界值不在摘要里，编写时没有读到原文。",
    flag: (a, total) =>
      total === 3 || total === 4
        ? "3 到 4 分处在中间区：要结合其他指标再分。摘要里举的做法是，≥2 分且 BMI > 35 即按高危看。"
        : null,
    caution: "这是筛查，不是诊断。确诊要靠睡眠监测。手术前筛查阳性要告诉麻醉医生。",
  },
  frail: {
    name: "FRAIL",
    full: "衰弱量表",
    time: "平时",
    count: 5,
    max: 1,
    binary: true,
    options: "每题回答是（1 分）或否（0 分）",
    items: [
      "疲倦：过去 4 周里，感到疲倦的时间是“全部时间”或“大部分时间”吗",
      "阻力：独自、不休息、不用辅助器具上 10 级台阶有困难吗",
      "行走：独自、不用辅助器具走几百码（几百米）有困难吗",
      "疾病：在列出的 11 种疾病里，有 5 种或以上吗",
      "体重下降：过去 12 个月里体重下降了 5% 或更多吗",
    ],
    bands: [
      [0, "健壮"],
      [2, "衰弱前期"],
      [Infinity, "衰弱"],
    ],
    source: "Morley JE, Malmstrom TK, Miller DK. A simple frailty questionnaire (FRAIL) predicts outcomes in middle aged African Americans. J Nutr Health Aging. 2012;16(7):601-8. PMID 22836700",
    status: "verified",
    fact: "全文原文：5 个成分（Fatigue、Resistance、Ambulation、Illness、Loss of weight）各 1 分，0 到 5 分；3 到 5 分为衰弱，1 到 2 分为衰弱前期，0 分为健壮。各题的判定标准也读自这篇的全文。这项量表是在中年非裔美国人里做出来的。",
    flag: () => null,
    caution: "筛查分数不是诊断。衰弱要结合步速、握力、体重下降等综合评估。",
  },
};

export const ALIASES = {
  phq9: "phq9", "phq-9": "phq9", phq: "phq9", "抑郁": "phq9",
  gad7: "gad7", "gad-7": "gad7", gad: "gad7", "焦虑": "gad7",
  isi: "isi", "失眠": "isi",
  auditc: "auditc", "audit-c": "auditc", audit: "auditc", "饮酒": "auditc",
  stopbang: "stopbang", "stop-bang": "stopbang", stop: "stopbang", "睡眠呼吸暂停": "stopbang",
  frail: "frail", "衰弱": "frail",
};

const YES = new Set(["y", "yes", "是", "有", "1", "true"]);
const NO = new Set(["n", "no", "否", "无", "0", "false"]);

/** 把命令行上的答案解析成 0、1（是否题）或 0 到 max 的整数。哪一题不合法就报哪一题。 */
export function parseAnswers(scale, raw) {
  if (raw.length !== scale.count) {
    throw new RangeError(`${scale.name} 一共 ${scale.count} 题，收到 ${raw.length} 个答案`);
  }
  return raw.map((r, i) => {
    const text = String(r ?? "").trim();
    if (scale.binary) {
      const key = text.toLowerCase();
      if (YES.has(key)) return 1;
      if (NO.has(key)) return 0;
      throw new RangeError(`第 ${i + 1} 题的答案「${text}」看不懂，是否题请回答 是 或 否`);
    }
    const n = Number(text);
    if (text === "" || !Number.isInteger(n) || n < 0 || n > scale.max) {
      throw new RangeError(`第 ${i + 1} 题的答案「${text}」不合法，每题是 0 到 ${scale.max} 的整数`);
    }
    return n;
  });
}

/** 分档写成一行：“0–4 无或极轻微的抑郁症状；5–9 轻度；……”。只有一分的档不写成“0–0”。 */
export const bandText = (scale) => {
  if (!scale.bands.length) return `男 ≥${scale.positive.m} 分、女 ≥${scale.positive.f} 分为阳性`;
  return scale.bands
    .map(([max, label], i, all) => {
      const lo = i ? all[i - 1][0] + 1 : 0;
      const hi = max === Infinity ? scale.count * scale.max : max;
      return `${lo === hi ? lo : `${lo}–${hi}`} ${label}`;
    })
    .join("；");
};

/** 计分。answers 是解析后的 0、1 或 0 到 max 的整数；sex 在 AUDIT-C 这类分性别的量表里必须给。 */
const bandOf = (scale, total) => (scale.bands.find(([max]) => total <= max) || [Infinity, ""])[1];

export function score(scaleId, answers, sex = null) {
  const scale = SCALES[scaleId];
  if (!scale) throw new RangeError(`不认识的量表：${scaleId}`);
  const total = answers.reduce((a, b) => a + b, 0);
  const result = {
    scale: scale.name,
    full: scale.full,
    total,
    range: `0 到 ${scale.count * scale.max}`,
    answers,
    basis: [`${TAG[scale.status]}${scale.source}`, `${TAG[scale.status]}${scale.fact}`],
    caution: scale.caution,
  };
  if (scale.bands.length) {
    result.band = bandOf(scale, total);
  } else {
    if (!sex) throw new RangeError(`${scale.name} 的阳性界值分性别，请用 --sex m 或 --sex f 给出性别`);
    const cut = scale.positive[sex];
    result.band = total >= cut ? "阳性" : "阴性";
    result.cutoff = cut;
  }
  const flag = scale.flag(answers, total);
  if (flag) result.flag = flag;
  return result;
}
