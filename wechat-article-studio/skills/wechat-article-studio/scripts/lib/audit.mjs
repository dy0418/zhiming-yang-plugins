// 稿件机审：基础指标对照、词表命中、标题检查、需核实出处的事实性断言、结构信号、与原稿的重合度。
// 机审只查确定性的问题；事实、逻辑、人味和合规边界由编辑审负责，见 references/05-audit.md。
import { detectRisks, lengthBand } from "./features.mjs";
import { parseMarkdown, walkBlocks } from "./markdown.mjs";
import { cleanTitle, clamp, contextAround, displayLength, percent, round, splitSentences, stripMarkup } from "./text.mjs";

const LEVEL_WEIGHT = { block: 25, high: 12, medium: 5, low: 2 };
const LEVEL_ORDER = { block: 0, high: 1, medium: 2, low: 3, info: 4 };
export const LEVEL_LABEL = { block: "必须删改", high: "必须处理", medium: "建议修改", low: "酌情处理", info: "提示" };
/** 同一类问题最多按三处计分，免得一个高频词把分数扣光。 */
const CAP_PER_KIND = 3;
const OPENING_CHARS = 150;
const ENDING_CHARS = 120;
const CLAIM =
  /调查(?:显示|发现|表明)|数据(?:显示|表明)|统计(?:显示|数据)|研究表明|研究显示|研究发现|研究证实|据[^，。]{0,8}报道|报道称|专家|教授|学者|\d+(?:\.\d+)?\s*[%％]|[一二三四五六七八九十]成(?![为立型分结])|翻了[一两二三四五六七八九十\d]+|同比|环比|\d+(?:\.\d+)?\s*(?:亿元|万亿|万人|万名|亿人|万套|万辆|万家)|哈佛|斯坦福|耶鲁|剑桥|牛津/u;
const GRAM = 8;
const RUN_MIN = 10;
export const OVERLAP_NOTE = "重合度按 8 字片段计算，阈值是经验值：低于 5% 正常，5%—15% 需要人工判断，15% 以上洗稿风险高。";

const compiled = new WeakMap();

function compiledLists(lexicon) {
  if (!compiled.has(lexicon)) {
    compiled.set(
      lexicon,
      lexicon.lists.map((list) => ({
        ...list,
        regexes: list.patterns.map((pattern) => new RegExp(pattern, "gu")),
      })),
    );
  }
  return compiled.get(lexicon);
}

/** 把文章拍平成文字单元：段落（含列表项）编号，标题不编号。 */
export function collectUnits(doc) {
  const units = [];
  let paraNo = 0;
  walkBlocks(doc.blocks, (block, ctx) => {
    if (block.type === "para") {
      paraNo += 1;
      units.push({ kind: ctx.listDepth ? "item" : "para", no: paraNo, text: stripMarkup(block.text) });
    } else if (block.type === "heading") {
      units.push({ kind: "heading", no: 0, level: block.level, text: stripMarkup(block.text) });
    }
  });
  return units;
}

/** 与原稿的重合度：8 字片段的重合比例，以及连续 10 字以上相同的片段。 */
export function overlapAnalysis(rewrite, source) {
  const normalize = (text) => String(text ?? "").replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
  const a = normalize(rewrite);
  const b = normalize(source);
  if (a.length < GRAM || b.length < GRAM) return { ratio: 0, percent: 0, level: null, runs: [], note: "原稿或改写稿太短，无法比较。" };
  const index = new Map();
  for (let i = 0; i + GRAM <= b.length; i += 1) {
    const gram = b.slice(i, i + GRAM);
    const positions = index.get(gram);
    if (positions) positions.push(i);
    else index.set(gram, [i]);
  }
  const runs = [];
  let shared = 0;
  for (let i = 0; i + GRAM <= a.length; i += 1) {
    const positions = index.get(a.slice(i, i + GRAM));
    if (!positions) continue;
    shared += 1;
    // 在所有出现位置里，找能向右延伸得最远的那个。
    let best = { pos: positions[0], before: 0, after: 0 };
    for (const pos of positions) {
      let after = 0;
      while (i + GRAM + after < a.length && pos + GRAM + after < b.length && a[i + GRAM + after] === b[pos + GRAM + after]) after += 1;
      if (after < best.after) continue;
      let before = 0;
      while (i - before - 1 >= 0 && pos - before - 1 >= 0 && a[i - before - 1] === b[pos - before - 1]) before += 1;
      best = { pos, before, after };
    }
    const length = GRAM + best.before + best.after;
    if (length < RUN_MIN) continue;
    runs.push({ length, text: a.slice(i - best.before, i + GRAM + best.after) });
    // 片段内从 i+1 起的 after 个起始位置也都命中（i 自己在前面已经计过）
    shared += best.after;
    i += GRAM + best.after - 1;
  }
  const ratio = round(shared / (a.length - GRAM + 1), 3);
  const percentValue = Math.round(ratio * 100);
  return {
    ratio,
    percent: percentValue,
    level: percentValue >= 15 ? "high" : percentValue >= 5 ? "medium" : null,
    runs: runs.sort((x, y) => y.length - x.length).slice(0, 20),
    note: OVERLAP_NOTE,
  };
}

