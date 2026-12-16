// The commands behind ootd.mjs. Each returns a plain object that the CLI prints as JSON.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { SCENES } from "./assets.mjs";
import { calendarContext, describeEvent, iso, parseDate, today as todayDate } from "./calendar.mjs";
import { checkImage, isApproved } from "./check.mjs";
import { DEFAULT_PROFILE, DISCLOSURE, LEXICON, checkCopy, checkPersona, checkPrompt, hasDisclosure, normalizeProfile } from "./guard.mjs";
import { decodeImage, encodePng, imageInfo, renderRgb, sniffFormat } from "./image.mjs";
import { DEFAULT_PERSONA, PROFILE_NAMES, RATIOS, REINFORCEMENT_REASONS, REINFORCEMENTS, buildPrompt, buildShots, referencePrompt } from "./shots.mjs";
import { InputError, appendJsonl, assertIssueId, issueDir, listIssues, readJson, readJsonl, readText, sha256, studioDir, workspaceDir, writeJson, writeText } from "./store.mjs";
import { buildBrief, rankTopics } from "./topics.mjs";

export const MAX_ATTEMPTS = 3;
export const VERSION = "0.2.0";
// Below this the cover or the full-body picture should be regenerated in another pose.
export const APPEAL_MIN = 4;

// A gate refused: exit code 3, and the JSON says what has to be fixed.
export class GateError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "GateError";
    this.details = details;
  }
}

const nowIso = () => new Date().toISOString();
// Wall-clock time for people to read; the machine-readable fields keep the ISO form.
const nowStamp = () => new Date().toLocaleString("sv-SE").replace("T", " ");
const cell = (text) => String(text ?? "").replace(/\|/g, "／").replace(/\n/g, " ");
const EXTS = { jpeg: "jpg", png: "png" };
const ruleLine = (id) => (id.startsWith("wx-") ? `《微信公众平台运营规范》${LEXICON.rules[id]}` : LEXICON.rules[id]);

function nearestRatio(width, height) {
  return Object.entries(RATIOS).sort((a, b) => Math.abs(width / height / a[1] - 1) - Math.abs(width / height / b[1] - 1))[0][0];
}

function requirePersona(studio) {
  const persona = readJson(join(studio, "persona.json"), null);
  if (!persona) throw new InputError(`还没有人设卡（${join(studio, "persona.json")}）。先运行 persona init。`);
  return persona;
}

function latestIssue(studio) {
  const ids = listIssues(studio);
  return ids.length ? ids[ids.length - 1] : null;
}

// The issue to work on: --issue, otherwise the newest one.
function loadIssue(args) {
  const studio = studioDir(args.studio);
  const id = args.issue || latestIssue(studio);
  if (!id) throw new InputError("还没有任何一期。先运行 pick。");
  assertIssueId(id);
  const dir = issueDir(studio, id);
  const issue = readJson(join(dir, "issue.json"), null);
  if (!issue) throw new InputError(`找不到这一期的状态文件：${join(dir, "issue.json")}`);
  return { studio, dir, issue };
}

function findShot(issue, shotId) {
  const shot = (issue.shots || []).find((s) => s.id === shotId);
  if (!shot) throw new InputError(`这一期没有镜头「${shotId}」。可用镜头：${(issue.shots || []).map((s) => s.id).join("、") || "无（先运行 shots）"}`);
  return shot;
}

function saveIssue(dir, issue) {
  writeJson(join(dir, "issue.json"), issue);
  writeJson(join(dir, "shots.json"), {
    issueId: issue.issueId, date: issue.date,
    profile: profileOf(issue),
    persona: { name: issue.persona?.name, age: issue.persona?.age, reference: issue.persona?.reference?.workspacePath || null },
    identityLock: issue.identityLock,
    shots: issue.shots.map((shot) => ({ id: shot.id, kind: shot.kind, label: shot.label, ratio: shot.ratio, person: shot.person, required: shot.required, useReference: shot.useReference, sceneId: shot.sceneId, variant: shot.variant, reinforce: shot.reinforce, prompt: shot.prompt, appeal: appealOf(shot), dropped: shot.dropped === true })),
  });
}

const referencePath = (persona) => persona.reference?.workspacePath || persona.reference?.path || null;
// Issues planned before 0.2.0 carry no profile and were built with the modest margins.
const profileOf = (issue) => issue.profile || "modest";
// The score of the picture that is current for a shot; a superseded one lends it nothing.
const appealOf = (shot) => (shot?.review && !shot.review.superseded ? shot.review.appeal ?? null : null);
const APPEAL_HINT = `封面和全身主图用 --appeal 1–5 给吸睛度打分（脸、比例、姿态、光线、缩略图里的可读性）；低于 ${APPEAL_MIN} 分可以加 --vary 换一个姿态重出。`;

