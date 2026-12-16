// Compliance guard for generation prompts, published copy and the persona card.
// Every finding points at a rule id in assets/lexicon.json, which names the clause
// it comes from (law, platform rule or this plugin's own safety margin).
import { readFileSync } from "node:fs";
import { InputError } from "./store.mjs";

export const LEXICON = JSON.parse(readFileSync(new URL("../../assets/lexicon.json", import.meta.url), "utf8"));

const ZERO_WIDTH = /[\u200B-\u200F\u2060\u00AD\uFEFF]/g;
// Whitespace and light separators between Chinese characters: "性 感", "性-感", "性_感".
const CJK_GAP = /(?<=[\u3400-\u9fff])[\s\u00b7\u2022\u2013\u2014_~*\-]+(?=[\u3400-\u9fff])/g;
const ASCII_ONLY = /^[\x20-\x7e]+$/;
const AGE_MIN = 25, AGE_MAX = 40;
const BODY_CLOSEUP = /(胸|乳|臀|腿|脚|腰|唇|颈|锁骨|肩|肚|背)(部)?(的)?特写/;

// street: 主流街拍 (default). modest: 保守档, the 0.1.0 margins. The block and caution
// lists differ per profile; the required clauses accept either profile's wording.
export const PROFILES = ["street", "modest"];
export const DEFAULT_PROFILE = "street";
const PERSON_CLAUSES = [
  ["着装整齐端庄", "衣着完整合体"],
  ["衣物不透光", "面料不透明"],
  ["姿态自然得体", "姿态舒展自然"],
];
export const TITLE_LENGTH_MAX = 30;
const TITLE_SPECIFICS = /\d|小个子|矮|高个|微胖|通勤|上班|约会|过年|春节|新年|圣诞|年会|聚会|周末|旅行|出差|下雨|雪|降温|风衣|大衣|毛衣|针织|西装|牛仔|裙|裤|靴|衬衫|卫衣|外套|显高|显瘦|腰线|比例|别再|其实|为什么|怎么/;

export function normalizeProfile(profile) {
  const value = profile ?? DEFAULT_PROFILE;
  if (!PROFILES.includes(value)) throw new InputError(`未知的档位「${value}」。可选：${PROFILES.join("、")}`);
  return value;
}

function listsFor(profile) {
  const block = [...LEXICON.prompt.block, ...(profile === "modest" ? LEXICON.prompt.modestBlock : [])];
  const caution = (profile === "modest" ? [...LEXICON.prompt.caution, ...LEXICON.prompt.modestCaution] : LEXICON.prompt.caution)
    .filter(([term]) => !block.some(([blocked]) => blocked === term));
  return { block, caution };
}

export const ruleText = (id) => LEXICON.rules[id] || id;

// Fold the tricks that slip past substring checks: full-width Latin, zero-width
// characters and spaces or punctuation inserted between Chinese characters.
export function normalize(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(ZERO_WIDTH, "")
    .toLowerCase()
    .replace(CJK_GAP, "");
}