function scanText(text, where, lists, levelFor) {
  const hits = [];
  for (const list of lists) {
    for (const regex of list.regexes) {
      for (const match of text.matchAll(regex)) {
        hits.push({
          kind: list.id,
          label: list.label,
          level: levelFor(list),
          word: match[0],
          where,
          context: contextAround(text, match.index, match.index + match[0].length),
          advice: list.advice,
        });
      }
    }
  }
  return hits;
}

function groupHits(hits) {
  const groups = new Map();
  for (const hit of hits) {
    const key = `${hit.kind}|${hit.level}`;
    const group = groups.get(key) || { kind: hit.kind, label: hit.label, level: hit.level, count: 0, samples: [], advice: hit.advice };
    group.count += 1;
    if (group.samples.length < 6) group.samples.push({ where: hit.where, word: hit.word, context: hit.context });
    groups.set(key, group);
  }
  return [...groups.values()].sort((x, y) => LEVEL_ORDER[x.level] - LEVEL_ORDER[y.level] || y.count - x.count);
}

function maxRepeatedOpeners(paras) {
  let best = 1;
  let run = 1;
  for (let i = 1; i < paras.length; i += 1) {
    const previous = paras[i - 1].text.slice(0, 2);
    run = previous && previous === paras[i].text.slice(0, 2) ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

/** 机审主函数。lib 是 features.mjs 的 loadLibrary() 结果。 */
export function auditArticle({ markdown, title, type, against, lib }) {
  const { library, lexicon, risks } = lib;
  const doc = parseMarkdown(markdown);
  const units = collectUnits(doc);
  const firstHeading = doc.blocks.find((block) => block.type === "heading" && block.level === 1);
  const resolvedTitle = cleanTitle(title || (firstHeading && firstHeading.text) || doc.meta.title || "");
  const paragraphs = units.filter((unit) => unit.kind === "para" || unit.kind === "item");
  const plainParas = paragraphs.filter((unit) => unit.kind === "para");
  const body = paragraphs.map((unit) => unit.text).join("\n");
  const words = displayLength(body);
  const headingCount = units.filter((unit) => unit.kind === "heading" && unit.level >= 2).length;
  let images = 0;
  let codeBlocks = 0;
  let linkCount = 0;
  walkBlocks(doc.blocks, (block) => {
    if (block.type === "image") images += 1;
    if (block.type === "code") codeBlocks += 1;
    if (block.type === "para" || block.type === "heading") linkCount += (String(block.text).match(/\]\([^)]*\)/gu) || []).length;
  });

  const normKey = library.norms[type] ? type : "default";
  const norm = { key: normKey, ...library.norms[normKey] };
  const checks = [];
  const check = (id, level, message) => checks.push({ id, level, message });

  // 基础指标对照
  if (words < norm.words[0]) check("words", "medium", `正文 ${words} 字，比「${norm.label}」类稿件偏短（基准 ${norm.words[0]}—${norm.words[1]} 字），信息量可能不够`);
  else if (words > norm.words[1]) check("words", "medium", `正文 ${words} 字，比「${norm.label}」类稿件偏长（基准 ${norm.words[0]}—${norm.words[1]} 字），考虑拆成两篇`);
  else check("words", "ok", `正文 ${words} 字，在「${norm.label}」类稿件的常规篇幅内`);

  const paraLens = paragraphs.map((unit) => ({ no: unit.no, length: displayLength(unit.text), head: unit.text.slice(0, 16) }));
  const longParas = paraLens.filter((para) => para.length > norm.paraMax);
  if (longParas.length) check("para", "medium", `有 ${longParas.length} 段超过 ${norm.paraMax} 字，手机上会糊成一大块：第 ${longParas.slice(0, 8).map((para) => para.no).join("、")} 段`);
  else check("para", "ok", `每段都不超过 ${norm.paraMax} 字`);

  if (headingCount < norm.headings[0]) check("headings", "medium", `只有 ${headingCount} 个小标题，「${norm.label}」类稿件建议至少 ${norm.headings[0]} 个`);
  else if (headingCount > norm.headings[1]) check("headings", "low", `有 ${headingCount} 个小标题，切得太碎，建议合并到 ${norm.headings[1]} 个以内`);
  else check("headings", "ok", `${headingCount} 个小标题`);

  const sentences = splitSentences(body);
  const longSentencePct = percent(sentences.filter((sentence) => displayLength(sentence) > norm.sentenceMax).length, sentences.length);
  if (longSentencePct > norm.longSentencePct) check("sentences", "medium", `${longSentencePct}% 的句子超过 ${norm.sentenceMax} 字，读起来费劲，建议拆短`);
  else check("sentences", "ok", `长句占 ${longSentencePct}%`);

  if (words >= 1500 && images === 0) check("images", "low", "全文没有配图，长文至少每 600—800 字给一个视觉停顿");

  // 结构信号
  const opening = body.slice(0, OPENING_CHARS);
  const hooks = [
    ["question", /[？?]/u.test(opening)],
    ["scene", /那天|那年|昨晚|昨天|上周|去年|\d+年前|\d+岁|凌晨|早上|傍晚|深夜|周末|地铁|办公室|会议室|医院|家里|饭桌上|电话|手机/u.test(opening)],
    ["data", /\d/u.test(opening) && /[%％万亿倍元]/u.test(opening)],
    ["dialogue", /[“”「」]/u.test(opening)],
    ["conflict", /冲突|吵|骂|裁员|离婚|失业|事故|翻脸|崩溃|出走|离开|突然|没想到|意外/u.test(opening)],
    ["firstperson", /^我|[。！？!?\n]我/u.test(opening)],
    ["secondperson", /你/u.test(opening)],
  ]
    .filter(([, hit]) => hit)
    .map(([id]) => id);
  if (!hooks.length) check("hook", "medium", `开头 ${OPENING_CHARS} 字里没有钩子：没有场景、提问、数据、对话或冲突`);
  else check("hook", "ok", `开头的钩子：${hooks.join("、")}`);

  const ending = body.slice(-ENDING_CHARS);
  const interaction = /[？?]|留言|评论|在看|点赞|说说|聊聊|你怎么看|欢迎|评论区/u.test(ending);
  if (!interaction) check("ending", "low", "结尾没有互动引导，读者不知道该留什么言");

  const golden = plainParas.filter((para) => {
    const length = displayLength(para.text);
    return length >= 12 && length <= 48 && /——|不是.{1,10}(?:而是|，是)|越.{1,6}越|像.{1,10}一样|所谓/u.test(para.text);
  });
  if (!golden.length) check("golden", "low", "没有找到金句候选（短、有转折或比喻、能被单独截图的句子）");
  else if (golden.length > 6) check("golden", "low", `金句候选有 ${golden.length} 处，太密会显得刻意`);

  const buShiErShi = (body.match(/不是[^。，；\n]{1,14}，?而是/gu) || []).length;
  const dashPerK = round(((body.match(/——/gu) || []).length * 1000) / Math.max(1, words), 1);
  if (buShiErShi >= 4) check("ai-structure", "medium", `「不是……而是……」出现 ${buShiErShi} 次，句式过于机械`);
  if (dashPerK >= 6) check("ai-structure", "low", `破折号每千字 ${dashPerK} 个，偏多`);
  if (/首先，[^。]{2,60}其次，/u.test(body)) check("ai-structure", "low", "用了“首先、其次、最后”的列举式，公众号正文里显得像报告");
  const repeated = maxRepeatedOpeners(plainParas);
  if (repeated >= 3) check("ai-structure", "low", `有 ${repeated} 个连续段落用同样的两个字开头`);

  // 词表命中
  const lists = compiledLists(lexicon);
  const hits = [];
  paragraphs.forEach((unit) => {
    hits.push(...scanText(unit.text, `第 ${unit.no} 段`, lists, (list) => list.bodyLevel || list.level));
  });
  const interactionCount = hits.filter((hit) => hit.kind === "interaction").length;
  if (interactionCount >= 2) check("interaction", "low", `引导点赞、在看出现 ${interactionCount} 次，保留一次即可`);

  // 标题检查
  const titleRisks = resolvedTitle ? detectRisks(resolvedTitle, risks) : [];
  const band = lengthBand(displayLength(resolvedTitle), library.title.length);
  titleRisks.forEach((risk) => {
    const list = lexicon.lists.find((item) => item.id === risk.lexicon);
    hits.push({ kind: risk.id, label: risk.label, level: risk.level, word: risk.word, where: "标题", context: resolvedTitle, advice: (list && list.advice) || risk.why });
  });
  if (!resolvedTitle) check("title", "medium", "没有标题：文章的第一个一级标题（# 开头）就是标题，或用 --title 指定");
  else if (["long", "over", "tiny", "short"].includes(band.band)) check("title", band.band === "over" ? "medium" : "low", `标题 ${displayLength(resolvedTitle)} 字，${band.label}`);

  // 需核实出处的事实性断言
  const claims = [];
  paragraphs.forEach((unit) => {
    splitSentences(unit.text).forEach((sentence) => {
      if (claims.length < 60 && CLAIM.test(sentence) && !/[？?]$/u.test(sentence)) {
        claims.push({ where: `第 ${unit.no} 段`, text: sentence.length > 90 ? `${sentence.slice(0, 90)}…` : sentence });
      }
    });
  });
  if (claims.length) check("claims", "info", `有 ${claims.length} 处事实性断言，编辑审时要逐条核实出处`);

  // 与原稿的重合度：两篇都拿全文（含小标题）来比
  const overlap = against ? overlapAnalysis(units.map((unit) => unit.text).join("\n"), collectUnits(parseMarkdown(against)).map((unit) => unit.text).join("\n")) : null;
  if (overlap && overlap.level === "high") check("overlap", "high", `与原稿的重合度 ${overlap.percent}%，洗稿风险高`);
  else if (overlap && overlap.level === "medium") check("overlap", "medium", `与原稿的重合度 ${overlap.percent}%，需要人工判断`);
  else if (overlap) check("overlap", "ok", `与原稿的重合度 ${overlap.percent}%`);

  const groups = groupHits(hits.filter((hit) => hit.level !== "info"));
  const hitPenalty = groups.reduce((sum, group) => sum + (LEVEL_WEIGHT[group.level] || 0) * Math.min(group.count, CAP_PER_KIND), 0);
  const checkPenalty = checks.reduce((sum, item) => sum + (LEVEL_WEIGHT[item.level] || 0), 0);
  const score = clamp(100 - hitPenalty - checkPenalty, 0, 100);
  const verdict = groups.some((group) => group.level === "block" || group.level === "high") || checks.some((item) => item.level === "high") ? "revise" : "pass";

  return {
    ok: true,
    verdict,
    score,
    title: {
      text: resolvedTitle,
      length: displayLength(resolvedTitle),
      band: band.band,
      bandLabel: band.label,
      risks: titleRisks.map(({ id, label, level, word }) => ({ id, label, level, word })),
    },
    metrics: {
      words,
      paragraphs: paragraphs.length,
      headings: headingCount,
      avgPara: Math.round(paraLens.reduce((sum, para) => sum + para.length, 0) / Math.max(1, paraLens.length)),
      maxPara: paraLens.reduce((max, para) => Math.max(max, para.length), 0),
      sentences: sentences.length,
      longSentencePct,
      images,
      codeBlocks,
      links: linkCount,
      longParas: longParas.slice(0, 12),
    },
    norm: {
      key: norm.key,
      label: norm.label,
      words: norm.words,
      paraMax: norm.paraMax,
      headings: norm.headings,
      sentenceMax: norm.sentenceMax,
      longSentencePct: norm.longSentencePct,
    },
    checks,
    hits: groups,
    claims,
    structure: { hooks, interaction, goldenLines: golden.length, buShiErShi, dashPerK },
    overlap,
    notes: [
      "机审只查确定性的问题；事实、逻辑、人味和合规边界要按审核手册做编辑审。",
      overlap ? OVERLAP_NOTE : "",
      "分类目基准是阅读体验的经验值，不是平台规则。",
    ].filter(Boolean),
  };
}

