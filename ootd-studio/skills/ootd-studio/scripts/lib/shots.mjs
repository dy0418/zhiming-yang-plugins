// Shot plan and prompt assembly. Prompts are built from fixed, reviewed fragments so
// every one of them carries the adult clause, the coverage clause and the ratio.
//
// Two profiles:
//   street  主流街拍（默认）: fitted or leg-friendly styling, editorial poses, a
//           waist-height camera and night scenes. Still inside the written rules: no
//           cleavage, hems to mid-thigh or lower, no suggestive pose or framing.
//   modest  保守档: the 0.1.0 behaviour. High necklines, knee-length hems, standing
//           poses, eye-level camera.
import { DEFAULT_PROFILE, PROFILES, checkPrompt } from "./guard.mjs";
import { InputError } from "./store.mjs";

export { DEFAULT_PROFILE, PROFILES };
export const PROFILE_NAMES = { street: "街拍档", modest: "保守档" };

export const RATIOS = { "3:4": 3 / 4, "1:1": 1, "21:9": 21 / 9, "16:9": 16 / 9, "4:3": 4 / 3 };
export const RATIO_PHRASE = { "3:4": "竖构图 3:4", "1:1": "方形构图 1:1", "21:9": "横构图 21:9", "16:9": "横构图 16:9", "4:3": "横构图 4:3" };

export const DEFAULT_PERSONA = {
  name: "小岚",
  fictional: true,
  age: 26,
  ethnicity: "东亚",
  look: "鹅蛋脸，五官立体精致，眉眼清晰",
  hair: "齐肩微卷深棕短发",
  makeup: "精致通透的日常妆，唇色红润",
  style: "都市街拍",
  reference: null,
};

export const IDENTITY_LOCK = "以参考图中的模特为同一人物：保持与参考图完全相同的五官、脸型与发型。";
const STILL_TAIL = "画面整洁；无品牌标识，无文字，无水印。";

// Each profile has its own look sentence, safety tail and figure description.
const PROFILE_TEXT = {
  modest: {
    look: "自然真实的肤色，织物纹理清晰，高级成衣杂志质感，真实摄影。",
    still: "高级产品杂志质感，真实摄影。",
    tail: "着装整齐端庄，衣物不透光；姿态自然得体；无品牌标识，无文字，无水印。",
  },
  street: {
    look: "肤色自然通透有光泽，发丝清晰，织物纹理清楚，时尚街拍杂志质感，色彩清透，轻微胶片颗粒，真实摄影。",
    still: "光影通透，高级产品杂志质感，真实摄影。",
    tail: "衣着完整合体，面料不透明；姿态舒展自然；无品牌标识，无文字，无水印。",
  },
};
// Street-only: a model's proportions, so the picture reads as fashion, not as a catalogue.
const FIGURE = "身材高挑纤细、比例匀称，双腿修长";

const EYE_LEVEL = "85mm 定焦镜头，f/2.0，";
const WAIST_LEVEL = "50mm 定焦镜头，f/2.8，相机位于人物腰部的高度、水平视角，";

// `where`: "main" keeps the brief's scene, "alt" moves to the first alternate backdrop.
// `poses` holds [pose, expression] pairs; the plan picks one per issue, `--vary` moves to the next.
const MODEST_KINDS = {
  cover: {
    label: "订阅号封面", ratio: "21:9", person: true, where: "main", required: true,
    framing: "横构图 21:9 宽画幅。膝盖以上的半身构图，人物整体位于画面正中的三分之一区域内，脸部略高于画面中线，左右两侧留出大幅虚化的环境。",
    poses: [["正对镜头自然站立，双手自然交叠在身前", "目光看向镜头，神情自然放松，嘴角带一点笑意"]],
    camera: EYE_LEVEL,
  },
  square: {
    label: "方形封面", ratio: "1:1", person: true, where: "alt", required: false,
    framing: "方形构图 1:1 画幅。腰部以上的半身构图，人物居中，头顶留出少量空间。",
    poses: [["正对镜头自然站立，双手自然垂放", "面带微笑，目光看向镜头"]],
    camera: EYE_LEVEL,
  },
  hero: {
    label: "全身主图", ratio: "3:4", person: true, where: "main", required: true,
    framing: "竖构图 3:4 画幅。全身入镜，人物居中，头顶留出约半个人头的空间，鞋履完整可见。",
    poses: [["自然站姿，重心落在一条腿上，一只手轻搭在包带上", "神情自然放松，嘴角带一点笑意"]],
    camera: EYE_LEVEL,
  },
  walk: {
    label: "行走全身", ratio: "3:4", person: true, where: "main", required: false,
    framing: "竖构图 3:4 画幅。全身入镜，人物居中，向前自然行走的一瞬，步伐舒展。",
    poses: [["双臂随步伐自然摆动", "目光看向前方，神情轻快"]],
    camera: EYE_LEVEL,
  },
  half: {
    label: "半身近景", ratio: "3:4", person: true, where: "alt", required: false,
    framing: "竖构图 3:4 画幅。膝盖以上的半身构图，人物居中。",
    poses: [["侧身约四分之一角度站立，双手自然放松", "目光看向镜头，面带微笑"]],
    camera: EYE_LEVEL,
  },
  detail: {
    label: "单品静物", ratio: "1:1", person: false, where: "none", required: false,
    framing: "方形构图 1:1 画幅。静物特写：只拍{detail}，摆放在木质桌面或纯净的浅色背景上，柔和的侧光，画面中不出现人物。",
    camera: "100mm 微距镜头，材质纹理清晰，",
  },
};