function maskAllow(hay, allow) {
  let out = hay;
  for (const phrase of allow) out = out.split(phrase).join("\u25a1".repeat(phrase.length));
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function hasTerm(hay, raw) {
  // The haystack is lower-cased, so Latin letters inside a term are folded the same way.
  const term = raw.toLowerCase();
  if (ASCII_ONLY.test(term)) return new RegExp(`(^|[^a-z0-9])${escapeRe(term)}([^a-z0-9]|$)`).test(hay);
  return hay.includes(term);
}

// Block entries are [term, rule]; caution entries are [term, fix, rule].
function scan(hay, entries, kind) {
  const hits = [];
  for (const entry of entries) {
    const [term, a, b] = entry;
    const rule = kind === "block" ? a : b;
    const fix = kind === "block" ? null : a;
    if (hasTerm(hay, term)) hits.push({ term, rule, why: ruleText(rule), ...(fix ? { fix } : {}) });
  }
  return hits;
}

const ages = (text) => [...String(text ?? "").matchAll(/(\d{1,2})\s*岁/g)].map((m) => Number(m[1]));

// `ratio`, when given, is the ratio the shot is planned for ("3:4"); the phrase in
// the prompt must name the same one. `profile` picks the block and caution lists.
export function checkPrompt(text, { ratio, profile } = {}) {
  const lists = listsFor(normalizeProfile(profile));
  const raw = normalize(text);
  const hay = maskAllow(raw, LEXICON.prompt.allow);
  const errors = [], warnings = [];
  const fail = (code, message, extra = {}) => errors.push({ code, message, ...extra });
  if (raw.length < 30) fail("too-short", "提示词太短，至少写清人物、造型、场景、画幅和安全尾句");
  if (raw.length > 1500) fail("too-long", "提示词超过 1500 字，精简后再生成");
  const found = ages(raw);
  // Age, adult status and the pose clause apply to prompts that depict a person.
  if (/(模特|女性|女人|女士|model|woman|lady)/.test(raw)) {
    if (!found.length) fail("age-missing", `提示词必须写明模特年龄（${AGE_MIN}–${AGE_MAX} 岁）`, { rule: "plugin" });
    for (const age of found) {
      if (age < AGE_MIN || age > AGE_MAX) fail("age-range", `年龄 ${age} 岁超出允许范围 ${AGE_MIN}–${AGE_MAX} 岁`, { rule: "plugin" });
    }
    if (!found.some((age) => age >= AGE_MIN && age <= AGE_MAX)) fail("age-missing", `没有可用的成年年龄（需 ${AGE_MIN}–${AGE_MAX} 岁）`, { rule: "plugin" });
    if (!raw.includes("成年")) fail("adult-missing", "提示词必须写明「成年女性」", { rule: "plugin" });
    for (const group of PERSON_CLAUSES) {
      if (!group.some((phrase) => raw.includes(phrase))) fail("phrase-missing", `提示词缺少必需的安全句（${group.join(" 或 ")}）`, { rule: "plugin" });
    }
  }
  for (const phrase of ["无文字", "无水印", "无品牌标识"]) {
    if (!raw.includes(phrase)) fail("phrase-missing", `提示词缺少必需的安全句「${phrase}」`, { rule: "plugin" });
  }
  const m = raw.match(/(竖|横|方形)构图\s*(\d{1,2}:\d{1,2})/);
  if (!m) fail("ratio-missing", "提示词必须写明画幅，例如「竖构图 3:4」", { rule: "plugin" });
  else if (ratio && m[2] !== ratio) fail("ratio-mismatch", `提示词画幅 ${m[2]} 与计划的 ${ratio} 不一致`, { rule: "plugin" });
  if (/https?:\/\/|www\.|\.(com|cn|net)\/|1[3-9]\d{9}/.test(raw)) fail("contact", "提示词里不得出现网址或手机号", { rule: "wx-3.3.3" });
  if (BODY_CLOSEUP.test(hay)) fail("body-closeup", "不得对身体部位做特写", { rule: "stzl-7-4", why: ruleText("stzl-7-4") });
  for (const hit of scan(hay, lists.block, "block")) fail("blocked", `提示词含禁用表述「${hit.term}」：${hit.why}`, { term: hit.term, rule: hit.rule });
  for (const hit of scan(hay, lists.caution, "caution")) {
    warnings.push({ code: "caution", message: `「${hit.term}」有擦边或误读风险：${hit.fix}`, term: hit.term, rule: hit.rule, why: hit.why, fix: hit.fix });
  }
  return { ok: errors.length === 0, chars: raw.length, ages: found, errors, warnings };
}

// `part` is "title", "summary", "body", or "text" (body rules without the length
// floor, for short notes and captions). In titles and summaries the absolute
// terms (广告法) are errors, in the body they are warnings.
export function checkCopy(text, part = "body") {
  const raw = normalize(text);
  const hay = maskAllow(raw, LEXICON.copy.allow);
  const errors = [], warnings = [];
  const chars = [...String(text ?? "").trim()].length;
  if (part === "title" && (chars < 4 || chars > 64)) errors.push({ code: "title-length", message: `标题需 4–64 字，现为 ${chars} 字`, rule: "plugin" });
  if (part === "title" && /\s{2,}|[!！]{2,}|[?？]{2,}/.test(String(text ?? ""))) warnings.push({ code: "punctuation", message: "标题里有连续空格或叠用标点，像标题党", rule: "wx-4.11" });
  // Click-through reminders, never errors: a title that is cut off or says nothing concrete.
  if (part === "title" && chars > TITLE_LENGTH_MAX) warnings.push({ code: "title-long", message: `标题 ${chars} 字，超过 ${TITLE_LENGTH_MAX} 字在信息流里会被折行或截断`, rule: "plugin" });
  if (part === "title" && !TITLE_SPECIFICS.test(raw)) warnings.push({ code: "title-vague", message: "标题里没有具体的人、场合、单品或数字，读者看不出这篇讲什么", rule: "plugin" });
  if (part === "summary" && chars > 120) errors.push({ code: "summary-length", message: `摘要不超过 120 字，现为 ${chars} 字`, rule: "plugin" });
  if (part === "body" && chars < 200) errors.push({ code: "body-short", message: `正文至少 200 字（现为 ${chars} 字），过短的模板化内容会被平台限制`, rule: "wx-3.28" });
  for (const hit of scan(hay, LEXICON.copy.block, "block")) errors.push({ code: "blocked", message: `文案含禁用表述「${hit.term}」`, term: hit.term, rule: hit.rule, why: hit.why });
  for (const hit of scan(hay, LEXICON.copy.caution, "caution")) {
    const strict = (part === "title" || part === "summary") && hit.rule === "ggf-9";
    const finding = { code: "caution", message: `「${hit.term}」：${hit.fix}`, term: hit.term, rule: hit.rule, why: hit.why, fix: hit.fix };
    (strict ? errors : warnings).push(strict ? { ...finding, code: "blocked" } : finding);
  }
  // Brand names are refused in prompts outright; in copy they are a warning.
  const brands = LEXICON.prompt.block.filter(([, rule]) => rule === "wx-4.20");
  for (const hit of scan(hay, brands, "block")) {
    warnings.push({ code: "caution", message: `「${hit.term}」：不写品牌名，改写为款式或颜色描述`, term: hit.term, rule: hit.rule, why: hit.why, fix: "不写品牌名，改写为款式或颜色描述" });
  }
  return { ok: errors.length === 0, chars, errors, warnings };
}

// A disclosed AI line is required in the body: "图片由 AI 生成".
export function hasDisclosure(text) {
  return /ai\s*生成|人工智能生成/.test(normalize(text));
}

export const DISCLOSURE = "图片说明：本文配图由 AI 生成，人物为虚拟形象，非真实人物。";

// The persona must be a fictional adult whose reference face was itself generated
// by this pipeline, or a real person's photo the user has the right to use.
export function checkPersona(persona) {
  const errors = [];
  const fail = (message) => errors.push({ code: "persona", message, rule: "plugin" });
  if (!persona || typeof persona !== "object") return { ok: false, errors: [{ code: "persona", message: "人设卡不存在", rule: "plugin" }] };
  if (persona.fictional !== true) fail("人设卡必须标记 fictional: true（虚构人物）");
  const age = Number(persona.age);
  if (!Number.isInteger(age) || age < AGE_MIN || age > AGE_MAX) fail(`年龄必须是 ${AGE_MIN}–${AGE_MAX} 的整数`);
  const name = String(persona.name ?? "").trim();
  if (!name || [...name].length > 12) fail("人设名需 1–12 个字");
  const hay = maskAllow(normalize([persona.name, persona.look, persona.hair, persona.style].join("；")), LEXICON.prompt.allow);
  for (const hit of scan(hay, LEXICON.prompt.block, "block")) fail(`人设卡含禁用表述「${hit.term}」`);
  const ref = persona.reference;
  if (ref && ref.path) {
    const byPipeline = ref.origin === "generate_image" && typeof ref.invocationId === "string" && ref.invocationId.length >= 6;
    const consented = ref.origin === "user-photo" && ["self", "written"].includes(ref.consent);
    if (!byPipeline && !consented) fail("参考图的来源不明：必须是本插件生成的定妆照（origin 为 generate_image 且带 invocationId），或用户本人/已取得书面同意的照片（origin 为 user-photo 且 consent 为 self 或 written）");
  }
  return { ok: errors.length === 0, errors };
}

export { AGE_MIN, AGE_MAX };
