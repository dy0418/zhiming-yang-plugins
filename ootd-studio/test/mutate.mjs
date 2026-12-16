// Mutation check: break one line of the plugin at a time, in a scratch copy, and confirm
// that a test notices. A mutation is valid only when its search string occurs exactly
// once and the mutated file still parses; a run that executes fewer tests than the
// baseline is invalid, never a "catch".
//
//   node test/mutate.mjs --list
//   node test/mutate.mjs --check [--group cli] [--uses cli,content] [--only <name>] [--slice 0/2]
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const LIB = "skills/ootd-studio/scripts/lib/";
const ASSETS = "skills/ootd-studio/assets/";

// [name, file, find, replace, tests, what the line protects]
const MUTATIONS = [
  // ---- JPEG decoder ------------------------------------------------------------------------------
  ["jpeg-extend-sign", `${LIB}jpeg.mjs`, "v - (1 << s) + 1 : v)", "v - (1 << s) - 1 : v)", ["codec"], "magnitude bit extension of Huffman values"],
  ["jpeg-zigzag", `${LIB}jpeg.mjs`, "  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,", "  0, 8, 1, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,", ["codec"], "zig-zag order"],
  ["jpeg-end-of-data", `${LIB}jpeg.mjs`, "        this.marker = 0xffff;", "        this.marker = 0;", ["codec"], "running off the end of a cut file"],
  ["jpeg-no-scan", `${LIB}jpeg.mjs`, '  if (!ctx.scanned) throw new JpegError("no-scan"', '  if (ctx.scanned) throw new JpegError("no-scan"', ["codec"], "a file that ends before any image data"],
  ["jpeg-dummy-store", `${LIB}jpeg.mjs`, "            if (bx >= c.blocksW || by >= c.blocksH) continue;", "            if (false) continue;", ["codec"], "padding blocks of a partial MCU are not stored"],
  ["jpeg-dummy-read", `${LIB}jpeg.mjs`, "            decodeBlock(reader, c.pred, c.hdc, c.hac, ctx.qtables.get(c.tq), block);", "            if (bx >= c.blocksW || by >= c.blocksH) continue;\n            decodeBlock(reader, c.pred, c.hdc, c.hac, ctx.qtables.get(c.tq), block);", ["codec"], "padding blocks are still read from the bitstream"],
  ["jpeg-idct-scale", `${LIB}jpeg.mjs`, "out[p + k] = acc[k] / 4 + 128;", "out[p + k] = acc[k] / 2 + 128;", ["codec"], "inverse DCT scale"],
  ["jpeg-restart-reset", `${LIB}jpeg.mjs`, "        for (const c of scan) c.pred.value = 0;", "        ;", ["codec"], "DC predictors reset at a restart marker"],
  ["jpeg-progressive", `${LIB}jpeg.mjs`, '  if (info.process === "progressive") throw new JpegError("progressive"', '  if (false) throw new JpegError("progressive"', ["codec"], "progressive files are refused, not mis-decoded"],
  ["jpeg-exhausted", `${LIB}jpeg.mjs`, "  if (reader.exhaustedMcu !== null && reader.exhaustedMcu < total - 1) {", "  if (reader.exhaustedMcu !== null && reader.exhaustedMcu < total - 9999) {", ["codec"], "entropy data that stops early"],
  // ---- image utilities ---------------------------------------------------------------------------
  ["image-grey-offset", `${LIB}image.mjs`, "b = grey ? 0 : Cb[i / 3] - 128", "b = grey ? 128 : Cb[i / 3] - 128", ["codec"], "grey JPEG colour conversion"],
  ["image-forced-step", `${LIB}image.mjs`, "  const scale = forced || srcLen / dstLen;", "  const scale = srcLen / dstLen;", ["codec"], "chroma step follows the sampling ratio"],
  ["image-step-inverted", `${LIB}image.mjs`, "lw, lh, plane.hFactor / hmax, plane.vFactor / vmax)", "lw, lh, hmax / plane.hFactor, vmax / plane.vFactor)", ["codec"], "the step is plane over max, not the reverse"],
  ["image-green-coeff", `${LIB}image.mjs`, "0.714136 * r);", "0.764136 * r);", ["codec"], "YCbCr to RGB coefficient"],
  ["image-png-up-filter", `${LIB}image.mjs`, "    raw[y * (stride + 1)] = 2;", "    raw[y * (stride + 1)] = 0;", ["codec"], "PNG rows are written with the Up filter flag"],
  ["image-interlace-gate", `${LIB}image.mjs`, '  if (buf[28] !== 0) throw new ImageError("interlaced"', '  if (buf[28] === 9) throw new ImageError("interlaced"', ["codec"], "Adam7 PNG is refused"],
  ["image-png-size", `${LIB}image.mjs`, "  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);", "  const width = buf.readUInt32BE(20), height = buf.readUInt32BE(16);", ["codec"], "PNG width and height"],
  ["image-label-or", `${LIB}image.mjs`, "const found = contrast >= (mask.contrastMin ?? 25) && best.score >= (mask.scoreMin ?? 1);", "const found = contrast >= (mask.contrastMin ?? 25) || best.score >= (mask.scoreMin ?? 1);", ["codec"], "the visible label needs brightness and edges"],
  ["image-paeth", `${LIB}image.mjs`, "      v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;", "      v += pa <= pb && pa <= pc ? b : pb <= pc ? b : c;", ["codec"], "Paeth predictor"],
  ["image-crc", `${LIB}image.mjs`, "  return (c ^ 0xffffffff) >>> 0;", "  return c >>> 0;", ["codec"], "CRC-32 final inversion"],
  ["image-exposure-mean", `${LIB}image.mjs`, "  return { mean: +mean.toFixed(1), std:", "  return { mean: +(mean * 0.9).toFixed(1), std:", ["check"], "exposure mean"],
  ["asset-label-threshold", `${ASSETS}label-mask.json`, '"contrastMin": 25,', '"contrastMin": 0,', ["codec", "check"], "calibrated brightness difference of the label"],
  // ---- image check -------------------------------------------------------------------------------
  ["check-std-min", `${LIB}check.mjs`, "stdMin: 20 }", "stdMin: 0 }", ["check"], "blank pictures"],
  ["check-mean-min", `${LIB}check.mjs`, "meanMin: 35,", "meanMin: 33,", ["check"], "under-exposure limit"],
  ["check-mean-max", `${LIB}check.mjs`, "meanMax: 215,", "meanMax: 218,", ["check"], "over-exposure limit"],
  ["check-ratio-tolerance", `${LIB}check.mjs`, "ratioTolerance: 0.025,", "ratioTolerance: 0.05,", ["check"], "aspect tolerance"],
  ["check-short-side", `${LIB}check.mjs`, "minShortSide: 900,", "minShortSide: 100,", ["check"], "resolution floor"],
  ["check-cover-width", `${LIB}check.mjs`, "minCoverWidth: 1800,", "minCoverWidth: 100,", ["check"], "cover width floor"],
  ["check-unlabelled", `${LIB}check.mjs`, 'if (!meta.present && !vis.found) add("unlabelled", "fail"', 'if (false) add("unlabelled", "fail"', ["check"], "a picture with no label at all"],
  ["check-implicit-warn", `${LIB}check.mjs`, 'add("implicit-label", meta.present ? "pass" : "warn",', 'add("implicit-label", meta.present ? "pass" : "fail",', ["check"], "missing metadata label is a warning"],
  ["check-explicit-warn", `${LIB}check.mjs`, 'add("explicit-label", vis.found ? "pass" : "warn",', 'add("explicit-label", true ? "pass" : "warn",', ["check"], "missing visible label is a warning"],
  ["check-approved-review", `${LIB}check.mjs`, 'entry.review?.verdict === "pass";', 'entry.review?.verdict !== "fail";', ["check"], "approval needs a passed review"],
  ["check-approved-status", `${LIB}check.mjs`, '["pass", "warn"].includes(entry.check?.status)', '["pass", "warn", "fail"].includes(entry.check?.status)', ["check"], "approval needs a non-failing check"],
  ["check-approved-dropped", `${LIB}check.mjs`, "entry.dropped !== true &&", "true &&", ["check"], "a dropped shot is never approved"],
  ["check-soft-decode", `${LIB}check.mjs`, 'const soft = ["progressive", "process", "precision", "depth", "interlaced", "colortype", "undecodable"].includes(error.code);', "const soft = false;", ["check"], "valid but unsupported codings are a warning"],
  ["check-early-format", `${LIB}check.mjs`, '  if (!["jpeg", "png"].includes(info.format)) {', '  if (!["jpeg", "png", "webp", "gif", "unknown"].includes(info.format)) {', ["check"], "unsupported formats are refused before decoding"],
  // ---- guard -------------------------------------------------------------------------------------
  ["guard-age-min", `${LIB}guard.mjs`, "const AGE_MIN = 25, AGE_MAX = 40;", "const AGE_MIN = 18, AGE_MAX = 40;", ["guard"], "youngest allowed age"],
  ["guard-strict-summary", `${LIB}guard.mjs`, 'const strict = (part === "title" || part === "summary") && hit.rule === "ggf-9";', 'const strict = (part === "title") && hit.rule === "ggf-9";', ["guard"], "absolute terms are errors in summaries"],
  ["guard-adult", `${LIB}guard.mjs`, '    if (!raw.includes("成年")) fail("adult-missing"', '    if (false) fail("adult-missing"', ["guard"], "the adult clause"],
  ["guard-lower-term", `${LIB}guard.mjs`, "  const term = raw.toLowerCase();", "  const term = raw;", ["guard"], "terms are folded like the haystack"],
  ["guard-allowlist", `${LIB}guard.mjs`, '  for (const phrase of allow) out = out.split(phrase).join("\\u25a1".repeat(phrase.length));', "  ;", ["guard"], "allowlisted compounds are masked"],
  ["guard-cjk-gap", `${LIB}guard.mjs`, String.raw`[\s\u00b7\u2022\u2013\u2014_~*\-]+`, String.raw`[\u00b7\u2022\u2013\u2014_~*\-]+`, ["guard"], "separators inside a term"],
  ["guard-zero-width", `${LIB}guard.mjs`, '    .replace(ZERO_WIDTH, "")', "", ["guard"], "zero-width characters"],
  ["guard-body-floor", `${LIB}guard.mjs`, '  if (part === "body" && chars < 200)', '  if (part === "body" && chars < 199)', ["guard"], "body length floor"],
  ["guard-title-short", `${LIB}guard.mjs`, 'chars < 4 || chars > 64))', 'chars < 3 || chars > 64))', ["guard"], "shortest title"],
  ["guard-title-long", `${LIB}guard.mjs`, 'chars < 4 || chars > 64))', 'chars < 4 || chars > 65))', ["guard"], "longest title"],
  ["guard-summary-long", `${LIB}guard.mjs`, '  if (part === "summary" && chars > 120)', '  if (part === "summary" && chars > 121)', ["guard"], "longest summary"],
  ["guard-fictional", `${LIB}guard.mjs`, "  if (persona.fictional !== true) fail(", "  if (persona.fictional !== false) fail(", ["guard"], "the persona must be fictional"],
  ["guard-reference", `${LIB}guard.mjs`, "    if (!byPipeline && !consented) fail(", "    if (!byPipeline && !consented && false) fail(", ["guard"], "the reference face must be traceable"],
  ["guard-body-closeup", `${LIB}guard.mjs`, '  if (BODY_CLOSEUP.test(hay)) fail("body-closeup"', '  if (false) fail("body-closeup"', ["guard"], "body-part close-ups"],
  ["guard-age-range", `${LIB}guard.mjs`, '    if (age < AGE_MIN || age > AGE_MAX) fail("age-range"', '    if (age < AGE_MIN - 10 || age > AGE_MAX) fail("age-range"', ["guard"], "age range of the prompt"],
  ["guard-ascii-boundary", `${LIB}guard.mjs`, "return new RegExp(`(^|[^a-z0-9])${escapeRe(term)}([^a-z0-9]|$)`).test(hay);", "return hay.includes(term);", ["guard"], "Latin terms match whole words"],
  ["guard-ratio-mismatch", `${LIB}guard.mjs`, 'else if (ratio && m[2] !== ratio) fail("ratio-mismatch"', 'else if (false) fail("ratio-mismatch"', ["guard"], "the ratio phrase must match the plan"],
  ["guard-required-phrases", `${LIB}guard.mjs`, "      if (!group.some((phrase) => raw.includes(phrase))) fail(", "      if (false) fail(", ["guard"], "person prompts need the coverage and pose clauses"],
  ["guard-clause-alternative", `${LIB}guard.mjs`, '  ["着装整齐端庄", "衣着完整合体"],', '  ["着装整齐端庄"],', ["guard", "content"], "the street wording satisfies the coverage clause"],
  ["guard-profile-blocks", `${LIB}guard.mjs`, "const block = [...LEXICON.prompt.block, ...(profile === \"modest\" ? LEXICON.prompt.modestBlock : [])];", "const block = [...LEXICON.prompt.block, ...(profile === \"street\" ? LEXICON.prompt.modestBlock : [])];", ["guard"], "only the modest profile refuses a bare back or waist"],
  ["guard-profile-cautions", `${LIB}guard.mjs`, "? [...LEXICON.prompt.caution, ...LEXICON.prompt.modestCaution] : LEXICON.prompt.caution)", "? LEXICON.prompt.caution : [...LEXICON.prompt.caution, ...LEXICON.prompt.modestCaution])", ["guard"], "only the modest profile cautions about fitted cuts and night scenes"],
  ["guard-caution-not-error", `${LIB}guard.mjs`, "    .filter(([term]) => !block.some(([blocked]) => blocked === term));", "    ;", ["guard"], "a term that is an error is not also a warning"],
  ["guard-default-profile", `${LIB}guard.mjs`, "  const value = profile ?? DEFAULT_PROFILE;", '  const value = profile ?? "modest";', ["guard", "cli"], "no profile given means street"],
  ["guard-title-length", `${LIB}guard.mjs`, "export const TITLE_LENGTH_MAX = 30;", "export const TITLE_LENGTH_MAX = 31;", ["guard"], "the feed cuts a title longer than thirty characters"],
  ["guard-title-vague", `${LIB}guard.mjs`, '  if (part === "title" && !TITLE_SPECIFICS.test(raw)) warnings.push(', "  if (false) warnings.push(", ["guard"], "a title with nothing concrete is flagged"],
  ["guard-disclosure", `${LIB}guard.mjs`, "return /ai\\s*生成|人工智能生成/.test(normalize(text));", "return false;", ["guard"], "AI disclosure detection"],
  ["asset-rule-text", `${ASSETS}lexicon.json`, '"wx-3.27": "3.27：不得利用 AI', '"wx-3.27": "3.27：利用 AI', ["content"], "rule wording is stored verbatim"],
  ["asset-age-term", `${ASSETS}lexicon.json`, '["未成年", "stzl-7-8"]', '["未成人", "stzl-7-8"]', ["guard"], "the minor-related block list"],
  // ---- shots -------------------------------------------------------------------------------------
  ["shots-safety-tail", `${LIB}shots.mjs`, 'tail: "衣着完整合体，面料不透明；姿态舒展自然；无品牌标识，无文字，无水印。",', 'tail: "衣着完整合体，面料不透明；姿态舒展自然；无文字，无水印。",', ["content", "cli"], "the street safety tail"],
  ["shots-modest-tail", `${LIB}shots.mjs`, 'tail: "着装整齐端庄，衣物不透光；姿态自然得体；无品牌标识，无文字，无水印。",', 'tail: "着装整齐端庄，衣物不透光；姿态自然得体；无品牌标识，无水印。",', ["content"], "the modest safety tail"],
  ["shots-kinds-for", `${LIB}shots.mjs`, "export const kindsFor = (profile) => (profile === \"street\" ? STREET_KINDS : MODEST_KINDS);", "export const kindsFor = (profile) => (profile === \"modest\" ? STREET_KINDS : MODEST_KINDS);", ["content", "cli"], "each profile uses its own shot table"],
  ["shots-default-profile", `${LIB}shots.mjs`, "reinforce = {}, profile = DEFAULT_PROFILE, variants = {} } = {}) {", 'reinforce = {}, profile = "modest", variants = {} } = {}) {', ["content", "cli"], "plans default to the street profile"],
  ["shots-figure", `${LIB}shots.mjs`, '  if (profile === "street") return `${base}${FIGURE}，', '  if (profile === "modest") return `${base}${FIGURE}，', ["content"], "only street prompts describe model proportions"],
  ["shots-waist-camera", `${LIB}shots.mjs`, 'const WAIST_LEVEL = "50mm 定焦镜头，f/2.8，相机位于人物腰部的高度、水平视角，";', 'const WAIST_LEVEL = "50mm 定焦镜头，f/2.8，相机与人物眼睛同高、平视视角，";', ["content"], "full-body street shots are taken from waist height"],
  ["shots-cover-framing-street", `${LIB}shots.mjs`, "人物位于画面正中的三分之一区域内，脸部清晰、位于画面上半部", "人物位于画面右侧三分之一区域内，脸部清晰、位于画面上半部", ["content"], "the street cover keeps the model in the middle third"],
  ["shots-sit-backdrop", `${LIB}shots.mjs`, '    framing: "竖构图 3:4 画幅。膝盖以上的半身构图，人物坐在窗边的椅子或台阶上，上身挺直，人物居中。",\n    poses: [\n      ["端坐，双腿并拢向一侧斜放，双手捧着一只咖啡杯", "看向镜头，笑容温柔"],\n      ["端坐，双腿并拢，双手放在膝上", "嘴角带笑，神情放松"],\n      ["侧身端坐，一手扶着椅背", "目光看向镜头，笑容轻松"],\n    ],', '    where: "main",\n    framing: "竖构图 3:4 画幅。膝盖以上的半身构图，人物坐在窗边的椅子或台阶上，上身挺直，人物居中。",\n    poses: [\n      ["端坐，双腿并拢向一侧斜放，双手捧着一只咖啡杯", "看向镜头，笑容温柔"],\n      ["端坐，双腿并拢，双手放在膝上", "嘴角带笑，神情放松"],\n      ["侧身端坐，一手扶着椅背", "目光看向镜头，笑容轻松"],\n    ],', ["content"], "the seated shot uses the alternate backdrop"],
  ["shots-full-set", `${LIB}shots.mjs`, '  full: ["cover", "square", "hero", "walk", "half", "back", "sit", "detail"],', '  full: ["cover", "square", "hero", "walk", "half", "sit", "detail"],', ["content", "cli"], "the full set"],
  ["shots-variant-hash", `${LIB}shots.mjs`, "  return hash(`${issueId}|${kindId}`) % (kind?.poses?.length || 1);", "  return hash(`${issueId}`) % (kind?.poses?.length || 1);", ["content"], "each shot kind starts from its own pose"],
  ["shots-variant-pose", `${LIB}shots.mjs`, "      profile, variant, poseIndex: variant % (kind.poses?.length || 1), poses: kind.poses?.length || 0,", "      profile, variant, poseIndex: variant, poses: kind.poses?.length || 0,", ["content"], "the pose index wraps around the poses on offer"],
  ["shots-pose-select", `${LIB}shots.mjs`, "  const [pose, expression] = kind.poses[variant % kind.poses.length];", "  const [pose, expression] = kind.poses[variant % (kind.poses.length + 1)];", ["content"], "the prompt carries the selected pose"],
  ["shots-street-coverage", `${LIB}shots.mjs`, '  coverage: "衣物穿着完整服帖，领口平整，裙摆或裤脚盖过大腿中部，衣着没有任何移位。",', '  coverage: "衣物穿着完整服帖，领口平整，裙长及膝以下，衣着没有任何移位。",', ["content", "cli"], "street retries reinforce the written-rule line, not the modest one"],
  ["shots-lock-detail", `${LIB}shots.mjs`, "useReference: identityLock && kind.person, sceneId:", "useReference: identityLock, sceneId:", ["content", "cli"], "the still life does not take the identity lock"],
  ["shots-kinds", `${LIB}shots.mjs`, "  const list = kinds && kinds.length ? kinds : SHOT_SETS[set];", "  const list = kinds || SHOT_SETS[set];", ["content"], "an empty kinds list falls back to the set"],
  ["shots-ratio-table", `${LIB}shots.mjs`, 'export const RATIOS = { "3:4": 3 / 4,', 'export const RATIOS = { "3:4": 4 / 3,', ["check", "content"], "planned ratios"],
  ["shots-cover-framing", `${LIB}shots.mjs`, "人物整体位于画面正中的三分之一区域内，脸部略高于画面中线", "人物位于画面右侧，脸部略高于画面中线", ["content"], "the cover keeps the model in the middle third"],
  ["shots-lite", `${LIB}shots.mjs`, '  lite: ["cover", "square", "hero", "detail"],', '  lite: ["cover", "hero", "detail"],', ["content"], "lite set"],
  ["shots-alt-scene", `${LIB}shots.mjs`, '    const backdrop = kind.where === "alt" ? alt : brief.scene;', "    const backdrop = brief.scene;", ["content"], "square and half use the alternate backdrop"],
  ["shots-person-trigger", `${LIB}guard.mjs`, "if (/(模特|女性|女人|女士|model|woman|lady)/.test(raw)) {", "if (false) {", ["guard", "content"], "person clauses apply to person prompts"],
  ["shots-reference-plain", `${LIB}shots.mjs`, "她穿白色圆领针织衫与浅灰色直筒长裤；", "她穿丝绒晚礼服；", ["content"], "the reference portrait is a plain top"],
  // ---- topics ------------------------------------------------------------------------------------
  ["topics-recency", `${LIB}topics.mjs`, "    if (recent.age <= 14) add(-70,", "    if (recent.age <= 14) add(-7,", ["content"], "a look used within two weeks"],
  ["topics-season", `${LIB}topics.mjs`, "  else return null;", '  else add(0, "不应季");', ["content"], "out-of-season looks are not candidates"],
  ["topics-festival-angle", `${LIB}topics.mjs`, '  if (angle.when === "festival" && ctx.active && named && tagsMatch(look, ctx.active)) return 8;', "  if (angle.when === \"festival\" && ctx.active && named && tagsMatch(look, ctx.active)) return 0;", ["content"], "festival angle bonus"],
  ["topics-festival-named", `${LIB}topics.mjs`, "  const named = !(angle.only || []).length || angle.only.includes(ctx.active?.id);", "  const named = true;", ["content"], "a festival angle narrowed with `only` scores only with the events it names"],
  ["topics-yearend-angle", `${LIB}topics.mjs`, '|| (angle.when === "weekend" && ctx.isWeekend) || angle.when === "yearend") return 6;', '|| (angle.when === "weekend" && ctx.isWeekend)) return 6;', ["content"], "the year-end angle scores inside its window"],
  ["topics-yearend-window", `${LIB}topics.mjs`, '    case "yearend": return /^\\d{4}-12-/.test(ctx.date) || /^\\d{4}-01-(0\\d|1\\d|20)$/.test(ctx.date);', '    case "yearend": return /^\\d{4}-12-/.test(ctx.date) || /^\\d{4}-01-/.test(ctx.date);', ["content"], "the year-end angle ends on the twentieth of January"],
  ["topics-angle-only", `${LIB}topics.mjs`, "      return !(angle.only || []).length || angle.only.includes(ctx.active.id);", "      return true;", ["content"], "the family-visiting angle fires with 春节 only"],
  ["topics-look-level", `${LIB}topics.mjs`, "    if (!usable(look)) continue;\n    const scored = scoreLook(look, ctx, history, opts);", "    const scored = scoreLook(look, ctx, history, opts);", ["content"], "street-level looks are not ranked in the modest profile"],
  ["topics-scene-level", `${LIB}topics.mjs`, "      if (!scene.seasons.includes(ctx.season) || !usable(scene)) continue;", "      if (!scene.seasons.includes(ctx.season)) continue;", ["content"], "street-level backdrops are not ranked in the modest profile"],
  ["topics-profile-default", `${LIB}topics.mjs`, '  const street = (profile ?? DEFAULT_PROFILE) === "street";', '  const street = (profile ?? DEFAULT_PROFILE) === "modest";', ["content"], "which profile sees street-level content"],
  ["topics-pop", `${LIB}topics.mjs`, "  if (scene.pop) points += 4;", "  if (scene.pop) points += 0;", ["content"], "a high-contrast backdrop scores extra"],
  ["topics-alternates-level", `${LIB}topics.mjs`, ".filter((s) => s.seasons.includes(ctx.season) && usable(s) && s.id !== scene.id)", ".filter((s) => s.seasons.includes(ctx.season) && s.id !== scene.id)", ["content"], "alternate backdrops follow the profile too"],
  ["topics-brief-profile", `${LIB}topics.mjs`, "    profile: opts.profile ?? DEFAULT_PROFILE,", '    profile: "modest",', ["content"], "the brief records its profile"],
  ["topics-last-penalty", `${LIB}topics.mjs`, "        if (last) {", "        if (last && false) {", ["content"], "repeating the previous issue's scene, angle, palette or style"],
  ["topics-jitter", `${LIB}topics.mjs`, "      score: pick.points + row.jitter,", "      score: pick.points,", ["content"], "the jitter is part of the score and the reasons"],
  ["topics-id-tag", `${LIB}topics.mjs`, "event.tags.includes(tag) || tag === event.id);", "event.tags.includes(tag));", ["content"], "a tag may be the event's own id"],
  ["topics-season-tag", `${LIB}topics.mjs`, "[...(look.tags || []), look.season]);", "look.tags || []);", ["content"], "a look's season counts as a tag"],
  ["topics-appeal", `${LIB}topics.mjs`, "  add(look.appeal * 10, `编辑吸引力 ${look.appeal}/5`);", "  add(look.appeal * 5, `编辑吸引力 ${look.appeal}/5`);", ["content"], "appeal is ten points a step"],
  ["topics-all-season", `${LIB}topics.mjs`, '  if (look.season === "all") add(18, "四季皆宜");', '  if (look.season === "all") add(0, "四季皆宜");', ["content"], "all-season looks get a smaller seasonal score"],
  ["topics-south-cold", `${LIB}topics.mjs`, 'add(-18, "南方冬季对厚外套需求低");', 'add(0, "南方冬季对厚外套需求低");', ["content"], "heavy coats on a southern winter"],
  ["topics-climate", `${LIB}topics.mjs`, 'opts.climate === "south" && ctx.season === "winter" && look.temp === "cold")', 'opts.climate === "south" && ctx.season === "winter" && look.temp === "cool")', ["content"], "which thickness the southern-winter penalty hits"],
  ["topics-scene-diversity", `${LIB}topics.mjs`, "    const pick = row.combos.find((c) => !usedScenes.has(c.scene.id)) || row.combos[0];", "    const pick = row.combos[0];", ["content"], "a shortlist does not repeat a backdrop"],
  ["topics-reason-sign", `${LIB}topics.mjs`, "  for (const part of parts) reasons.push(`${signed(part.points)}　${part.reason}`);", "  for (const part of parts) reasons.push(`+${part.points}　${part.reason}`);", ["content"], "penalties are shown with their sign"],
  // ---- calendar ----------------------------------------------------------------------------------
  ["calendar-nth-weekday", `${LIB}calendar.mjs`, "  d.setUTCDate(d.getUTCDate() + 7 * (n - 1));", "  d.setUTCDate(d.getUTCDate() + 7 * n);", ["content"], "nth weekday of a month"],
  ["calendar-season", `${LIB}calendar.mjs`, '  if (month === 12 || month <= 2) return "winter";', '  if (month <= 2) return "winter";', ["content"], "December is winter"],
  ["calendar-lunar-day", `${LIB}calendar.mjs`, 'push(def, addDays(parseDate(first), day - 1), "festival");', 'push(def, addDays(parseDate(first), day), "festival");', ["content"], "lunar festival day"],
  ["calendar-lead-window", `${LIB}calendar.mjs`, "    if (until >= 0 && until <= Math.min(lookahead, event.lead)) {", "    if (until >= 0 && until <= Math.min(lookahead, event.lead + 1)) {", ["content"], "a hook is active inside its lead window only"],
  ["calendar-today", `${LIB}calendar.mjs`, "    if (until === 0) ctx.today.push({ ...event, daysUntil: 0, phase: \"today\" });", "    if (until === 1) ctx.today.push({ ...event, daysUntil: 0, phase: \"today\" });", ["content"], "events on the day itself"],
  ["calendar-two-lunar-years", `${LIB}calendar.mjs`, "      for (const lunarYear of [year - 1, year]) {", "      for (const lunarYear of [year]) {", ["content"], "January lunar festivals come from the previous lunar year"],
  ["calendar-active-today", `${LIB}calendar.mjs`, '  const festival = ctx.today.find((e) => e.kind === "festival") || ctx.upcoming.find((e) => e.kind === "festival");', '  const festival = ctx.upcoming.find((e) => e.kind === "festival");', ["content"], "the festival on the day itself is the active one"],
  // ---- store -------------------------------------------------------------------------------------
  ["store-atomic", `${LIB}store.mjs`, '  writeFileSync(tmp, JSON.stringify(data, null, 1) + "\\n");\n  replaceFile(tmp, file);', '  writeFileSync(tmp, JSON.stringify(data, null, 1) + "\\n");', ["cli", "store"], "JSON files are written atomically"],
  ["store-text-atomic", `${LIB}store.mjs`, '  writeFileSync(tmp, text.endsWith("\\n") ? text : text + "\\n");\n  replaceFile(tmp, file);', '  writeFileSync(tmp, text);', ["store"], "text files are written whole, with their newline"],
  ["store-issue-id", `${LIB}store.mjs`, '  if (!/^\\d{4}-\\d{2}-\\d{2}-[a-z0-9-]{1,24}$/.test(String(issueId ?? ""))) {', "  if (false) {", ["store"], "issue ids are validated"],
  ["store-exit-codes", `${LIB}store.mjs`, "export const EXIT = { ok: 0, unexpected: 1, usage: 2, gate: 3 };", "export const EXIT = { ok: 0, unexpected: 1, usage: 0, gate: 3 };", ["cli"], "usage errors exit with 2"],
  ["store-workspace", `${LIB}store.mjs`, "resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd())", 'resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd(), "x")', ["cli", "store"], "the workspace root"],
  ["store-newline", `${LIB}store.mjs`, 'writeFileSync(tmp, text.endsWith("\\n") ? text : text + "\\n");', "writeFileSync(tmp, text);", ["store"], "text files end with a newline"],
  ["store-hash", `${LIB}store.mjs`, 'createHash("sha256")', 'createHash("sha1")', ["store"], "content hashes are SHA-256"],
  ["store-list-filter", `${LIB}store.mjs`, "/^\\d{4}-\\d{2}-\\d{2}-[a-z0-9-]+$/.test(name) && existsSync(join(studio, name, \"issue.json\"))", "/^[a-z0-9-]+$/.test(name)", ["store"], "only dated folders with a state file are issues"],
  ["store-exit-gate", `${LIB}store.mjs`, "usage: 2, gate: 3 };", "usage: 2, gate: 2 };", ["cli"], "a refused gate exits with 3"],
  ["store-json-error", `${LIB}store.mjs`, "    throw new InputError(`${file} 不是合法的 JSON：${error.message}`);", "    throw error;", ["store"], "a broken JSON file is a usage error, not a crash"],
  // ---- commands ----------------------------------------------------------------------------------
  ["cli-required-gate", `${LIB}issue.mjs`, "for (const shot of shots.filter((s) => s.required)) if (!isApproved(shot)) problems.push(", "for (const shot of []) if (!isApproved(shot)) problems.push(", ["cli"], "cover and full body are required"],
  ["cli-three-pictures", `${LIB}issue.mjs`, "  if (approved.length < 3) problems.push(", "  if (approved.length < 2) problems.push(", ["cli"], "at least three approved pictures"],
  ["cli-sha-guard", `${LIB}issue.mjs`, "    if (sha256(readFileSync(image.source)) !== image.sha256) problems.push(", "    if (false) problems.push(", ["cli"], "a picture changed after its check"],
  ["cli-disclosure", `${LIB}issue.mjs`, "  if (!hasDisclosure(body)) body +=", "  if (false) body +=", ["cli"], "the AI disclosure is added"],
  ["cli-history", `${LIB}issue.mjs`, 'appendJsonl(join(studio, "history.jsonl"), {', 'appendJsonl(join(studio, "history-x.jsonl"), {', ["cli"], "finished issues are recorded"],
  ["cli-attempts-dedupe", `${LIB}issue.mjs`, "  else if (result.sha256 && !shot.attempts.some((a) => a.sha256 === result.sha256)) shot.attempts.push(attempt);", "  else if (result.sha256) shot.attempts.push(attempt);", ["cli"], "the same picture is one attempt"],
  ["cli-max-attempts", `${LIB}issue.mjs`, "export const MAX_ATTEMPTS = 3;", "export const MAX_ATTEMPTS = 4;", ["cli"], "three generations per shot"],
  ["cli-drop-condition", `${LIB}issue.mjs`, "  if (shot.attempts.length >= MAX_ATTEMPTS) {", "  if (shot.attempts.length > MAX_ATTEMPTS) {", ["cli"], "a shot is dropped after the third failed review"],
  ["cli-reinforce", `${LIB}issue.mjs`, "    reinforce: shot.reinforce,\n    profile,", "    reinforce: [],\n    profile,", ["cli"], "the retry prompt carries the reinforcement"],
  ["cli-rebuild-profile", `${LIB}issue.mjs`, "    reinforce: shot.reinforce,\n    profile,\n    variant: shot.variant,", "    reinforce: shot.reinforce,\n    profile: \"street\",\n    variant: shot.variant,", ["cli"], "a retry is rebuilt in the issue's profile"],
  ["cli-old-issue-profile", `${LIB}issue.mjs`, 'const profileOf = (issue) => issue.profile || "modest";', 'const profileOf = (issue) => issue.profile || "street";', ["cli"], "an issue without a profile was planned with the modest margins"],
  ["cli-pick-profile", `${LIB}issue.mjs`, "seed: args.seed, profile });", "seed: args.seed });", ["cli"], "the pick ranks in the chosen profile"],
  ["cli-issue-profile", `${LIB}issue.mjs`, 'profile, stage: "picked", createdAt: nowIso(), brief,', 'stage: "picked", createdAt: nowIso(), brief,', ["cli"], "the issue records the profile it was picked in"],
  ["cli-shots-profile", `${LIB}issue.mjs`, "  const profile = normalizeProfile(args.profile || profileOf(issue));", "  const profile = normalizeProfile(args.profile);", ["cli"], "a plan follows the pick's profile unless told otherwise"],
  ["cli-brief-profile-text", `${LIB}issue.mjs`, '  const street = brief.profile !== "modest";', '  const street = brief.profile === "modest";', ["cli"], "the brief's red lines follow the profile"],
  ["cli-appeal-min", `${LIB}issue.mjs`, "export const APPEAL_MIN = 4;", "export const APPEAL_MIN = 3;", ["cli"], "the appeal score below which a cover is flagged"],
  ["cli-scored-shots", `${LIB}issue.mjs`, 'const SCORED_SHOTS = new Set(["cover", "hero"]);', 'const SCORED_SHOTS = new Set(["hero"]);', ["cli"], "the cover and the full-body picture carry an appeal score"],
  ["cli-appeal-range", `${LIB}issue.mjs`, "  if (appeal !== null && (!Number.isInteger(appeal) || appeal < 1 || appeal > 5)) throw new InputError(", "  if (appeal !== null && (!Number.isInteger(appeal) || appeal < 1 || appeal > 6)) throw new InputError(", ["cli"], "the appeal score is 1 to 5"],
  ["cli-appeal-kept", `${LIB}issue.mjs`, '    const kept = appeal ?? (shot.review?.verdict === "pass" && !shot.review.superseded ? shot.review.appeal : null);', "    const kept = appeal;", ["cli"], "re-reviewing a picture keeps its score"],
  ["cli-vary-window", `${LIB}issue.mjs`, "    if (args.vary && shot.attempts.length < MAX_ATTEMPTS) {", "    if (args.vary && shot.attempts.length <= MAX_ATTEMPTS) {", ["cli"], "a pose change spends an attempt, so none is left after the third"],
  ["cli-vary-step", `${LIB}issue.mjs`, "      shot.variant = (shot.variant ?? 0) + 1;", "      shot.variant = 0;", ["cli"], "a pose change moves to the next pose"],
  ["cli-vary-superseded", `${LIB}issue.mjs`, "      shot.review = { verdict, note, appeal, at: nowIso(), attempt: shot.attempts.length, superseded: true };", "      shot.review = { verdict, note, appeal, at: nowIso(), attempt: shot.attempts.length, superseded: false };", ["cli"], "the set-aside picture is marked as superseded"],
  ["cli-vary-reset", `${LIB}issue.mjs`, "      shot.check = null;\n      shot.varied", "      shot.varied", ["cli"], "a pose change withdraws the earlier check"],
  ["cli-guard-profile", `${LIB}issue.mjs`, "    const result = checkPrompt(text, { ratio: args.ratio || undefined, profile });", "    const result = checkPrompt(text, { ratio: args.ratio || undefined });", ["cli"], "guard --prompt follows --profile"],
  ["cli-square-crop", `${LIB}issue.mjs`, "  const x0 = Math.floor((width - size) / 2), y0 = Math.floor((height - size) / 2);", "  const x0 = 0, y0 = Math.floor((height - size) / 2);", ["cli"], "the square preview is the centre of the wide one"],
  ["cli-report-profile", `${LIB}issue.mjs`, "插件版本：${VERSION}　档位：${PROFILE_NAMES[profile]}", "插件版本：${VERSION}　档位：街拍档", ["cli"], "the report names the profile"],
  ["cli-history-profile", `${LIB}issue.mjs`, "    date: issue.date, finishedAt: issue.finishedAt, issueId: issue.issueId, title, profile,", "    date: issue.date, finishedAt: issue.finishedAt, issueId: issue.issueId, title,", ["cli"], "history records the profile"],
  ["cli-checklist-profile", `${LIB}issue.mjs`, "checklist(cover ? `images/${cover.name}` : null, profile));", "checklist(cover ? `images/${cover.name}` : null, \"street\"));", ["cli"], "the checklist follows the profile"],
  ["cli-weak-report", `${LIB}issue.mjs`, "  const weak = shots.filter((shot) => isApproved(shot) && SCORED_SHOTS.has(shot.id) && (appealOf(shot) ?? 0) < APPEAL_MIN)", "  const weak = shots.filter((shot) => isApproved(shot) && false)", ["cli"], "finish reports pictures that scored low or not at all"],
  ["cli-superseded-score", `${LIB}issue.mjs`, "const appealOf = (shot) => (shot?.review && !shot.review.superseded ? shot.review.appeal ?? null : null);", "const appealOf = (shot) => (shot?.review ? shot.review.appeal ?? null : null);", ["cli"], "a superseded picture lends no score to its shot"],
  ["cli-review-reset", `${LIB}issue.mjs`, "  shot.review = null;\n  saveIssue(dir, issue);\n  const out = {\n    command: \"check\"", "  saveIssue(dir, issue);\n  const out = {\n    command: \"check\"", ["cli"], "a new check withdraws the earlier review"],
  ["cli-invocation", `${LIB}issue.mjs`, "  if (!userPhoto && !args.invocation) throw new InputError(", "  if (false) throw new InputError(", ["cli"], "a generated reference needs its invocation id"],
  ["cli-consent", `${LIB}issue.mjs`, '  if (userPhoto && !["self", "written"].includes(args.consent)) throw new InputError(', "  if (false) throw new InputError(", ["cli"], "a user photo needs a consent statement"],
  ["cli-pick-exists", `${LIB}issue.mjs`, '  if (existsSync(join(dir, "issue.json")) && !args.force) {', "  if (existsSync(join(dir, \"issue.json\")) && false) {", ["cli"], "an issue is not picked twice"],
  ["cli-finish-done", `${LIB}issue.mjs`, '  if (issue.stage === "done" && !args.force) throw new InputError(', "  if (false) throw new InputError(", ["cli"], "a finished issue is frozen"],
  ["cli-plan-gate", `${LIB}issue.mjs`, '    throw new GateError("出图计划里的提示词未通过审核，不能生成", out);', "    return out;", ["cli"], "a plan with a refused prompt is not handed out"],
  ["cli-figure-order", `${LIB}issue.mjs`, "  const ordered = [...markerIds.map((id) => approved.find((shot) => shot.id === id)), ...approved.filter((shot) => !markerIds.includes(shot.id))];", "  const ordered = approved;", ["cli"], "figures follow the order of the draft"],
  ["cli-duplicate-marker", `${LIB}issue.mjs`, "    else if (markerIds.includes(marker[1])) problems.push(", "    else if (false) problems.push(", ["cli"], "a picture is placed once"],
  ["cli-caption-guard", `${LIB}issue.mjs`, 'checkCopy(caption, "title").errors', 'checkCopy(caption, "text").errors', ["cli"], "captions are checked like titles"],
  ["cli-gallery", `${LIB}issue.mjs`, "  if (rest.length) body +=", "  if (false) body +=", ["cli"], "unplaced pictures go under 本期图集"],
  ["cli-copy-problems", `${LIB}issue.mjs`, "  if (problems.length) throw new GateError(\"文案未通过审核\", { problems });", "", ["cli"], "copy problems are reported as copy problems"],
  ["cli-status-ready", `${LIB}issue.mjs`, "    && rows.some((row) => [\"cover\", \"square\"].includes(row.id) && row.approved)", "", ["cli"], "ready requires a cover"],
  ["cli-shots-frozen", `${LIB}issue.mjs`, '  if (issue.stage === "done") throw new InputError("这一期已经交付，不能再改出图计划。");', "", ["cli"], "the plan of a finished issue cannot change"],
  ["cli-published-all", `${LIB}issue.mjs`, "  const mine = rows.filter((row) => row.issueId === id);", "  const mine = rows.filter((row) => row.issueId === id).slice(0, 1);", ["cli"], "every history row of the issue is marked"],
  // ---- argument parsing -------------------------------------------------------------------------
  ["cli-unknown-flag", `${LIB}cli.mjs`, "    if (!def) throw new InputError(`未知的参数 --${name}`);", "    if (!def) { /* ignored */ }", ["cli"], "unknown flags are refused"],
  ["cli-positional", `${LIB}cli.mjs`, "  if (cleaned.length !== spec.positional) {", "  if (false) {", ["cli"], "the number of positional arguments"],
  ["cli-bool-inline", `${LIB}cli.mjs`, "      else throw new InputError(`--${name} 不带值`);", "      else value = true;", ["cli"], "boolean flags take no value"],
  ["cli-int", `${LIB}cli.mjs`, "      if (!/^-?\\d+$/.test(String(value))) throw new InputError(`--${name} 需要整数，收到「${value}」`);", "", ["cli"], "integer flags"],
  ["cli-choices", `${LIB}cli.mjs`, "    if (def.choices && (def.type !== \"string\" || value !== def.default) && !def.choices.includes(value)) {", "    if (false) {", ["cli"], "flag choices"],
  ["cli-missing-value", `${LIB}cli.mjs`, '      if (value === undefined || value.startsWith("--")) throw new InputError(`--${name} 需要一个值`);', '      if (value === undefined) throw new InputError(`--${name} 需要一个值`);', ["cli"], "a value that is really the next flag"],
  ["cli-unknown-command", `${LIB}cli.mjs`, "  if (!spec) throw new InputError(`没有命令「${name}」。可用：${Object.keys(SPECS).join(\"、\")}、persona。运行 help 查看用法。`);", "  if (!spec) return { ok: true, help: help() };", ["cli"], "unknown commands"],
  ["cli-profile-choices", `${LIB}cli.mjs`, "const profile = (defaultValue) => ({ ...str(defaultValue), choices: PROFILES,", 'const profile = (defaultValue) => ({ ...str(defaultValue), choices: ["street"],', ["cli"], "both profiles are accepted on the command line"],
  ["cli-pick-default-profile", `${LIB}cli.mjs`, "      profile: profile(\"street\"),", "      profile: profile(\"modest\"),", ["cli"], "pick defaults to the street profile"],
];