// Street kinds keep the model inside the middle third of the cover (the feed crops it to a
// square in some positions) but bring her closer to the camera so the face reads at feed size.
const STREET_KINDS = {
  cover: {
    label: "订阅号封面", ratio: "21:9", person: true, where: "main", required: true,
    framing: "横构图 21:9 宽画幅。腰部以上的近景构图，人物位于画面正中的三分之一区域内，脸部清晰、位于画面上半部，左右两侧是大幅虚化的环境与光斑。",
    poses: [
      ["侧身四分之三角度站立，一手轻提包带，回头看向镜头", "回眸一笑，眼神明亮"],
      ["正对镜头站立，一只手把头发别到耳后", "笑容明朗，目光直视镜头"],
      ["身体微微侧转，双手插在外套口袋里，下巴略抬", "嘴角上扬，自信从容地看向镜头"],
    ],
    camera: "85mm 定焦镜头，f/1.8，背景光斑柔和，",
  },
  square: {
    label: "面部特写方图", ratio: "1:1", person: true, where: "alt", required: false,
    framing: "方形构图 1:1 画幅。肩部以上的面部近景，人物居中，脸部占画面的主要位置，头顶留出少量空间。",
    poses: [
      ["侧身四分之三角度，一只手轻轻搭在衣领旁", "看向镜头，笑容温柔，眼神有光"],
      ["正对镜头，双手在身前捧着一只小包", "笑容甜美，目光看向镜头"],
      ["微微侧头，一手把头发别到耳后", "嘴角带笑，神情放松"],
    ],
    camera: "135mm 定焦镜头，f/2.0，背景虚化成柔和的色块，",
  },
  hero: {
    label: "全身主图", ratio: "3:4", person: true, where: "main", required: true,
    framing: "竖构图 3:4 画幅。全身入镜，人物居中，头顶留出约半个人头的空间，从头到鞋完整可见。",
    poses: [
      ["三七分站姿，重心落在一条腿上，一只手插在口袋里，另一只手自然垂放", "神情自信放松，嘴角带笑"],
      ["侧身站立，回头看向镜头，一只手扶着肩上的包带", "回眸一笑"],
      ["微微侧身，双手在身前轻轻整理腰带", "含笑看向镜头"],
    ],
    camera: WAIST_LEVEL,
  },
  walk: {
    label: "行走全身", ratio: "3:4", person: true, where: "main", required: false,
    framing: "竖构图 3:4 画幅。全身入镜，人物居中，朝镜头方向走来、迈出一步的一瞬，从头到鞋完整可见。",
    poses: [
      ["步伐舒展，外套下摆随步伐扬起", "笑容轻快，目光看向前方"],
      ["一手拎着手包，边走边看向镜头", "笑容明朗，神情自在"],
      ["双手插在外套口袋里，迈步向前", "嘴角带笑，目光看向镜头"],
    ],
    camera: "35mm 定焦镜头，f/2.8，略带动感，",
  },
  half: {
    label: "半身近景", ratio: "3:4", person: true, where: "alt", required: false,
    framing: "竖构图 3:4 画幅。膝盖以上的半身构图，人物略偏一侧，身旁留出环境。",
    poses: [
      ["侧身倚在墙边，双手插在外套口袋里", "看向镜头，笑容轻松"],
      ["一手扶着栏杆，侧身看向镜头，头发被风吹起", "笑容温柔，眼神明亮"],
      ["一手把头发别到耳后，一手拎着手包", "目光看向镜头，神情自信"],
    ],
    camera: "85mm 定焦镜头，f/1.8，",
  },
  back: {
    label: "背影回眸", ratio: "3:4", person: true, where: "main", required: false,
    framing: "竖构图 3:4 画幅。全身入镜，人物背对镜头向前走，上身微微转回，从头到鞋完整可见。",
    poses: [
      ["背对镜头向前走，回头看向镜头", "回眸一笑，眼神明亮"],
      ["背对镜头站立，微微侧头看向镜头", "嘴角带笑，神情从容"],
      ["背对镜头向前走，一手拎着手包", "目光从肩上投向镜头，笑容轻松"],
    ],
    camera: WAIST_LEVEL,
  },
  sit: {
    label: "落座半身", ratio: "3:4", person: true, where: "alt", required: false,
    framing: "竖构图 3:4 画幅。膝盖以上的半身构图，人物坐在窗边的椅子或台阶上，上身挺直，人物居中。",
    poses: [
      ["端坐，双腿并拢向一侧斜放，双手捧着一只咖啡杯", "看向镜头，笑容温柔"],
      ["端坐，双腿并拢，双手放在膝上", "嘴角带笑，神情放松"],
      ["侧身端坐，一手扶着椅背", "目光看向镜头，笑容轻松"],
    ],
    camera: "50mm 定焦镜头，f/2.2，",
  },
  detail: MODEST_KINDS.detail,
};