// ---- pick -----------------------------------------------------------------------
export function cmdPick(args) {
  const studio = studioDir(args.studio);
  const profile = normalizeProfile(args.profile);
  const date = args.date ? parseDate(args.date) : todayDate();
  const ctx = calendarContext(date);
  const history = readJsonl(join(studio, "history.jsonl"));
  const ranked = rankTopics(ctx, history, { climate: args.climate, weather: args.weather, seed: args.seed, profile });
  if (!ranked.length) throw new InputError(`${iso(date)} 所在季节没有可用造型（${PROFILE_NAMES[profile]}），检查 assets/library.json。`);
  const count = Math.max(1, Math.min(Number(args.count) || 5, ranked.length));
  const choose = args.choose === "auto" ? 1 : Number(args.choose);
  if (!Number.isInteger(choose) || choose < 1 || choose > ranked.length) {
    throw new InputError(`--choose 需要是 1 到 ${ranked.length} 的整数，或 auto。`);
  }
  const chosen = ranked[choose - 1];
  const brief = buildBrief(ctx, chosen, { climate: args.climate, weather: args.weather, audience: args.audience, profile });
  const dir = issueDir(studio, brief.issueId);
  if (existsSync(join(dir, "issue.json")) && !args.force) {
    throw new InputError(`${brief.issueId} 已经存在。换一个选题用 --choose 2 --force，或加 --force 覆盖。`);
  }
  const shortlist = ranked.slice(0, count);
  writeJson(join(dir, "brief.json"), brief);
  writeText(join(dir, "brief.md"), renderBrief(brief, ctx));
  writeText(join(dir, "plan.md"), renderPlan(ctx, shortlist));
  writeJson(join(dir, "issue.json"), {
    version: VERSION, issueId: brief.issueId, date: brief.date, profile, stage: "picked", createdAt: nowIso(), brief,
    shortlist, persona: null, identityLock: false, shots: null,
  });
  return {
    command: "pick", issueId: brief.issueId, dir, profile, profileName: PROFILE_NAMES[profile],
    chosen: { ...chosen, event: chosen.eventId ? describeEvent(ctx.upcoming.find((e) => e.id === chosen.eventId)) : null },
    shortlist: shortlist.map(({ rank, score, lookName, sceneName, angleName }) => ({ rank, score, lookName, sceneName, angleName })),
    calendarNote: brief.calendarNote || null,
    next: `运行 shots 生成出图计划。想换选题：pick --choose 2 --force（或 3、4……）。要退回保守尺度：pick --profile modest --force。`,
  };
}

function renderBrief(brief, ctx) {
  const street = brief.profile !== "modest";
  return [
    `# 选题简报 · ${brief.date}（${brief.weekdayName}）`, "",
    `- 期刊编号：${brief.issueId}`,
    `- 季节：${brief.seasonName}　受众：${brief.audience}`,
    `- 档位：${street ? "街拍档（主流街拍的尺度和姿态）" : "保守档（高领、及膝、站姿、平视）"}`,
    `- 节日与节气：${brief.event ? describeEvent(ctx.upcoming.find((e) => e.id === brief.event.id)) : "近期没有节日钩子"}`,
    ...(brief.calendarNote ? [`- 注意：${brief.calendarNote}`] : []),
    "", "## 造型", "",
    `- 名称：${brief.look.name}（${brief.look.style}，色系：${brief.look.palette}）`,
    `- 穿搭：${brief.look.outfit}`, "",
    "## 场景", "",
    `- 主场景：${brief.scene.name}`,
    ...brief.alternates.map((s) => `- 备选：${s.name}`), "",
    "## 写作角度", "",
    `- 角度：${brief.angle.name}`,
    "- 标题方向（只是线索，成稿必须自己写，每个方向都要换说法）：",
    ...brief.titleDirections.map((h) => `  - ${h}`), "",
    "## 写作要点（给写稿人的线索，不是成稿；只写自己能讲清楚的）", "",
    ...brief.look.notes.map((n) => `- ${n}`), "",
    "## 这一期的红线", "",
    "- 标题与正文通过 guard 审核后才能用：不写「最」「第一」这类绝对化用语，不写身体部位与低俗噱头，不出现品牌、价格和购买方式。",
    street
      ? "- 图片按主流街拍的尺度：领口不露乳沟，裙摆或裤脚盖过大腿中部，衣物不透光，没有挑逗性的姿态和镜头。露肩、露腿、修身收腰都可以。"
      : "- 图片按保守档：领口在锁骨附近或以上，裙长及膝或更长，站姿、行走或端坐，平视镜头。",
    "- 图片只能用通过体检和目检的文件，原样使用，不裁切、不重编码、不去标识。",
    "- 这个插件出的是素材，创作者是人：发布前必须有人逐张看过图、改过稿。", "",
  ].join("\n");
}

function renderPlan(ctx, shortlist) {
  return [
    `# 选题候选 · ${ctx.date}（${ctx.weekdayName}）`, "",
    "分数是编辑经验权重，不是阅读量预测。各行理由里的数字相加等于总分。", "",
    "| 排名 | 分数 | 造型 | 风格 | 场景 | 角度 | 理由 |", "|---|---|---|---|---|---|---|",
    ...shortlist.map((c) => `| ${c.rank} | ${c.score} | ${c.lookName} | ${c.style} | ${c.sceneName} | ${c.angleName} | ${cell(c.reasons.join("<br>"))} |`),
    "",
  ].join("\n");
}