function cell(value) {
  return String(value ?? "")
    .replace(/\|/gu, "｜")
    .replace(/\n/gu, " ");
}

/** 把机审结果写成 Markdown，内容和 audit.json 一致。 */
export function renderAuditMarkdown(report) {
  const m = report.metrics;
  const lines = [];
  lines.push(`# 机审报告｜${report.title.text || "未命名稿件"}`, "");
  lines.push(`- 结论：**${report.verdict === "pass" ? "通过机审" : "需修改"}**，机审得分 ${report.score} / 100`);
  lines.push(`- 正文 ${m.words} 字，${m.paragraphs} 段，${m.headings} 个小标题，平均每段 ${m.avgPara} 字，最长一段 ${m.maxPara} 字，配图 ${m.images} 张`);
  lines.push(`- 类型基准：${report.norm.label}（${report.norm.words[0]}—${report.norm.words[1]} 字，单段不超过 ${report.norm.paraMax} 字）`);
  lines.push(`- 标题：${report.title.text || "（无）"}${report.title.text ? `（${report.title.length} 字，${report.title.bandLabel}）` : ""}`, "");
  lines.push("> 机审只查确定性的问题。事实、逻辑、人味和合规边界，要按审核手册做编辑审。", "");

  const table = (rows) => ["| 级别 | 问题 | 位置与命中 | 上下文 | 建议 |", "|---|---|---|---|---|", ...rows].join("\n");
  for (const level of ["block", "high", "medium", "low"]) {
    const groups = report.hits.filter((group) => group.level === level);
    if (!groups.length) continue;
    lines.push(`## ${LEVEL_LABEL[level]}`, "");
    lines.push(
      table(
        groups.map((group) =>
          `| ${LEVEL_LABEL[level]} | ${cell(group.label)}（${group.count} 处） | ${cell(group.samples.map((sample) => `${sample.where}「${sample.word}」`).join("；"))} | ${cell(group.samples[0].context)} | ${cell(group.advice)} |`,
        ),
      ),
      "",
    );
  }
  const issues = report.checks.filter((item) => item.level !== "ok" && item.level !== "info");
  lines.push(issues.length ? "## 指标与结构提示" : "## 指标与结构提示：全部通过", "");
  if (issues.length) lines.push(...issues.map((item) => `- [${LEVEL_LABEL[item.level]}] ${item.message}`), "");
  lines.push("## 基础指标", "", "| 指标 | 实测 |", "|---|---|");
  lines.push(`| 正文字数 | ${m.words}（基准 ${report.norm.words[0]}—${report.norm.words[1]}） |`);
  lines.push(`| 段落 | ${m.paragraphs} 段，平均 ${m.avgPara} 字，最长 ${m.maxPara} 字（基准单段不超过 ${report.norm.paraMax} 字） |`);
  lines.push(`| 小标题 | ${m.headings} 个（基准 ${report.norm.headings[0]}—${report.norm.headings[1]} 个） |`);
  lines.push(`| 长句 | ${m.longSentencePct}% 的句子超过 ${report.norm.sentenceMax} 字（基准不超过 ${report.norm.longSentencePct}%） |`);
  lines.push(`| 开头钩子 | ${report.structure.hooks.length ? report.structure.hooks.join("、") : "没有"} |`);
  lines.push(`| 结尾互动 | ${report.structure.interaction ? "有" : "没有"} |`);
  lines.push(`| 金句候选 | ${report.structure.goldenLines} 处 |`, "");
  if (report.claims.length) {
    lines.push(`## 需核实出处的事实性断言（${report.claims.length} 处）`, "");
    lines.push("编辑审时逐条处理：能找到出处的补上出处和时间；找不到的删掉，或改成不带数字的说法。", "");
    lines.push(...report.claims.map((claim, index) => `${index + 1}. ${claim.where}：${claim.text}`), "");
  }
  if (report.overlap) {
    lines.push("## 与原稿的重合度", "");
    lines.push(`- 重合度：${report.overlap.percent}%${report.overlap.level ? `（${LEVEL_LABEL[report.overlap.level]}）` : "（正常）"}`);
    lines.push(`- ${report.overlap.note}`);
    if (report.overlap.runs.length) {
      lines.push("- 连续 10 字以上相同的片段：", "");
      lines.push(...report.overlap.runs.slice(0, 10).map((run) => `  - （${run.length} 字）${run.text}`));
    }
    lines.push("");
  }
  lines.push("---", "", ...report.notes.map((note) => `- ${note}`), "");
  return lines.join("\n");
}