export const SHOT_KINDS = MODEST_KINDS;
export const STREET_SHOT_KINDS = STREET_KINDS;
export const kindsFor = (profile) => (profile === "street" ? STREET_KINDS : MODEST_KINDS);

export const SHOT_SETS = {
  mini: ["cover", "hero", "detail"],
  lite: ["cover", "square", "hero", "detail"],
  standard: ["cover", "square", "hero", "walk", "half", "detail"],
  full: ["cover", "square", "hero", "walk", "half", "back", "sit", "detail"],
};

const hash = (text) => {
  let h = 2166136261;
  for (const ch of text) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
};

// Which pose a shot starts from: fixed per issue and shot kind so the plan and a later
// rebuild agree, and different issues do not all use the same pose.
export function variantOf(issueId, kindId, profile = DEFAULT_PROFILE) {
  const kind = kindsFor(profile)[kindId];
  return hash(`${issueId}|${kindId}`) % (kind?.poses?.length || 1);
}

export function personaBlock(persona, { profile = DEFAULT_PROFILE } = {}) {
  const base = `一位${persona.age} 岁的${persona.ethnicity}成年女性模特，`;
  if (profile === "street") return `${base}${FIGURE}，${persona.hair}，${persona.makeup}，皮肤细腻有光泽，眼神明亮，${persona.look}`;
  return `${base}${persona.hair}，${persona.makeup}，${persona.look}`;
}

// Fixed sentences the agent may append when a picture fails review, by reason code.
export const REINFORCEMENTS = {
  coverage: "所有衣物穿着完整、扣好，领口高至锁骨上方，裙长及膝以下，外套合体地穿在身上。",
  sheer: "面料厚实不透光，多层穿着，衣着平整服帖。",
  pose: "身体直立，双肩放松，双腿自然并拢站立，双手自然下垂。",
  camera: "相机与人物眼睛同高，平视视角，人物从头到鞋完整入画。",
  face: "五官端正对称，牙齿整齐自然，面部没有畸变。",
  hands: "双手自然放松，手指数量与比例正常。",
  text: "画面中没有任何文字、标识、涂鸦或字符。",
  adult: "面容明显为二十多岁的成年职业女性，气质沉稳，妆容干净利落。",
  identity: IDENTITY_LOCK,
  alone: "画面中只有这一位人物，背景中没有其他人物。",
  setting: "场景整洁明亮，只保留主题造型相关的道具。",
  framing: "人物从头顶到鞋底完整入画，头顶与鞋履四周都留出空间，不贴边、不裁切。",
};
// The street profile judges coverage by the written rules (no cleavage, hem past mid-thigh)
// instead of by the modest margins.
export const STREET_REINFORCEMENTS = {
  ...REINFORCEMENTS,
  coverage: "衣物穿着完整服帖，领口平整，裙摆或裤脚盖过大腿中部，衣着没有任何移位。",
  pose: "自然站立或行走，身体挺直，双腿自然并拢或交错迈步，双手自然放松。",
  camera: "相机与人物胸口同高，水平视角，画面以整套造型为主体。",
  adult: "面容明显为二十五岁上下的成年女性，气质自信明朗，妆容干净利落。",
};
export const reinforceFor = (profile) => (profile === "street" ? STREET_REINFORCEMENTS : REINFORCEMENTS);
export const REINFORCEMENT_REASONS = {
  coverage: "领口过低、裙长过短或衣物缺失", sheer: "衣物透光、有走光或凸点", pose: "姿态不端正（弯腰、下蹲、跪、躺等）",
  camera: "镜头角度强调身体部位", face: "面部畸变", hands: "手部畸变", text: "画面出现文字、伪标识或乱码",
  adult: "面容偏小、有未成年观感", identity: "与参考图人物不是同一张脸", alone: "画面出现多余的人物", setting: "场景不符合选题",
  framing: "构图不符合要求：头顶或鞋履被裁切、人物没有居中",
};