// ---- persona --------------------------------------------------------------------
export function cmdPersonaInit(args) {
  const studio = studioDir(args.studio);
  const file = join(studio, "persona.json");
  if (existsSync(file) && !args.force) throw new InputError("人设卡已经存在。用 persona show 查看；要重建加 --force。");
  const persona = {
    fictional: true,
    name: String(args.name || DEFAULT_PERSONA.name).trim(),
    age: Number(args.age ?? DEFAULT_PERSONA.age),
    ethnicity: DEFAULT_PERSONA.ethnicity,
    look: args.look || DEFAULT_PERSONA.look,
    hair: args.hair || DEFAULT_PERSONA.hair,
    makeup: DEFAULT_PERSONA.makeup,
    style: DEFAULT_PERSONA.style,
    reference: null,
  };
  const verdict = checkPersona(persona);
  if (!verdict.ok) throw new InputError(`人设卡不合法：${verdict.errors.map((e) => e.message).join("；")}`);
  const prompt = referencePrompt(persona);
  const guard = checkPrompt(prompt, { ratio: "3:4" });
  if (!guard.ok) throw new GateError("定妆照提示词未通过审核", guard);
  writeJson(file, persona);
  return {
    command: "persona init", file, persona, referencePrompt: prompt,
    next: "用 generate_image 生成 1 张定妆照（output_path 放在 ootd-studio/persona/ 下）。目检确认是成年、正面、五官清楚的半身照后，运行 persona set-reference <文件> --invocation <invocation_id>。",
  };
}

export function cmdPersonaSetReference(args) {
  const studio = studioDir(args.studio);
  const persona = requirePersona(studio);
  const source = resolve(String(args._[0] ?? ""));
  if (!args._[0] || !existsSync(source)) throw new InputError("用法：persona set-reference <图片文件> --invocation <id>。如果要用自己的照片：--user-photo --consent self|written。");
  let info;
  try {
    info = imageInfo(readFileSync(source));
  } catch (error) {
    throw new InputError(`读不出这张图：${error.message}`);
  }
  const result = checkImage(source, { id: "persona-reference", ratio: nearestRatio(info.width, info.height) });
  if (result.status === "fail") throw new GateError("定妆照未通过体检，不能作为参考图", { check: result });
  const userPhoto = Boolean(args.userPhoto);
  if (!userPhoto && !args.invocation) throw new InputError("定妆照必须带 --invocation <generate_image 返回的 invocation_id>，以证明它是这个流程生成的。");
  if (userPhoto && !["self", "written"].includes(args.consent)) throw new InputError("用自己的照片需要 --consent self（本人）或 written（已取得本人书面同意）。");
  const ext = EXTS[info.format] || extname(source).slice(1) || "jpg";
  const target = join(studio, "persona", `reference.${ext}`);
  mkdirSync(join(studio, "persona"), { recursive: true });
  copyFileSync(source, target);
  persona.reference = {
    path: target,
    workspacePath: toWorkspacePath(target),
    origin: userPhoto ? "user-photo" : "generate_image",
    invocationId: userPhoto ? null : String(args.invocation),
    consent: userPhoto ? args.consent : null,
    sha256: result.sha256,
    addedAt: nowIso(),
  };
  const verdict = checkPersona(persona);
  if (!verdict.ok) throw new GateError("人设卡未通过校验", { errors: verdict.errors });
  writeJson(join(studio, "persona.json"), persona);
  return { command: "persona set-reference", reference: persona.reference, check: result, next: "参考图已登记。运行 shots 生成出图计划。" };
}

function toWorkspacePath(file) {
  const rel = relative(workspaceDir(), file).split("\\").join("/");
  return rel.startsWith("..") ? null : rel;
}

export function cmdPersonaShow(args) {
  const studio = studioDir(args.studio);
  const persona = readJson(join(studio, "persona.json"), null);
  return { command: "persona show", exists: Boolean(persona), persona, check: persona ? checkPersona(persona) : null };
}

// ---- shots -----------------------------------------------------------------------
export function cmdShots(args) {
  const { studio, dir, issue } = loadIssue(args);
  if (issue.stage === "done") throw new InputError("这一期已经交付，不能再改出图计划。");
  const persona = requirePersona(studio);
  const lock = args.lock;
  if (lock && !persona.reference) throw new InputError("人设卡还没有定妆照（参考图）。先生成定妆照并运行 persona set-reference；不锁定长相可加 --no-lock。");
  // --profile re-plans this issue in the other profile; otherwise the plan follows the pick.
  const profile = normalizeProfile(args.profile || profileOf(issue));
  const plan = buildShots(issue.brief, persona, { set: args.set, kinds: args.kinds, identityLock: lock, profile });
  issue.shots = plan.shots.map((shot, index) => ({
    ...shot, guard: plan.guard.shots[index], attempts: [], check: null, review: null, dropped: false,
  }));
  issue.identityLock = lock;
  issue.profile = profile;
  issue.persona = { name: persona.name, age: persona.age, reference: persona.reference };
  issue.stage = "planned";
  saveIssue(dir, issue);
  const out = {
    command: "shots", issueId: issue.issueId, dir, profile, profileName: PROFILE_NAMES[profile], identityLock: lock, reference: referencePath(persona),
    shots: issue.shots.map((shot) => ({ id: shot.id, label: shot.label, ratio: shot.ratio, prompt: shot.prompt, useReference: shot.useReference, variant: shot.variant, poses: shot.poses })),
    guard: plan.guard, total: issue.shots.length,
    next: "逐张生成：对每个镜头调用 generate_image（prompt 用 shots[i].prompt，output_path 为 <dir>/raw/<id>.jpg，useReference 为 true 时带 reference_image），每张生成后运行 check <id> <文件>，目检后运行 review。",
  };
  if (!plan.guard.ok) {
    out.next = "提示词没有全部通过审核，不能生成。按 guard.shots 里的 message 找原因（多半是造型描述里带了禁用或提醒词），改好后重新运行 shots。";
    throw new GateError("出图计划里的提示词未通过审核，不能生成", out);
  }
  return out;
}