const TEST_FILES = { codec: "test/codec.test.mjs", guard: "test/guard.test.mjs", content: "test/content.test.mjs", check: "test/check.test.mjs", cli: "test/cli.test.mjs", docs: "test/docs.test.mjs", store: "test/store.test.mjs" };
const ROOT = resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const names = MUTATIONS.map((m) => m[0]);
if (new Set(names).size !== names.length) throw new Error("duplicate mutation names");

if (argv.includes("--list")) {
  for (const m of MUTATIONS) console.log(m[0].padEnd(28), m[4].join("+").padEnd(14), m[5]);
  console.log(`${MUTATIONS.length} mutations`);
  process.exit(0);
}

const count = (text, needle) => text.split(needle).length - 1;
const summary = (out) => ({
  pass: Number((out.match(/^# pass (\d+)/m) || [])[1] ?? 0),
  fail: Number((out.match(/^# fail (\d+)/m) || [])[1] ?? 0),
});

function runTests(cwd, tests, timeout) {
  // Absolute paths and the TAP reporter: `node --test test/x.mjs` is not found by Node 24,
  // and without a terminal the default reporter prints no "# pass" lines to count.
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...tests.map((t) => join(cwd, TEST_FILES[t]))], { cwd, encoding: "utf8", timeout, maxBuffer: 256 * 1024 * 1024 });
  const out = `${run.stdout || ""}\n${run.stderr || ""}`;
  return { status: run.status, signal: run.signal, ...summary(out), head: out.slice(0, 300) };
}

let selected = MUTATIONS;
const group = option("--group");
if (group) selected = selected.filter((m) => m[4][0] === group);
// `--uses` picks every mutation whose test list includes that group, wherever it stands in the list.
const uses = option("--uses");
if (uses) selected = selected.filter((m) => m[4].some((g) => uses.split(",").includes(g)));
const only = option("--only");
if (only) selected = selected.filter((m) => m[0] === only || m[0].startsWith(only));
const slice = option("--slice");
if (slice) {
  const [i, n] = slice.split("/").map(Number);
  selected = selected.filter((_, index) => index % n === i);
}

const scratch = mkdtempSync(join(tmpdir(), "ootd-mutate-"));
// A test process may still be releasing files: retry a few times, then give up quietly.
const remove = (dir) => {
  for (let i = 0; i < 30; i++) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      return;
    } catch {
      /* try again */
    }
  }
};
const baseline = new Map();
const results = [];
const started = Date.now();
try {
  for (const [name, file, find, replace, tests, why] of selected) {
    const work = mkdtempSync(join(tmpdir(), "ootd-mutate-run-"));
    const copy = join(work, "ootd-studio");
    let verdict = "";
    try {
      cpSync(ROOT, copy, { recursive: true });
      const key = tests.join("+");
      if (!argv.includes("--dry") && !baseline.has(key)) {
        const base = runTests(copy, tests, 900000);
        // A baseline that ran nothing would make every later verdict meaningless.
        if (base.status !== 0 || base.pass === 0) throw new Error(`the baseline run of ${key} did not pass in the scratch copy (status ${base.status}, ${base.pass} pass): ${base.head}`);
        baseline.set(key, base);
      }
      const target = join(copy, file);
      const text = readFileSync(target, "utf8");
      const needle = find;
      const occurrences = count(text, needle);
      if (occurrences !== 1) verdict = `INVALID (found ${occurrences})`;
      else {
        writeFileSync(target, text.replace(needle, () => replace));
        // Scripts must still parse; JSON assets must still parse as JSON.
        const syntax = file.endsWith(".json")
          ? { status: (() => { try { JSON.parse(readFileSync(target, "utf8")); return 0; } catch { return 1; } })() }
          : spawnSync(process.execPath, ["--check", target], { encoding: "utf8" });
        if (syntax.status !== 0) verdict = "INVALID (syntax)";
        else if (argv.includes("--dry")) verdict = "valid";
        else {
          const base = baseline.get(key);
          const run = runTests(copy, tests, 600000);
          if (run.status === null) verdict = `caught (hung: ${run.signal})`;
          else if (run.pass + run.fail < base.pass + base.fail) verdict = `INVALID (ran ${run.pass + run.fail} tests, baseline ${base.pass + base.fail})`;
          else verdict = run.status === 0 ? `MISSED (${run.pass} pass)` : `caught (${run.fail} failing)`;
        }
      }
    } catch (error) {
      verdict = `INVALID (error: ${error.message.slice(0, 80)})`;
    } finally {
      remove(work);
    }
    results.push({ name, verdict, why });
    console.log(`${name.padEnd(28)} ${verdict.padEnd(34)} ${why}`);
  }
} finally {
  remove(scratch);
}
const caught = results.filter((r) => r.verdict.startsWith("caught")).length;
const missed = results.filter((r) => r.verdict.startsWith("MISSED"));
const invalid = results.filter((r) => r.verdict.startsWith("INVALID"));
console.log(`\nmutations ${results.length} | caught ${caught} | missed ${missed.length} | invalid ${invalid.length} | ${Math.round((Date.now() - started) / 1000)} s`);
for (const r of [...missed, ...invalid]) console.log(`  ${r.verdict.startsWith("MISSED") ? "MISSED " : "INVALID"} ${r.name}: ${r.why} (${r.verdict})`);
process.exit(missed.length || invalid.length ? 1 : 0);