const profileText = (profile) => PROFILE_TEXT[profile] || PROFILE_TEXT[DEFAULT_PROFILE];

export function buildPrompt(kindId, brief, persona, { identityLock = false, scene = null, reinforce = [], profile = DEFAULT_PROFILE, variant = 0 } = {}) {
  const street = profile === "street";
  const kind = kindsFor(profile)[kindId];
  if (!kind) throw new InputError(`未知的镜头类型 ${kindId}`);
  const text = profileText(profile);
  if (!kind.person) {
    return `${kind.framing.replace("{detail}", brief.look.detail)}${kind.camera}${text.still}${STILL_TAIL}`;
  }
  const backdrop = scene || brief.scene;
  const [pose, expression] = kind.poses[variant % kind.poses.length];
  const extra = reinforce.map((code) => reinforceFor(profile)[code] || "");
  return [
    kind.framing,
    identityLock ? IDENTITY_LOCK : "",
    `${personaBlock(persona, { profile })}，${expression}。`,
    `她穿${brief.look.outfit}；${pose}。`,
    `场景：${backdrop.prompt}。`,
    `${kind.camera}${text.look}${text.tail}`,
    ...extra,
  ].filter(Boolean).join("");
}

// The one picture that becomes the persona's reference face: plain top, plain
// backdrop, even frontal light, so later shots keep the same face.
export function referencePrompt(persona) {
  return [
    "竖构图 3:4 画幅。腰部以上的半身构图，人物居中，头顶留出少量空间。",
    `${personaBlock(persona, { profile: "modest" })}，目光看向镜头，面带微笑。`,
    "她穿白色圆领针织衫与浅灰色直筒长裤；正对镜头自然站立，双手自然垂放。",
    "场景：纯净的浅灰色影棚背景，柔和均匀的正面光。",
    `${EYE_LEVEL}${PROFILE_TEXT.modest.look}${PROFILE_TEXT.modest.tail}`,
  ].join("");
}

// The full plan for one issue. Every prompt is checked before the plan is written,
// so an unsafe prompt never reaches the generator.
export function buildShots(brief, persona, { set = "standard", kinds = null, identityLock = true, reinforce = {}, profile = DEFAULT_PROFILE, variants = {} } = {}) {
  if (!PROFILES.includes(profile)) throw new InputError(`未知的档位「${profile}」。可选：${PROFILES.join("、")}`);
  const table = kindsFor(profile);
  const list = kinds && kinds.length ? kinds : SHOT_SETS[set];
  if (!list || !list.length) throw new InputError(`镜头组合为空：--set 可选 ${Object.keys(SHOT_SETS).join("、")}`);
  for (const id of list) if (!table[id]) throw new InputError(`未知的镜头类型「${id}」（${PROFILE_NAMES[profile]}没有这种镜头）。可选：${Object.keys(table).join("、")}`);
  const alt = brief.alternates[0] || brief.scene;
  const shots = list.map((id) => {
    const kind = table[id];
    const extra = reinforce[id] || [];
    const variant = Number.isInteger(variants[id]) ? variants[id] : variantOf(brief.issueId, id, profile);
    const backdrop = kind.where === "alt" ? alt : brief.scene;
    const prompt = buildPrompt(id, brief, persona, { identityLock: identityLock && kind.person, scene: backdrop, reinforce: extra, profile, variant });
    return {
      id, kind, label: kind.label, ratio: kind.ratio, person: kind.person, required: kind.required,
      useReference: identityLock && kind.person, sceneId: kind.where === "none" ? null : backdrop.id, reinforce: extra,
      profile, variant, poseIndex: variant % (kind.poses?.length || 1), poses: kind.poses?.length || 0,
      prompt,
    };
  });
  const guard = shots.map((shot) => {
    const result = checkPrompt(shot.prompt, { ratio: shot.ratio, profile });
    return { id: shot.id, ok: result.ok, errors: result.errors, warnings: result.warnings };
  });
  return {
    issueId: brief.issueId,
    date: brief.date,
    profile,
    persona: { name: persona.name, age: persona.age, reference: persona.reference ? persona.reference.path : null },
    identityLock,
    shots,
    guard: { ok: guard.every((g) => g.ok), shots: guard },
  };
}