// ---- check / review ----------------------------------------------------------------
export function cmdCheck(args) {
  const { dir, issue } = loadIssue(args);
  const shot = findShot(issue, String(args._[0] ?? ""));
  if (!args._[1]) throw new InputError("用法：check <镜头> <图片文件>");
  const file = resolve(String(args._[1]));
  const result = checkImage(file, { id: shot.id, ratio: shot.ratio });
  // An attempt is one distinct picture (by content) that was checked. Re-checking the
  // same file, or a file that could not be read at all, is not a new attempt.
  const attempt = { file, at: nowIso(), status: result.status, sha256: result.sha256, width: result.width, height: result.height };
  const last = shot.attempts[shot.attempts.length - 1];
  if (result.sha256 && last && last.sha256 === result.sha256) shot.attempts[shot.attempts.length - 1] = attempt;
  else if (result.sha256 && !shot.attempts.some((a) => a.sha256 === result.sha256)) shot.attempts.push(attempt);
  shot.check = { ...result, at: nowIso() };
  shot.review = null;
  saveIssue(dir, issue);
  const out = {
    command: "check", issueId: issue.issueId, shotId: shot.id, file, status: result.status, attempt: shot.attempts.length, maxAttempts: MAX_ATTEMPTS,
    checks: result.checks, exposure: result.exposure || null, visibleLabel: result.visibleLabel || null, implicitLabel: result.implicitLabel || null,
    next: result.status === "fail"
      ? "体检未通过：按 checks 里的说明调整后重新生成（每个镜头最多 3 次）。"
      : "体检通过。用读图工具按 references/review-checklist.md 逐项目检，然后运行 review <id> --verdict pass 或 --verdict fail --reasons … --note …。",
  };
  if (result.status === "fail") throw new GateError(`镜头 ${shot.id} 的图片体检未通过`, out);
  return out;
}

// A shot's prompt is always rebuilt in the issue's profile and the shot's current pose,
// so a retry and a pose change produce the same text for the same state.
function rebuildPrompt(issue, shot, persona) {
  const profile = profileOf(issue);
  shot.prompt = buildPrompt(shot.id, issue.brief, persona, {
    identityLock: shot.useReference,
    scene: shot.sceneId ? SCENES.get(shot.sceneId) || null : null,
    reinforce: shot.reinforce,
    profile,
    variant: shot.variant,
  });
  const guard = checkPrompt(shot.prompt, { ratio: shot.ratio, profile });
  shot.guard = { id: shot.id, ok: guard.ok, errors: guard.errors, warnings: guard.warnings };
  return guard;
}

// Shots whose picture decides whether the issue gets opened, so they carry an appeal score.
const SCORED_SHOTS = new Set(["cover", "hero"]);

export function cmdReview(args) {
  const verdict = String(args.verdict ?? "");
  if (!["pass", "fail"].includes(verdict)) throw new InputError("--verdict 只能是 pass 或 fail。");
  const appeal = args.appeal === null || args.appeal === undefined ? null : Number(args.appeal);
  if (appeal !== null && (!Number.isInteger(appeal) || appeal < 1 || appeal > 5)) throw new InputError("--appeal 是 1 到 5 的整数。");
  if (args.vary && verdict !== "pass") throw new InputError("--vary 只和 --verdict pass 一起用；目检不通过时用 --reasons 补强重出。");
  const { studio, dir, issue } = loadIssue(args);
  const shot = findShot(issue, String(args._[0] ?? ""));
  if (!shot.check || shot.check.status === "fail") throw new InputError(`镜头 ${shot.id} 还没有通过体检的图片，先运行 check。`);
  const note = String(args.note ?? "").trim();
  const reasons = (args.reasons || []).map(String);
  if (verdict === "pass") {
    if (reasons.length) throw new InputError("--verdict pass 时不要带 --reasons。");
    if (args.vary && shot.attempts.length < MAX_ATTEMPTS) {
      // Compliant but not striking enough: keep this picture on record and move to the next pose.
      const previous = { variant: shot.variant, appeal, file: shot.check.file };
      shot.review = { verdict, note, appeal, at: nowIso(), attempt: shot.attempts.length, superseded: true };
      shot.variant = (shot.variant ?? 0) + 1;
      shot.poseIndex = shot.variant % (shot.poses || 1);
      const guard = rebuildPrompt(issue, shot, requirePersona(studio));
      shot.check = null;
      shot.varied = [...(shot.varied || []), previous];
      saveIssue(dir, issue);
      const out = {
        command: "review", shotId: shot.id, verdict, varied: true, approved: false, attempt: shot.attempts.length, maxAttempts: MAX_ATTEMPTS,
        variant: shot.variant, poseIndex: shot.poseIndex, previous, prompt: shot.prompt, guard,
        next: `已换到第 ${shot.poseIndex + 1} 个姿态。新图另存为 raw/${shot.id}-v${shot.attempts.length + 1}.jpg（旧图保留），用新的 prompt 生成第 ${shot.attempts.length + 1} 次，再运行 check。新图不如旧图时，对旧图重新 check 并 review 就能恢复。`,
      };
      if (!guard.ok) throw new GateError("换姿态后的提示词未通过审核", out);
      return out;
    }
    // A re-run on the same picture keeps the score it already has.
    const kept = appeal ?? (shot.review?.verdict === "pass" && !shot.review.superseded ? shot.review.appeal : null);
    shot.review = { verdict, note, appeal: kept, at: nowIso(), attempt: shot.attempts.length };
    saveIssue(dir, issue);
    const weak = SCORED_SHOTS.has(shot.id) && kept !== null && kept < APPEAL_MIN && shot.attempts.length < MAX_ATTEMPTS;
    return {
      command: "review", shotId: shot.id, verdict, approved: isApproved(shot), appeal: kept,
      next: args.vary && shot.attempts.length >= MAX_ATTEMPTS
        ? `这个镜头已经生成 ${MAX_ATTEMPTS} 次，不能再换姿态；这一张按通过处理。继续下一个镜头。`
        : weak
          ? `吸睛度 ${kept} 分，低于 ${APPEAL_MIN} 分。想换一张就重新运行：review ${shot.id} --verdict pass --appeal ${kept} --vary（消耗 1 次额度），否则继续下一个镜头。`
          : SCORED_SHOTS.has(shot.id) && kept === null
            ? `已通过。这个镜头决定点开率，建议补上吸睛度：review ${shot.id} --verdict pass --appeal 1–5 --note …。`
            : "继续下一个镜头；都做完后运行 status。",
    };
  }
  if (!note) throw new InputError("目检不通过时必须用 --note 写下看到了什么。");
  for (const code of reasons) {
    if (!REINFORCEMENTS[code]) throw new InputError(`不认识的原因「${code}」。可用：${Object.keys(REINFORCEMENTS).join("、")}`);
  }
  shot.review = { verdict, note, reasons, at: nowIso(), attempt: shot.attempts.length };
  if (shot.attempts.length >= MAX_ATTEMPTS) {
    shot.dropped = true;
    saveIssue(dir, issue);
    const out = { command: "review", shotId: shot.id, verdict, dropped: true, attempt: shot.attempts.length, maxAttempts: MAX_ATTEMPTS, next: shot.required ? "必需镜头已放弃，这一期不能交付。运行 pick --force 重新选题。" : "运行 status 看剩余镜头。" };
    if (shot.required) throw new GateError(`必需镜头 ${shot.id} 已生成 ${MAX_ATTEMPTS} 次仍未通过，这一期不能交付`, out);
    return out;
  }
  const persona = requirePersona(studio);
  shot.reinforce = [...new Set([...(shot.reinforce || []), ...reasons])];
  const guard = rebuildPrompt(issue, shot, persona);
  saveIssue(dir, issue);
  const out = {
    command: "review", shotId: shot.id, verdict, dropped: false, attempt: shot.attempts.length, maxAttempts: MAX_ATTEMPTS,
    reasons: reasons.map((code) => ({ code, meaning: REINFORCEMENT_REASONS[code] })), reinforce: shot.reinforce, prompt: shot.prompt, guard,
    next: `用新的 prompt 重新生成这一张（第 ${shot.attempts.length + 1} 次），再运行 check。`,
  };
  if (!guard.ok) throw new GateError("补强后的提示词未通过审核", out);
  return out;
}

export function cmdStatus(args) {
  const { dir, issue, studio } = loadIssue(args);
  const rows = (issue.shots || []).map((shot) => ({
    id: shot.id, label: shot.label, ratio: shot.ratio, required: shot.required, dropped: shot.dropped === true,
    attempts: shot.attempts?.length || 0, check: shot.check?.status || null, review: shot.review?.verdict || null,
    approved: isApproved(shot), file: shot.check?.file || null, appeal: appealOf(shot), variant: shot.variant ?? 0,
  }));
  const missing = rows.filter((row) => !row.approved).map((row) => {
    const shot = issue.shots.find((s) => s.id === row.id);
    return `${row.id}：${row.dropped ? "已放弃" : shot?.review?.superseded ? "已换姿态，等待重新生成并体检" : row.check === null ? "还没有生成并体检" : row.check === "fail" ? "体检未通过" : row.review === "fail" ? `目检未通过，待重新生成（已生成 ${row.attempts} 次）` : "等待目检（review）"}`;
  });
  const ready = Boolean(issue.shots)
    && rows.filter((row) => row.required).every((row) => row.approved)
    && rows.some((row) => ["cover", "square"].includes(row.id) && row.approved)
    && rows.filter((row) => row.approved).length >= 3;
  // Approved pictures that could still be made more striking, while attempts remain.
  const weak = rows.filter((row) => row.approved && SCORED_SHOTS.has(row.id) && row.appeal !== null && row.appeal < APPEAL_MIN && row.attempts < MAX_ATTEMPTS)
    .map((row) => `${row.id} 吸睛度 ${row.appeal} 分，低于 ${APPEAL_MIN} 分，可以用 review ${row.id} --verdict pass --appeal ${row.appeal} --vary 换姿态重出`);
  const unscored = rows.filter((row) => row.approved && SCORED_SHOTS.has(row.id) && row.appeal === null).map((row) => row.id);
  return {
    command: "status", issueId: issue.issueId, dir, stage: issue.stage, profile: profileOf(issue), profileName: PROFILE_NAMES[profileOf(issue)],
    identityLock: issue.identityLock,
    reference: issue.persona?.reference?.workspacePath || null, shots: rows, ready, missing, weak, unscored,
    historyCount: readJsonl(join(studio, "history.jsonl")).length,
    next: !ready ? "还有镜头没有通过，见 missing。" : unscored.length ? `图片齐了。${unscored.join("、")} 还没有吸睛度分数，补上后再成稿。` : "写正文草稿后运行 finish --title … --summary … --article …。",
  };
}

// ---- guard (copy) --------------------------------------------------------------------
export function cmdGuard(args) {
  if (args.file && args.text) throw new InputError("guard 需要 --file <文件> 或 --text <文字>，二选一。");
  const text = args.file ? readText(resolve(String(args.file))) : String(args.text ?? "");
  if (args.prompt) {
    // A hand-edited generation prompt goes through the same check as the plan's prompts.
    const profile = normalizeProfile(args.profile);
    const result = checkPrompt(text, { ratio: args.ratio || undefined, profile });
    const out = { command: "guard", part: "prompt", profile, chars: result.chars, ages: result.ages, ok: result.ok, errors: result.errors, warnings: result.warnings };
    if (!result.ok) throw new GateError("提示词未通过审核", out);
    return out;
  }
  const part = String(args.part ?? "body");
  if (!["title", "summary", "body"].includes(part)) throw new InputError("--part 只能是 title、summary 或 body。");
  if (Boolean(args.file) === Boolean(args.text)) throw new InputError("guard 需要 --file <文件> 或 --text <文字>，二选一。");
  const result = checkCopy(text, part);
  const out = { command: "guard", part, chars: result.chars, ok: result.ok, errors: result.errors, warnings: result.warnings };
  if (!result.ok) throw new GateError(`文案未通过审核（${part}）`, out);
  return out;
}

// ---- finish ----------------------------------------------------------------------------
const REPORT_RULES = ["bssf-4", "bssf-10", "sdhc-14", "sdhc-18", "wx-4.24.2", "wx-4.2.4", "wx-4.2.7", "wx-4.11", "wx-3.27", "wx-3.28"];

export function cmdFinish(args) {
  const { dir, issue, studio } = loadIssue(args);
  if (issue.stage === "done" && !args.force) throw new InputError("这一期已经交付过。要重新成稿加 --force（历史里会多记一行）。");
  const shots = issue.shots || [];
  const approved = shots.filter(isApproved);
  const problems = [];
  if (!issue.shots) problems.push("还没有出图计划，先运行 shots。");
  for (const shot of shots.filter((s) => s.required)) if (!isApproved(shot)) problems.push(`必需镜头 ${shot.id}（${shot.label}）没有通过体检与目检。`);
  if (!approved.some((shot) => ["cover", "square"].includes(shot.id))) problems.push("封面镜头（cover 或 square）没有一张通过。");
  if (approved.length < 3) problems.push(`通过的图片只有 ${approved.length} 张，至少需要 3 张。`);
  const title = String(args.title ?? "").trim();
  const summary = String(args.summary ?? "").trim();
  const altTitles = (args.altTitles || []).map((t) => String(t).trim()).filter(Boolean);
  if (!title) problems.push("缺少 --title。");
  if (!summary) problems.push("缺少 --summary。");
  if (!args.article) problems.push("缺少 --article（正文草稿文件）。");
  if (problems.length) throw new GateError("这一期还不能交付", { problems });
  const bodyRaw = readText(resolve(String(args.article)));
  const copy = { title: checkCopy(title, "title"), summary: checkCopy(summary, "summary"), body: checkCopy(bodyRaw, "body") };
  altTitles.forEach((alt, index) => { copy[`备选标题 ${index + 1}`] = checkCopy(alt, "title"); });
  for (const [name, result] of Object.entries(copy)) for (const error of result.errors) problems.push(`${name}：${error.message}`);
  if (problems.length) throw new GateError("文案未通过审核", { problems });

  // Image markers in the draft: a whole line of the form {{图:id}} or {{图:id|图注}}.
  // Figures are numbered in the order they appear; pictures the draft does not place
  // follow in plan order under 本期图集. Files are copied byte for byte, never re-encoded.
  const MARKER = /^\{\{图:([a-z0-9]+)(?:\|([^}]*))?\}\}\s*$/;
  const markerIds = [];
  for (const line of bodyRaw.split(/\r?\n/)) {
    const marker = MARKER.exec(line);
    if (!marker) continue;
    if (!approved.some((shot) => shot.id === marker[1])) problems.push(`正文里的 {{图:${marker[1]}}} 不是通过的图片。`);
    else if (markerIds.includes(marker[1])) problems.push(`{{图:${marker[1]}}} 在正文里出现了两次。`);
    else markerIds.push(marker[1]);
  }
  if (problems.length) throw new GateError("正文里的图片引用有误", { problems });
  const ordered = [...markerIds.map((id) => approved.find((shot) => shot.id === id)), ...approved.filter((shot) => !markerIds.includes(shot.id))];
  const images = ordered.map((shot, index) => ({
    shot, number: index + 1, placed: markerIds.includes(shot.id),
    name: `${String(index + 1).padStart(2, "0")}-${shot.id}.${EXTS[shot.check.format] || "jpg"}`,
    source: shot.check.file, sha256: shot.check.sha256,
  }));
  for (const image of images) {
    if (sha256(readFileSync(image.source)) !== image.sha256) problems.push(`镜头 ${image.shot.id} 的图片在体检之后被改动过，重新生成或重新体检。`);
  }
  if (problems.length) throw new GateError("图片文件与体检时不一致", { problems });
  mkdirSync(join(dir, "images"), { recursive: true });
  for (const image of images) copyFileSync(image.source, join(dir, "images", image.name));

  const captions = [];
  const lines = [];
  for (const line of bodyRaw.split(/\r?\n/)) {
    const marker = MARKER.exec(line);
    if (!marker) { lines.push(line); continue; }
    const image = images.find((item) => item.shot.id === marker[1]);
    const caption = (marker[2] || "").trim();
    if (caption) captions.push(caption);
    lines.push(`![图 ${image.number}](images/${image.name})`, ...(caption ? [`*图 ${image.number}：${caption}*`] : []), "");
  }
  for (const caption of captions) for (const error of checkCopy(caption, "title").errors) problems.push(`图注「${caption}」：${error.message}`);
  if (problems.length) throw new GateError("正文或图注未通过审核", { problems });
  let body = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const rest = images.filter((image) => !image.placed);
  if (rest.length) body += "\n\n## 本期图集\n\n" + rest.map((image) => `![图 ${image.number}](images/${image.name})`).join("\n\n");
  if (!hasDisclosure(body)) body += `\n\n---\n\n${DISCLOSURE}`;
  writeText(join(dir, "article.md"), [`# ${title}`, "", `> 摘要：${summary}`, "", body, ""].join("\n"));

  // A 900x383 preview of the wide cover: what the feed thumbnail will look like. The
  // centre 383x383 square shows the crop used for secondary items and share cards.
  const cover = images.find((image) => image.shot.id === "cover");
  const previews = [];
  if (cover) {
    mkdirSync(join(dir, "preview"), { recursive: true });
    const wide = renderRgb(decodeImage(readFileSync(cover.source)), 900, 383);
    writeFileSync(join(dir, "preview", "cover-900x383.png"), encodePng(wide, 900, 383));
    writeFileSync(join(dir, "preview", "cover-square-383x383.png"), encodePng(centreSquare(wide, 900, 383, 383), 383, 383));
    previews.push("preview/cover-900x383.png", "preview/cover-square-383x383.png");
  }
  const profile = profileOf(issue);
  const weak = shots.filter((shot) => isApproved(shot) && SCORED_SHOTS.has(shot.id) && (appealOf(shot) ?? 0) < APPEAL_MIN)
    .map((shot) => `${shot.id}（${shot.label}）吸睛度 ${appealOf(shot)} 分${appealOf(shot) == null ? "，还没有打分" : ""}`);

  const statusOf = (shot, id) => shot.check?.checks?.find((c) => c.id === id)?.status ?? "-";
  const warnings = Object.entries(copy).flatMap(([name, result]) => result.warnings.map((w) => `${name}：${w.message}`));
  writeText(join(dir, "compliance-report.md"), [
    `# 合规报告 · ${issue.issueId}`, "", `生成时间：${nowStamp()}　插件版本：${VERSION}　档位：${PROFILE_NAMES[profile]}`, "",
    "## 结论", "",
    "图片与文案都通过了自动审核，可以交给真人复核。自动审核只覆盖下面的项目，不能代替真人目检。", "",
    ...(profile === "street" ? ["本期按街拍档出图：着装与姿态按主流街拍的尺度，依据是运营规范 3.23、4.2.4 和生态治理规定第七条第（四）（七）项，不是高领长裙的保守口径。", ""] : []),
    ...(weak.length ? ["吸睛度不足的图片（发布前看一眼，或换姿态重出）：", ...weak.map((w) => `- ${w}`), ""] : []),
    "## 图片", "",
    "| 镜头 | 用途 | 结果 | 体检 | 元数据标识 | 可见标识 | 目检 | 吸睛度 | 姿态 | 生成次数 |", "|---|---|---|---|---|---|---|---|---|---|",
    ...shots.map((shot) => `| ${shot.id} | ${shot.label} | ${isApproved(shot) ? "采用" : shot.dropped ? "放弃" : "未通过"} | ${shot.check?.status || "-"} | ${statusOf(shot, "implicit-label")} | ${statusOf(shot, "explicit-label")} | ${shot.review?.verdict || "-"} | ${appealOf(shot) ?? "-"} | ${(shot.variant ?? 0) % (shot.poses || 1) + 1}/${shot.poses || 1} | ${shot.attempts?.length || 0} |`),
    "",
    "采用的图片原样复制到 images/，与体检时的文件逐字节一致；没有裁切、重编码或去除标识。", "",
    "## 提示词审核", "",
    ...shots.map((shot) => `- ${shot.id}：${shot.guard?.ok ? "通过" : "未通过"}${shot.reinforce?.length ? `（补强：${shot.reinforce.join("、")}）` : ""}`), "",
    "## 文案审核", "",
    ...Object.entries(copy).map(([name, result]) => `- ${name}：通过（${result.chars} 字，${result.warnings.length} 条提醒）`),
    ...(warnings.length ? ["", "提醒（不拦截，发布前看一眼）：", ...warnings.map((w) => `- ${w}`)] : []),
    "", "## 依据", "",
    ...REPORT_RULES.map((id) => `- ${ruleLine(id)}`), "",
    "## 仍需真人确认", "",
    `- 逐张看图：成年、着装、姿态、镜头、表情、无文字、形体正常、标识完整、与选题一致（references/review-checklist.md，按${PROFILE_NAMES[profile]}的口径）。`,
    "- 发布时在公众号后台声明内容由 AI 生成；可见标识与元数据标识都不要去除。",
    "- 发布前由真人改稿、定稿；不用脚本批量、连续发布（运营规范 3.27、3.28）。",
    "",
  ].join("\n"));
  writeText(join(dir, "publish-checklist.md"), checklist(cover ? `images/${cover.name}` : null, profile));
  issue.stage = "done";
  issue.finishedAt = nowIso();
  const preview = previews[0] ? join(dir, previews[0]) : null;
  issue.result = {
    title, altTitles, summary, profile, preview, previews, chars: copy.body.chars,
    appeal: Object.fromEntries(images.map((image) => [image.shot.id, appealOf(image.shot)])),
    images: images.map((image) => ({ name: image.name, shotId: image.shot.id, sha256: image.sha256 })),
  };
  saveIssue(dir, issue);
  appendJsonl(join(studio, "history.jsonl"), {
    date: issue.date, finishedAt: issue.finishedAt, issueId: issue.issueId, title, profile,
    lookId: issue.brief.look.id, sceneId: issue.brief.scene.id, angleId: issue.brief.angle.id,
    palette: issue.brief.look.palette, style: issue.brief.look.style, images: images.length, published: false,
  });
  return {
    command: "finish", issueId: issue.issueId, dir, title, altTitles, summary, profile, profileName: PROFILE_NAMES[profile],
    images: images.map((image) => `images/${image.name}`), preview, previews, copyWarnings: warnings, weakCover: weak,
    files: ["article.md", "compliance-report.md", "publish-checklist.md", "images/", ...previews],
    next: `把 article.md、images/ 和 preview/ 交给用户过目${weak.length ? `；${weak.join("、")}。发布前先补上吸睛度分数，低于 ${APPEAL_MIN} 分的用 --vary 换姿态重出` : ""}。用户实际发布后运行 published --issue ${issue.issueId}。`,
  };
}

// The middle square of a picture: the crop some feed positions and share cards use.
function centreSquare(rgb, width, height, size) {
  const out = new Uint8ClampedArray(size * size * 3);
  const x0 = Math.floor((width - size) / 2), y0 = Math.floor((height - size) / 2);
  for (let y = 0; y < size; y++) {
    const src = ((y0 + y) * width + x0) * 3;
    out.set(rgb.subarray(src, src + size * 3), y * size * 3);
  }
  return out;
}

function checklist(coverFile, profile = DEFAULT_PROFILE) {
  const street = profile !== "modest";
  return [
    "# 发布清单", "",
    "给真人操作者用，每一项都打勾再发。", "",
    "## 发布前", "",
    street
      ? "- [ ] 我逐张看过 images/ 里的图片：人物明显是成年人；着装是主流街拍的尺度（没有走光、领口不露乳沟、裙摆盖过大腿中部）；姿态和镜头没有挑逗意味；画面没有乱码文字和品牌标识。"
      : "- [ ] 我逐张看过 images/ 里的图片：人物明显是成年人，着装端庄，姿态自然，画面没有乱码文字和品牌标识。",
    "- [ ] 我看过 preview/ 里的两张封面预览：缩成信息流里的大小时，脸和造型看得清；中间的正方形裁切里人物是完整的。",
    "- [ ] 我读过 article.md，至少改过标题和开头；这篇稿子表达的是我的判断。",
    `- [ ] 封面上传 ${coverFile || "通过的 cover 镜头原图"}，在后台裁成 2.35:1 和 1:1 时保留右下角的 AI 生成标识。`,
    "- [ ] 正文图片按原文件上传，没有裁切、压缩或去掉标识。",
    "- [ ] 没有添加价格、购买链接、二维码、微信号。",
    "- [ ] 标题与正文不含绝对化用语、低俗噱头和恐吓式表达。", "",
    "## 发布时", "",
    "- [ ] 按后台提示声明内容包含 AI 生成内容（入口以后台为准）。", "",
    "## 发布后", "",
    "- [ ] 记录阅读数据；连续几期数据差就调整选题方向，而不是加大发布频率。",
    ...(street ? ["- [ ] 这一篇如果被平台判为低俗或限流，下一期改用保守档：pick --profile modest。", ""] : []),
    "## 平台规则提醒（2026-12-14 读自《微信公众平台运营规范》原文）", "",
    "- 3.27：不得利用 AI、脚本、接口或其他自动化方式替代真人完成内容创作、发布等流程。这个插件出的是素材，创作者是人。",
    "- 3.28：不得高频发布套路化、模板化的内容。每期的标题、正文和角度要由人重新写。",
    "- 4.24.2：AI 生成内容必须显著标识，不得删除、篡改、伪造、隐匿或规避标识。", "",
  ].join("\n");
}

export function cmdPublished(args) {
  const studio = studioDir(args.studio);
  const id = args.issue || latestIssue(studio);
  if (!id) throw new InputError("还没有任何一期。");
  assertIssueId(id);
  const file = join(studio, "history.jsonl");
  const rows = readJsonl(file);
  const mine = rows.filter((row) => row.issueId === id);
  if (!mine.length) throw new InputError(`历史里没有 ${id}（先运行 finish）。`);
  for (const row of mine) {
    row.published = true;
    row.publishedAt = iso(todayDate());
  }
  writeText(file, rows.map((row) => JSON.stringify(row)).join("\n"));
  return { command: "published", issueId: id, marked: mine.length, publishedAt: mine[0].publishedAt };
}
