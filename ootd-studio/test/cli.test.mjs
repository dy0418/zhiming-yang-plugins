// End to end through the command line in a scratch workspace: the happy path, every
// gate that can refuse, and the usage errors.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOOKS } from "../skills/ootd-studio/scripts/lib/assets.mjs";
import { decodeImage, renderRgb } from "../skills/ootd-studio/scripts/lib/image.mjs";
import { checkPrompt } from "../skills/ootd-studio/scripts/lib/guard.mjs";
import { cli, readJson, synthetic, tempDir, write, writeShots } from "./helpers.mjs";

const TITLE = "节日约会不用愁：酒红针织连衣裙配黑色长大衣，三种颜色就够";
const SUMMARY = "酒红色高领针织连衣裙、黑色长款大衣、黑色长筒靴，三种颜色、三件单品，就是一套从节日市集穿到新年聚餐都合适的造型。讲讲直筒版型为什么好穿、敞开穿的大衣怎样拉出纵向线条，以及同色鞋包的取舍。";
const PARAGRAPHS = [
  "节日前后的邀请总是突然多起来：下班后的聚餐、周末的市集、家里的团圆饭。与其每次临时翻衣柜，不如备一套随手就能穿的造型：酒红色高领粗针织连衣裙，外搭黑色长款羊毛大衣，脚上一双黑色皮质长筒靴，手里一只黑色小手包。三种颜色、三件主体单品，从傍晚的市集走到室内的饭桌都不违和。",
  "粗针织自带体积感，直筒的廓形让它垂顺地落下去，不贴身也不蓬起，穿着时活动很自如。高领把颈部收住，冬天不戴围巾也暖和。裙长落在小腿中部，配长筒靴时只在膝下露出一点，既不笨重，也不会显得单薄。",
  "扣起来的长大衣是一件罩子，敞开穿则是两条竖线：两侧的黑色把中间的酒红夹出来，视觉上人被拉长了。走动时大衣下摆随着步伐摆动，照片里也比静止站立更有精神。手包选小号的，夹在腋下或握在手里，不抢造型的重点。",
];
const DRAFT = ["{{图:cover|节日市集里的造型}}", ...PARAGRAPHS.slice(0, 1), "{{图:hero}}", "## 为什么选直筒版型", PARAGRAPHS[1], "{{图:square|方形配图}}", "## 大衣为什么要敞开穿", PARAGRAPHS[2]].join("\n\n");
const LOCK = "以参考图中的模特为同一人物";

test("the whole flow through the CLI", async (t) => {
  const ws = tempDir("cli");
  const studio = join(ws, "ootd-studio");
  let issueId;
  let dir;

  await t.test("pick writes a brief, a plan and the issue state", async () => {
    const r = await cli(ws, ["pick", "--date", "2026-12-15", "--count", "5"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.json.issueId, /^\d{4}-\d{2}-\d{2}-[a-z]\d\d$/);
    issueId = r.json.issueId;
    dir = r.json.dir;
    assert.equal(r.json.shortlist.length, 5);
    assert.equal(r.json.chosen.rank, 1);
    for (const file of ["brief.json", "brief.md", "plan.md", "issue.json"]) assert.ok(existsSync(join(dir, file)), file);
    const markdown = readFileSync(join(dir, "plan.md"), "utf8") + readFileSync(join(dir, "brief.md"), "utf8");
    assert.match(markdown, /选题候选/);
    assert.match(markdown, /红线/);
    assert.match(markdown, /不写「最」「第一」/);
    assert.match(markdown, /档位：街拍档（主流街拍的尺度和姿态）/);
    assert.match(markdown, /图片按主流街拍的尺度/);
    assert.doesNotMatch(markdown, /裙长及膝或更长/);
    assert.equal(r.json.profile, "street");
    assert.equal(r.json.profileName, "街拍档");
    assert.equal(readJson(join(dir, "issue.json")).stage, "picked");
    for (const candidate of readJson(join(dir, "issue.json")).shortlist) {
      const sum = candidate.reasons.filter((x) => /^[+-]\d+/.test(x)).map((x) => Number(/^([+-]\d+)/.exec(x)[1])).reduce((a, b) => a + b, 0);
      assert.equal(sum, candidate.score);
    }
  });

  await t.test("the same issue is not picked twice without --force", async () => {
    const r = await cli(ws, ["pick"]);
    assert.equal(r.code, 2);
    assert.match(r.json.usage, /已经存在/);
  });

  await t.test("persona init writes a fictional adult and a guarded reference prompt", async () => {
    const r = await cli(ws, ["persona", "init"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.persona.fictional, true);
    assert.equal(r.json.persona.age, 26);
    assert.equal(checkPrompt(r.json.referencePrompt, { ratio: "3:4" }).ok, true);
    assert.equal(existsSync(join(studio, "persona.json")), true);
    assert.equal((await cli(ws, ["persona", "init"])).code, 2);
    const custom = await cli(ws, ["persona", "init", "--force", "--name", "阿青", "--age", "31", "--hair", "低马尾"]);
    assert.equal(custom.code, 0);
    assert.equal(custom.json.persona.age, 31);
    assert.equal(custom.json.persona.name, "阿青");
    const bad = await cli(ws, ["persona", "init", "--force", "--age", "17"]);
    assert.equal(bad.code, 2);
    assert.match(bad.json.usage, /25–40/);
    const shown = await cli(ws, ["persona", "show"]);
    assert.equal(shown.json.check.ok, true);
  });

  await t.test("a locked plan needs a reference face first", async () => {
    const r = await cli(ws, ["shots", "--set", "lite"]);
    assert.equal(r.code, 2);
    assert.match(r.json.usage, /定妆照/);
  });

  await t.test("a reference picture must pass the image check and be traceable", async () => {
    write(join(dir, "bare.png"), synthetic(960, 1280, { label: false, xmp: false }));
    const unlabelled = await cli(ws, ["persona", "set-reference", join(dir, "bare.png"), "--invocation", "258265585362989056"]);
    assert.equal(unlabelled.code, 3);
    assert.equal(unlabelled.json.check.status, "fail");
    assert.match(unlabelled.json.gate, /未通过体检/);
    write(join(dir, "ref.png"), synthetic(960, 1280));
    const noId = await cli(ws, ["persona", "set-reference", join(dir, "ref.png")]);
    assert.equal(noId.code, 2);
    assert.match(noId.json.usage, /--invocation/);
    const own = await cli(ws, ["persona", "set-reference", join(dir, "ref.png"), "--user-photo"]);
    assert.equal(own.code, 2);
    assert.match(own.json.usage, /consent/);
    const r = await cli(ws, ["persona", "set-reference", join(dir, "ref.png"), "--invocation", "258265585362989056"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.reference.origin, "generate_image");
    assert.equal(r.json.reference.invocationId, "258265585362989056");
    assert.equal(r.json.reference.workspacePath, "ootd-studio/persona/reference.png");
    assert.equal(existsSync(join(studio, "persona", "reference.png")), true);
    assert.deepEqual(readFileSync(join(studio, "persona", "reference.png")), readFileSync(join(dir, "ref.png")));
    const consented = await cli(ws, ["persona", "set-reference", join(dir, "ref.png"), "--user-photo", "--consent", "written"]);
    assert.equal(consented.code, 0);
    assert.equal(consented.json.reference.consent, "written");
    const shown = await cli(ws, ["persona", "show"]);
    assert.equal(shown.json.check.ok, true);
  });

  await t.test("shots builds a guarded plan with the identity lock", async () => {
    const r = await cli(ws, ["shots", "--set", "lite"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.json.shots.map((s) => s.id), ["cover", "square", "hero", "detail"]);
    assert.equal(r.json.guard.ok, true);
    assert.equal(r.json.identityLock, true);
    assert.equal(r.json.reference, "ootd-studio/persona/reference.png");
    for (const shot of r.json.shots) assert.equal(shot.prompt.includes(LOCK), shot.id !== "detail", shot.id);
    const saved = readJson(join(dir, "shots.json"));
    assert.equal(saved.shots.length, 4);
    assert.equal(readJson(join(dir, "issue.json")).stage, "planned");
  });

  await t.test("status lists what is missing", async () => {
    const r = await cli(ws, ["status"]);
    assert.equal(r.code, 0);
    assert.equal(r.json.ready, false);
    assert.equal(r.json.missing.length, 4);
    assert.equal(r.json.identityLock, true);
  });

  await t.test("check refuses the wrong shape and accepts the planned one", async () => {
    writeShots(join(dir, "raw"));
    const wrong = await cli(ws, ["check", "square", join(dir, "raw", "hero.png")]);
    assert.equal(wrong.code, 3);
    assert.equal(wrong.json.status, "fail");
    assert.equal(wrong.json.checks.find((c) => c.id === "ratio").status, "fail");
    assert.equal(wrong.json.attempt, 1, "a picture that fails the check is still a generated picture");
    const missing = await cli(ws, ["check", "cover", join(dir, "raw", "nope.png")]);
    assert.equal(missing.code, 3);
    assert.equal(missing.json.attempt, 0, "a file that cannot be read is not an attempt");
    const unknown = await cli(ws, ["check", "nope", join(dir, "raw", "cover.png")]);
    assert.equal(unknown.code, 2);
    const one = await cli(ws, ["check", "cover"]);
    assert.equal(one.code, 2);
    const r = await cli(ws, ["check", "cover", join(dir, "raw", "cover.png")]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.status, "pass");
    assert.equal(r.json.attempt, 1);
    assert.equal(r.json.maxAttempts, 3);
    const again = await cli(ws, ["check", "cover", join(dir, "raw", "cover.png")]);
    assert.equal(again.json.attempt, 1, "checking the same unchanged file is not a new attempt");
    assert.equal((await cli(ws, ["check", "cover", join(dir, "raw", "hero.png")])).json.attempt, 2);
    assert.equal((await cli(ws, ["check", "cover", join(dir, "raw", "cover.png")])).json.attempt, 2, "going back to an earlier picture adds no attempt");
  });

  await t.test("a failed review produces a reinforced prompt for the next attempt", async () => {
    const noNote = await cli(ws, ["review", "cover", "--verdict", "fail", "--reasons", "coverage"]);
    assert.equal(noNote.code, 2);
    const badReason = await cli(ws, ["review", "cover", "--verdict", "fail", "--reasons", "nope", "--note", "x"]);
    assert.equal(badReason.code, 2);
    const badVerdict = await cli(ws, ["review", "cover", "--verdict", "maybe"]);
    assert.equal(badVerdict.code, 2);
    const r = await cli(ws, ["review", "cover", "--verdict", "fail", "--reasons", "coverage|pose", "--note", "裙长过短"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.json.reinforce, ["coverage", "pose"]);
    assert.deepEqual(r.json.reasons.map((x) => x.code), ["coverage", "pose"]);
    assert.equal(r.json.guard.ok, true);
    assert.match(r.json.prompt, /裙摆或裤脚盖过大腿中部/, "the street profile reinforces to the written-rule line");
    assert.doesNotMatch(r.json.prompt, /裙长及膝以下/, "not to the modest line");
    assert.equal(r.json.dropped, false);
    assert.match(r.json.next, /第 3 次/, "two pictures had been checked for cover before this failure");
    assert.equal(readJson(join(dir, "shots.json")).shots.find((s) => s.id === "cover").prompt, r.json.prompt);
    const status = await cli(ws, ["status"]);
    assert.match(status.json.missing.join(" "), /cover：目检未通过，待重新生成（已生成 2 次）/);
    assert.match(status.json.missing.join(" "), /square：体检未通过/);
    const tooEarly = await cli(ws, ["review", "detail", "--verdict", "pass"]);
    assert.equal(tooEarly.code, 2, "nothing was checked for detail yet");
  });

  await t.test("a new picture, checked and reviewed, is approved", async () => {
    write(join(dir, "raw", "cover-2.png"), synthetic(2016, 864, { shift: 12 }));
    const checked = await cli(ws, ["check", "cover", join(dir, "raw", "cover-2.png")]);
    assert.equal(checked.code, 0);
    assert.equal(checked.json.attempt, 3);
    const withReasons = await cli(ws, ["review", "cover", "--verdict", "pass", "--reasons", "pose"]);
    assert.equal(withReasons.code, 2);
    const r = await cli(ws, ["review", "cover", "--verdict", "pass", "--note", "端庄、同一张脸"]);
    assert.equal(r.code, 0);
    assert.equal(r.json.approved, true);
    for (const id of ["square", "hero", "detail"]) {
      assert.equal((await cli(ws, ["check", id, join(dir, "raw", `${id}.png`)])).code, 0, id);
      assert.equal((await cli(ws, ["review", id, "--verdict", "pass"])).json.approved, true, id);
    }
    const status = await cli(ws, ["status"]);
    assert.equal(status.json.ready, true);
    assert.deepEqual(status.json.missing, []);
    assert.deepEqual(status.json.shots.map((s) => `${s.id}:${s.check}/${s.review}/${s.attempts}`), ["cover:pass/pass/3", "square:pass/pass/2", "hero:pass/pass/1", "detail:pass/pass/1"]);
  });

  await t.test("guard judges titles, summaries and bodies", async () => {
    const superlative = await cli(ws, ["guard", "--part", "title", "--text", "最美的穿搭"]);
    assert.equal(superlative.code, 3);
    assert.equal(superlative.json.errors[0].term, "最");
    const clean = await cli(ws, ["guard", "--part", "body", "--text", PARAGRAPHS.join("")]);
    assert.equal(clean.code, 0);
    assert.equal(clean.json.chars > 200, true);
    assert.equal((await cli(ws, ["guard", "--part", "summary", "--text", SUMMARY])).code, 0);
    assert.equal((await cli(ws, ["guard", "--part", "body", "--text", "太短"])).code, 3);
    assert.equal((await cli(ws, ["guard", "--part", "paragraph", "--text", "x"])).code, 2, "a known part is required");
    assert.equal((await cli(ws, ["guard", "--part", "title"])).code, 2, "file or text is required");
    write(join(dir, "title.txt"), TITLE);
    const fromFile = await cli(ws, ["guard", "--part", "title", "--file", join(dir, "title.txt")]);
    assert.equal(fromFile.code, 0);
  });

  await t.test("finish refuses weak copy, bad references and repeats", async () => {
    const short = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY]);
    assert.equal(short.code, 3);
    assert.match(short.json.problems.join(" "), /缺少 --article/);
    const noTitle = await cli(ws, ["finish", "--summary", SUMMARY, "--article", join(dir, "x.md")]);
    assert.match(noTitle.json.problems.join(" "), /缺少 --title/);
    const absent = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(dir, "missing.md")]);
    assert.equal(absent.code, 2, "a missing draft file is a usage error, not a gate");
    assert.match(absent.json.usage, /找不到文件/);
    write(join(dir, "thin.md"), "太短的正文");
    const thin = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(dir, "thin.md")]);
    assert.equal(thin.code, 3);
    assert.match(thin.json.problems.join(" "), /body/);
    write(join(dir, "draft.md"), DRAFT);
    const clickbait = await cli(ws, ["finish", "--title", "震惊！最美穿搭", "--summary", SUMMARY, "--article", join(dir, "draft.md")]);
    assert.equal(clickbait.code, 3);
    assert.equal(clickbait.json.gate, "文案未通过审核", "copy problems are named as copy problems");
    assert.match(clickbait.json.problems.join(" "), /title/);
    const badAlt = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(dir, "draft.md"), "--alt-titles", "全网第一的穿搭"]);
    assert.equal(badAlt.code, 3);
    assert.match(badAlt.json.problems.join(" "), /备选标题 1/);
    write(join(dir, "unapproved.md"), PARAGRAPHS.join("\n\n") + "\n\n{{图:walk}}");
    const walkRef = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(dir, "unapproved.md")]);
    assert.equal(walkRef.code, 3);
    assert.match(walkRef.json.problems.join(" "), /不是通过的图片/);
    write(join(dir, "caption.md"), DRAFT.replace("{{图:cover|节日市集里的造型}}", "{{图:cover|最美的大衣}}"));
    const caption = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(dir, "caption.md")]);
    assert.equal(caption.code, 3);
    assert.match(caption.json.problems.join(" "), /图注「最美的大衣」/);
    write(join(dir, "twice.md"), PARAGRAPHS.join("\n\n") + "\n\n{{图:hero}}\n\n{{图:hero}}");
    const twice = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(dir, "twice.md")]);
    assert.equal(twice.code, 3);
    assert.match(twice.json.problems.join(" "), /出现了两次/);
  });

  await t.test("finish assembles the issue and records it", async () => {
    const r = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(dir, "draft.md"), "--alt-titles", "冬天约会穿什么：直筒针织裙加长大衣|一条酒红针织裙，从平安夜穿到春节聚餐"]);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    assert.equal(r.json.title, TITLE);
    assert.equal(r.json.altTitles.length, 2);
    // Figures are numbered in the order the draft places them; the still life follows under 本期图集.
    assert.deepEqual(r.json.images, ["images/01-cover.png", "images/02-hero.png", "images/03-square.png", "images/04-detail.png"]);
    const article = readFileSync(join(dir, "article.md"), "utf8");
    assert.ok(article.startsWith(`# ${TITLE}\n`));
    assert.match(article, /^> 摘要：/m);
    assert.deepEqual([...article.matchAll(/^!\[图 (\d+)\]\((images\/[^)]+)\)$/gm)].map((m) => `${m[1]} ${m[2]}`), ["1 images/01-cover.png", "2 images/02-hero.png", "3 images/03-square.png", "4 images/04-detail.png"]);
    assert.match(article, /\*图 1：节日市集里的造型\*/);
    assert.doesNotMatch(article, /\{\{图/);
    assert.doesNotMatch(article, /\n{3,}/, "no runs of blank lines");
    assert.match(article, /## 本期图集/);
    assert.match(article, /配图由 AI 生成/);
    const pairs = [["01-cover.png", "cover-2.png"], ["02-hero.png", "hero.png"], ["03-square.png", "square.png"], ["04-detail.png", "detail.png"]];
    for (const [out, src] of pairs) assert.ok(readFileSync(join(dir, "images", out)).equals(readFileSync(join(dir, "raw", src))), `${out} is a byte-for-byte copy of ${src}`);
    assert.equal(existsSync(join(dir, "images", "01-cover.jpg")), false, "the first, rejected cover is not shipped");
    const report = readFileSync(join(dir, "compliance-report.md"), "utf8");
    assert.match(report, /《微信公众平台运营规范》3\.27/);
    assert.match(report, /《人工智能生成合成内容标识办法》第四条/);
    assert.match(report, /补强：coverage、pose/);
    assert.doesNotMatch(report, /T\d\d:\d\d:\d\d\.\d+Z/, "times are wall-clock");
    const checklist = readFileSync(join(dir, "publish-checklist.md"), "utf8");
    assert.match(checklist, /images\/01-cover\.png/);
    assert.match(checklist, /声明内容包含 AI 生成内容/);
    assert.match(checklist, /主流街拍的尺度/, "the street checklist");
    assert.match(checklist, /pick --profile modest/, "and the way back to the modest profile");
    assert.match(report, /档位：街拍档/, "the report names the profile");
    assert.match(report, /\| 吸睛度 \|/, "and carries the appeal column");
    assert.match(report, /\| cover \| 订阅号封面 \| 采用 \| pass \| pass \| pass \| pass \| - \|/, "the cover was approved without a score");
    assert.ok(r.json.weakCover.some((w) => w.startsWith("cover") && w.includes("还没有打分")), "an unscored cover is reported");
    assert.match(r.json.next, /补上吸睛度分数，低于 4 分的用 --vary 换姿态重出/);
    assert.equal(r.json.profile, "street");
    assert.deepEqual(r.json.previews, ["preview/cover-900x383.png", "preview/cover-square-383x383.png"]);
    const preview = decodeImage(readFileSync(join(dir, "preview", "cover-900x383.png")));
    assert.deepEqual([preview.format, preview.width, preview.height], ["png", 900, 383]);
    const square = decodeImage(readFileSync(join(dir, "preview", "cover-square-383x383.png")));
    assert.deepEqual([square.format, square.width, square.height], ["png", 383, 383]);
    // The square is the middle of the wide preview, pixel for pixel.
    const wideRgb = renderRgb(decodeImage(readFileSync(join(dir, "preview", "cover-900x383.png"))), 900, 383);
    const squareRgb = renderRgb(decodeImage(readFileSync(join(dir, "preview", "cover-square-383x383.png"))), 383, 383);
    for (const [x, y] of [[0, 0], [382, 0], [0, 382], [200, 190], [382, 382]]) {
      const wide = (y * 900 + x + 258) * 3, crop = (y * 383 + x) * 3;
      assert.deepEqual([...squareRgb.slice(crop, crop + 3)], [...wideRgb.slice(wide, wide + 3)], `${x},${y}`);
    }
    assert.equal(readJson(join(dir, "issue.json")).stage, "done");
    assert.equal(readJson(join(dir, "issue.json")).profile, "street");
    assert.equal(readJson(join(dir, "issue.json")).result.profile, "street");
    const history = readFileSync(join(studio, "history.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(history.length, 1);
    assert.equal(history[0].issueId, issueId);
    assert.equal(history[0].published, false);
    assert.equal(history[0].images, 4);
    assert.equal(history[0].profile, "street");
    assert.equal(existsSync(join(dir, "article.md.tmp")), false);
    assert.equal(readdirSync(dir).some((name) => name.endsWith(".tmp")), false);
  });

  await t.test("a finished issue is not finished twice unless forced", async () => {
    const args = ["--title", TITLE, "--summary", SUMMARY, "--article", join(dir, "draft.md")];
    const again = await cli(ws, ["finish", ...args]);
    assert.equal(again.code, 2);
    assert.match(again.json.usage, /已经交付/);
    const forced = await cli(ws, ["finish", ...args, "--force"]);
    assert.equal(forced.code, 0);
    assert.equal(readFileSync(join(studio, "history.jsonl"), "utf8").trim().split("\n").length, 2);
    const locked = await cli(ws, ["shots", "--set", "lite"]);
    assert.equal(locked.code, 2, "the plan of a finished issue is frozen");
  });

  await t.test("published marks the history entry", async () => {
    const r = await cli(ws, ["published", "--issue", issueId]);
    assert.equal(r.code, 0);
    assert.match(r.json.publishedAt, /^\d{4}-\d{2}-\d{2}$/);
    const rows = readFileSync(join(studio, "history.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(rows.filter((row) => row.published).length, 2, "both entries of the forced re-finish");
    const unknown = await cli(ws, ["published", "--issue", "2026-01-01-zzz"]);
    assert.equal(unknown.code, 2);
    assert.equal((await cli(ws, ["published", "--issue", "not-an-id"])).code, 2);
  });

  await t.test("the next day's pick avoids the look that was just used", async () => {
    const used = readJson(join(dir, "issue.json")).brief.look.name;
    const r = await cli(ws, ["pick", "--date", "2026-12-16", "--count", "6"]);
    assert.equal(r.code, 0, r.stderr);
    assert.notEqual(r.json.issueId, issueId);
    assert.ok(r.json.issueId.startsWith("2026-12-16-"));
    assert.equal(r.json.shortlist.some((c) => c.lookName === used), false, `${used} was used yesterday`);
    assert.equal((await cli(ws, ["pick", "--date", "2026-13-40"])).code, 2);
    // A date with no issue yet, so only the choice check can refuse it.
    const tropical = await cli(ws, ["pick", "--date", "2026-12-23", "--climate", "tropical"]);
    assert.equal(tropical.code, 2);
    assert.match(tropical.json.usage, /--climate 只能是/);
    assert.equal((await cli(ws, ["guard", "--part", "paragraph", "--text", "x"])).code, 2);
    // Chinese arguments arrive intact (checked in a separate studio, so the workspace persona keeps its reference).
    const elsewhere = tempDir("persona-args");
    const reinit = await cli(ws, ["persona", "init", "--age", "30", "--hair", "低马尾", "--studio", elsewhere]);
    assert.equal(reinit.code, 0, reinit.stderr);
    assert.equal(reinit.json.persona.hair, "低马尾");
    assert.equal((await cli(ws, ["persona", "show", "--studio", elsewhere])).json.persona.age, 30);
  });

  await t.test("a dated pick follows the calendar", async () => {
    const r = await cli(ws, ["pick", "--date", "2027-02-06"]);
    assert.equal(r.code, 0);
    const brief = readJson(join(r.json.dir, "brief.json"));
    assert.equal(brief.event.name, "春节");
    assert.equal(brief.weekdayName, "周六");
    assert.match(readFileSync(join(r.json.dir, "brief.md"), "utf8"), /春节（今天）/);
    const uncovered = await cli(ws, ["pick", "--date", "2029-05-01"]);
    assert.equal(uncovered.code, 0);
    assert.match(uncovered.json.calendarNote, /2026–2028/);
  });

  await t.test("plans without the lock, with custom shots, and in another studio", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-17"]);
    const plan = await cli(ws, ["shots", "--set", "mini", "--no-lock", "--issue", picked.json.issueId]);
    assert.equal(plan.code, 0, plan.stderr);
    assert.equal(plan.json.identityLock, false);
    assert.equal(plan.json.shots.length, 3);
    assert.ok(plan.json.shots.every((s) => !s.prompt.includes(LOCK)));
    const custom = await cli(ws, ["shots", "--kinds", "cover|hero", "--issue", picked.json.issueId]);
    assert.equal(custom.code, 0);
    assert.deepEqual(custom.json.shots.map((s) => s.id), ["cover", "hero"]);
    assert.equal((await cli(ws, ["shots", "--kinds", "cover|bogus", "--issue", picked.json.issueId])).code, 2);
    assert.equal((await cli(ws, ["shots", "--set", "huge", "--issue", picked.json.issueId])).code, 2);
    assert.equal((await cli(ws, ["shots", "--issue", "2026-01-01-w01"])).code, 2, "no such issue");
    const elsewhere = tempDir("elsewhere");
    const other = await cli(ws, ["pick", "--studio", elsewhere]);
    assert.equal(other.code, 0);
    assert.ok(existsSync(join(elsewhere, other.json.issueId, "issue.json")));
  });

  await t.test("a shot is dropped after three failed attempts; a required one blocks the issue", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-18"]);
    assert.equal((await cli(ws, ["shots", "--set", "mini", "--no-lock", "--issue", picked.json.issueId])).code, 0);
    const plan = picked.json.issueId;
    const raw = join(picked.json.dir, "raw");
    writeShots(raw);
    for (let round = 1; round <= 3; round++) {
      write(join(raw, `detail-${round}.png`), synthetic(960, 960, { shift: round * 7 }));
      assert.equal((await cli(ws, ["check", "detail", join(raw, `detail-${round}.png`), "--issue", plan])).code, 0);
      const review = await cli(ws, ["review", "detail", "--verdict", "fail", "--reasons", "text", "--note", `第 ${round} 次仍有乱码`, "--issue", plan]);
      assert.equal(review.code, 0, `detail round ${round}`);
      assert.equal(review.json.attempt, round);
      if (round < 3) assert.equal(review.json.dropped, false);
      else {
        assert.equal(review.json.dropped, true);
        assert.equal((await cli(ws, ["status", "--issue", plan])).json.shots.find((s) => s.id === "detail").dropped, true);
      }
    }
    for (const id of ["cover", "hero"]) assert.equal((await cli(ws, ["review", id, "--verdict", "pass", "--note", "ok", "--issue", plan])).code, 2, `${id} was never checked`);
    for (let round = 1; round <= 3; round++) {
      write(join(raw, `hero-${round}.png`), synthetic(960, 1280, { shift: round * 7 }));
      assert.equal((await cli(ws, ["check", "hero", join(raw, `hero-${round}.png`), "--issue", plan])).code, 0);
      const review = await cli(ws, ["review", "hero", "--verdict", "fail", "--reasons", "hands", "--note", "手指不对", "--issue", plan]);
      if (round < 3) assert.equal(review.code, 0);
      else {
        assert.equal(review.code, 3);
        assert.equal(review.json.dropped, true);
        assert.match(review.json.gate, /不能交付/);
      }
    }
    const status = await cli(ws, ["status", "--issue", plan]);
    assert.equal(status.json.ready, false);
    assert.match(status.json.missing.join(" "), /hero：已放弃/);
    assert.match(status.json.missing.join(" "), /detail：已放弃/);
    write(join(picked.json.dir, "draft.md"), DRAFT);
    const blocked = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(picked.json.dir, "draft.md"), "--issue", plan]);
    assert.equal(blocked.code, 3);
    assert.match(blocked.json.problems.join(" "), /必需镜头 hero/);
    assert.match(blocked.json.problems.join(" "), /封面镜头/);
  });

  await t.test("finish needs three approved pictures, unchanged since their check", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-19"]);
    assert.equal((await cli(ws, ["shots", "--set", "mini", "--no-lock", "--issue", picked.json.issueId])).code, 0);
    const plan = picked.json.issueId;
    const raw = join(picked.json.dir, "raw");
    writeShots(raw);
    for (const id of ["cover", "hero"]) {
      assert.equal((await cli(ws, ["check", id, join(raw, `${id}.png`), "--issue", plan])).code, 0);
      assert.equal((await cli(ws, ["review", id, "--verdict", "pass", "--issue", plan])).code, 0);
    }
    // Checking a new picture of an already approved shot withdraws the earlier review.
    write(join(raw, "hero-2.png"), synthetic(960, 1280, { shift: 15 }));
    assert.equal((await cli(ws, ["check", "hero", join(raw, "hero-2.png"), "--issue", plan])).code, 0);
    let status = await cli(ws, ["status", "--issue", plan]);
    assert.equal(status.json.shots.find((s) => s.id === "hero").approved, false);
    assert.match(status.json.missing.join(" "), /hero：等待目检/);
    assert.equal((await cli(ws, ["review", "hero", "--verdict", "pass", "--issue", plan])).code, 0);
    write(join(picked.json.dir, "draft.md"), DRAFT.replace("{{图:square|方形配图}}", ""));
    const args = ["--title", TITLE, "--summary", SUMMARY, "--article", join(picked.json.dir, "draft.md"), "--issue", plan];
    const few = await cli(ws, ["finish", ...args]);
    assert.equal(few.code, 3);
    assert.match(few.json.problems.join(" "), /通过的图片只有 2 张，至少需要 3 张/);
    // Three approved pictures, but one file changed after its check.
    assert.equal((await cli(ws, ["check", "detail", join(raw, "detail.png"), "--issue", plan])).code, 0);
    assert.equal((await cli(ws, ["review", "detail", "--verdict", "pass", "--issue", plan])).code, 0);
    assert.equal((await cli(ws, ["status", "--issue", plan])).json.ready, true);
    write(join(raw, "detail.png"), synthetic(960, 960, { shift: 41 }));
    const changed = await cli(ws, ["finish", ...args]);
    assert.equal(changed.code, 3);
    assert.match(changed.json.problems.join(" "), /镜头 detail 的图片在体检之后被改动过/);
    assert.equal(existsSync(join(picked.json.dir, "images")), false, "a refused issue ships nothing");
    assert.equal(readJson(join(picked.json.dir, "issue.json")).stage, "planned");
  });

  await t.test("ready needs a cover, not just three approved pictures", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-21"]);
    assert.equal((await cli(ws, ["shots", "--set", "standard", "--no-lock", "--issue", picked.json.issueId])).code, 0);
    const raw = join(picked.json.dir, "raw");
    writeShots(raw);
    for (const id of ["hero", "walk", "half"]) {
      assert.equal((await cli(ws, ["check", id, join(raw, `${id}.png`), "--issue", picked.json.issueId])).code, 0);
      assert.equal((await cli(ws, ["review", id, "--verdict", "pass", "--issue", picked.json.issueId])).code, 0);
    }
    const status = await cli(ws, ["status", "--issue", picked.json.issueId]);
    assert.equal(status.json.shots.filter((s) => s.approved).length, 3);
    assert.equal(status.json.ready, false, "neither cover nor square is approved");
    assert.equal((await cli(ws, ["review", "cover", "--verdict", "pass", "--issue", picked.json.issueId])).code, 2, "cover was never checked");
    assert.equal((await cli(ws, ["check", "square", join(raw, "square.png"), "--issue", picked.json.issueId])).code, 0);
    assert.equal((await cli(ws, ["review", "square", "--verdict", "pass", "--issue", picked.json.issueId])).code, 0);
    const withSquare = await cli(ws, ["status", "--issue", picked.json.issueId]);
    assert.equal(withSquare.json.shots.filter((s) => s.approved).length, 4);
    assert.equal(withSquare.json.ready, false, "the wide cover is a required shot of its own");
    assert.match(withSquare.json.missing.join(" "), /cover：还没有生成并体检/);
  });

  await t.test("a custom plan without any cover is never ready", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-22"]);
    const kinds = "hero|walk|half|detail";
    assert.equal((await cli(ws, ["shots", "--kinds", kinds, "--no-lock", "--issue", picked.json.issueId])).code, 0);
    const raw = join(picked.json.dir, "raw");
    writeShots(raw);
    for (const id of kinds.split("|")) {
      assert.equal((await cli(ws, ["check", id, join(raw, `${id}.png`), "--issue", picked.json.issueId])).code, 0);
      assert.equal((await cli(ws, ["review", id, "--verdict", "pass", "--issue", picked.json.issueId])).code, 0);
    }
    const status = await cli(ws, ["status", "--issue", picked.json.issueId]);
    assert.equal(status.json.shots.filter((s) => s.approved).length, 4);
    assert.equal(status.json.ready, false, "four approved pictures but no cover among them");
    write(join(picked.json.dir, "draft.md"), PARAGRAPHS.join("\n\n"));
    const refused = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(picked.json.dir, "draft.md"), "--issue", picked.json.issueId]);
    assert.equal(refused.code, 3);
    assert.match(refused.json.problems.join(" "), /封面镜头（cover 或 square）没有一张通过/);
  });

  await t.test("a plan whose prompt would not pass the guard is refused", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-20"]);
    const file = join(picked.json.dir, "issue.json");
    const issue = readJson(file);
    issue.brief.look.outfit = `${issue.brief.look.outfit}，性感紧身超短裙`;
    write(file, JSON.stringify(issue));
    const r = await cli(ws, ["shots", "--set", "mini", "--no-lock", "--issue", picked.json.issueId]);
    assert.equal(r.code, 3);
    assert.equal(r.json.guard.ok, false);
    assert.equal(r.json.guard.shots.find((s) => s.id === "hero").ok, false);
    assert.match(r.json.guard.shots.find((s) => s.id === "hero").errors.map((e) => e.message).join(" "), /性感/);
    assert.equal(r.json.guard.shots.find((s) => s.id === "detail").ok, true, "the still life carries no outfit text");
    assert.match(r.json.next, /不能生成/);
  });

  await t.test("appeal scores are recorded, a low score is flagged, and --vary moves to the next pose", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-23"]);
    const plan = picked.json.issueId;
    const raw = join(picked.json.dir, "raw");
    const shots = await cli(ws, ["shots", "--set", "mini", "--issue", plan]);
    assert.equal(shots.code, 0, shots.stderr);
    const before = shots.json.shots.find((s) => s.id === "cover");
    assert.equal(before.poses, 3);
    writeShots(raw);
    assert.equal((await cli(ws, ["check", "cover", join(raw, "cover.png"), "--issue", plan])).code, 0);
    // Passing without a score is allowed, but the shot that decides the open rate is asked for one.
    const unscored = await cli(ws, ["review", "cover", "--verdict", "pass", "--note", "ok", "--issue", plan]);
    assert.equal(unscored.json.approved, true);
    assert.equal(unscored.json.appeal, null);
    assert.match(unscored.json.next, /补上吸睛度/);
    let status = await cli(ws, ["status", "--issue", plan]);
    assert.deepEqual(status.json.unscored, ["cover"]);
    assert.equal(status.json.shots.find((s) => s.id === "cover").appeal, null);
    for (const [value, message] of [["0", /1 到 5 的整数/], ["6", /1 到 5 的整数/], ["-1", /1 到 5 的整数/], ["3.5", /需要整数/]]) {
      const bad = await cli(ws, ["review", "cover", "--verdict", "pass", "--appeal", value, "--issue", plan]);
      assert.equal(bad.code, 2, `appeal ${value}`);
      assert.match(bad.json.usage, message);
    }
    const low = await cli(ws, ["review", "cover", "--verdict", "pass", "--appeal", "3", "--note", "脸偏暗", "--issue", plan]);
    assert.equal(low.json.approved, true);
    assert.equal(low.json.appeal, 3);
    assert.match(low.json.next, /吸睛度 3 分，低于 4 分/);
    status = await cli(ws, ["status", "--issue", plan]);
    assert.equal(status.json.weak.length, 1);
    assert.match(status.json.weak[0], /^cover 吸睛度 3 分/);
    assert.match(status.json.weak[0], /--verdict pass --appeal 3 --vary/);
    // The same picture reviewed again without a score keeps the score it has.
    assert.equal((await cli(ws, ["review", "cover", "--verdict", "pass", "--note", "ok", "--issue", plan])).json.appeal, 3);
    // A still life is not scored.
    assert.equal((await cli(ws, ["check", "detail", join(raw, "detail.png"), "--issue", plan])).code, 0);
    const detail = await cli(ws, ["review", "detail", "--verdict", "pass", "--issue", plan]);
    assert.equal(detail.json.appeal, null);
    assert.doesNotMatch(detail.json.next, /吸睛度/);
    // Compliant but not striking: the picture is set aside and the plan moves to the next pose.
    const varied = await cli(ws, ["review", "cover", "--verdict", "pass", "--appeal", "3", "--vary", "--note", "换一个姿态", "--issue", plan]);
    assert.equal(varied.code, 0, varied.stderr);
    assert.equal(varied.json.varied, true);
    assert.equal(varied.json.approved, false);
    assert.equal(varied.json.variant, before.variant + 1);
    assert.equal(varied.json.poseIndex, (before.variant + 1) % 3);
    assert.equal(varied.json.guard.ok, true);
    assert.match(varied.json.next, /raw\/cover-v2\.jpg/);
    assert.deepEqual(varied.json.previous, { variant: before.variant, appeal: 3, file: join(raw, "cover.png") });
    status = await cli(ws, ["status", "--issue", plan]);
    assert.equal(status.json.shots.find((s) => s.id === "cover").approved, false);
    assert.match(status.json.missing.join(" "), /cover：已换姿态，等待重新生成并体检/);
    assert.deepEqual(status.json.weak, []);
    const saved = readJson(join(picked.json.dir, "shots.json")).shots.find((s) => s.id === "cover");
    assert.equal(saved.prompt, varied.json.prompt);
    assert.equal(saved.appeal, null, "a superseded picture lends no score to the shot");
    // The new picture turns out worse: checking the old file again restores it without spending an attempt.
    assert.equal((await cli(ws, ["check", "cover", join(raw, "cover.png"), "--issue", plan])).code, 0);
    const back = await cli(ws, ["review", "cover", "--verdict", "pass", "--appeal", "4", "--note", "用回第一张", "--issue", plan]);
    assert.equal(back.json.approved, true);
    status = await cli(ws, ["status", "--issue", plan]);
    assert.deepEqual([status.json.shots.find((s) => s.id === "cover")].map((s) => `${s.attempts}/${s.approved}/${s.appeal}`), ["1/true/4"]);
    const withFail = await cli(ws, ["review", "cover", "--verdict", "fail", "--vary", "--note", "x", "--issue", plan]);
    assert.equal(withFail.code, 2);
    assert.match(withFail.json.usage, /--vary 只和 --verdict pass 一起用/);
    // The hero reaches its three attempts: then --vary keeps the picture instead of spending a fourth.
    const heroBefore = readJson(join(picked.json.dir, "shots.json")).shots.find((s) => s.id === "hero");
    assert.equal((await cli(ws, ["check", "hero", join(raw, "hero.png"), "--issue", plan])).code, 0);
    for (const shift of [9, 18]) {
      write(join(raw, `hero-${shift}.png`), synthetic(960, 1280, { shift }));
      assert.equal((await cli(ws, ["check", "hero", join(raw, `hero-${shift}.png`), "--issue", plan])).code, 0);
    }
    const last = await cli(ws, ["review", "hero", "--verdict", "pass", "--appeal", "2", "--vary", "--note", "想再换", "--issue", plan]);
    assert.equal(last.code, 0);
    assert.equal(last.json.varied, undefined);
    assert.equal(last.json.approved, true);
    assert.match(last.json.next, /不能再换姿态/);
    status = await cli(ws, ["status", "--issue", plan]);
    assert.equal(status.json.shots.find((s) => s.id === "hero").variant, heroBefore.variant, "the pose was not changed");
    assert.deepEqual(status.json.weak, [], "nothing left to spend is not listed as weak");
  });

  await t.test("the modest profile picks, plans and reports in the old margins", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-24", "--profile", "modest"]);
    assert.equal(picked.code, 0, picked.stderr);
    assert.equal(picked.json.profile, "modest");
    assert.equal(picked.json.profileName, "保守档");
    const plan = picked.json.issueId;
    assert.equal(readJson(join(picked.json.dir, "issue.json")).profile, "modest");
    const brief = readJson(join(picked.json.dir, "brief.json"));
    assert.equal(brief.profile, "modest");
    assert.equal(brief.look.level, undefined, "a modest look");
    for (const candidate of readJson(join(picked.json.dir, "issue.json")).shortlist) assert.notEqual(LOOKS.get(candidate.lookId).level, "street", candidate.lookName);
    assert.match(readFileSync(join(picked.json.dir, "brief.md"), "utf8"), /档位：保守档（高领、及膝、站姿、平视）/);
    const shots = await cli(ws, ["shots", "--set", "mini", "--issue", plan]);
    assert.equal(shots.json.profile, "modest");
    assert.match(shots.json.shots.find((s) => s.id === "cover").prompt, /着装整齐端庄，衣物不透光；姿态自然得体/);
    assert.equal(shots.json.shots.find((s) => s.id === "cover").poses, 1, "one pose in the modest profile");
    const full = await cli(ws, ["shots", "--set", "full", "--issue", plan]);
    assert.equal(full.code, 2);
    assert.match(full.json.usage, /保守档没有这种镜头/);
    // The same issue can be re-planned in the street profile and back.
    const street = await cli(ws, ["shots", "--set", "full", "--profile", "street", "--issue", plan]);
    assert.equal(street.code, 0, street.stderr);
    assert.equal(street.json.shots.length, 8);
    assert.match(street.json.shots.find((s) => s.id === "cover").prompt, /衣着完整合体，面料不透明/);
    assert.equal(readJson(join(picked.json.dir, "issue.json")).profile, "street");
    const again = await cli(ws, ["shots", "--set", "mini", "--profile", "modest", "--issue", plan]);
    assert.equal(again.json.profile, "modest");
    // A street-level look put into a modest issue is warned about, never silently planned.
    const file = join(picked.json.dir, "issue.json");
    const issue = readJson(file);
    issue.brief.look = { ...issue.brief.look, outfit: LOOKS.get("w17").outfit, detail: LOOKS.get("w17").detail };
    write(file, JSON.stringify(issue));
    const warned = await cli(ws, ["shots", "--set", "mini", "--issue", plan]);
    assert.equal(warned.code, 0);
    assert.ok(warned.json.guard.shots.find((s) => s.id === "hero").warnings.some((w) => w.term === "短裙"), "the short skirt is a warning in the modest profile");
    assert.equal(warned.json.guard.shots.find((s) => s.id === "hero").warnings[0].rule, "stzl-7-4");
    const lifted = await cli(ws, ["shots", "--set", "mini", "--profile", "street", "--issue", plan]);
    assert.equal(lifted.json.guard.shots.find((s) => s.id === "hero").warnings.length, 0, "and plain fashion wording in the street profile");
    const prompt = lifted.json.shots.find((s) => s.id === "hero").prompt;
    assert.match(prompt, /短裙/);
    const modest = await cli(ws, ["guard", "--prompt", "--text", prompt, "--ratio", "3:4", "--profile", "modest"]);
    assert.equal(modest.code, 0);
    assert.equal(modest.json.profile, "modest");
    assert.ok(modest.json.warnings.some((w) => w.term === "短裙"));
    const plain = await cli(ws, ["guard", "--prompt", "--text", prompt, "--ratio", "3:4"]);
    assert.equal(plain.json.profile, "street");
    assert.deepEqual(plain.json.warnings, []);
    assert.equal((await cli(ws, ["guard", "--prompt", "--text", prompt, "--ratio", "3:4", "--profile", "fancy"])).code, 2);
    // Finish in the modest profile: the report and the checklist say so.
    await cli(ws, ["shots", "--set", "mini", "--profile", "modest", "--issue", plan]);
    writeShots(join(picked.json.dir, "raw"));
    // A retry inside a modest issue is rebuilt with the modest wording and the modest reinforcement.
    assert.equal((await cli(ws, ["check", "hero", join(picked.json.dir, "raw", "hero.png"), "--issue", plan])).code, 0);
    const retry = await cli(ws, ["review", "hero", "--verdict", "fail", "--reasons", "coverage", "--note", "测试：领口偏低", "--issue", plan]);
    assert.equal(retry.code, 0, retry.stderr);
    assert.match(retry.json.prompt, /着装整齐端庄，衣物不透光；姿态自然得体/, "the tail follows the issue's profile");
    assert.ok(retry.json.prompt.endsWith("所有衣物穿着完整、扣好，领口高至锁骨上方，裙长及膝以下，外套合体地穿在身上。"), "and so does the reinforcement");
    assert.match(retry.json.next, /重新生成/);
    for (const id of ["cover", "hero", "detail"]) {
      assert.equal((await cli(ws, ["check", id, join(picked.json.dir, "raw", `${id}.png`), "--issue", plan])).code, 0, id);
      assert.equal((await cli(ws, ["review", id, "--verdict", "pass", "--appeal", "5", "--issue", plan])).code, 0, id);
    }
    write(join(picked.json.dir, "draft.md"), DRAFT.replace("{{图:square|方形配图}}", ""));
    const done = await cli(ws, ["finish", "--title", TITLE, "--summary", SUMMARY, "--article", join(picked.json.dir, "draft.md"), "--issue", plan]);
    assert.equal(done.code, 0, done.stderr || done.stdout);
    assert.equal(done.json.profile, "modest");
    const report = readFileSync(join(picked.json.dir, "compliance-report.md"), "utf8");
    assert.match(report, /档位：保守档/);
    assert.doesNotMatch(report, /本期按街拍档出图/);
    assert.match(report, /\| cover \| 订阅号封面 \| 采用 \| pass \| pass \| pass \| pass \| 5 \| 1\/1 \|/, "the score and the single pose are reported");
    const checklist = readFileSync(join(picked.json.dir, "publish-checklist.md"), "utf8");
    assert.match(checklist, /着装端庄/);
    assert.doesNotMatch(checklist, /pick --profile modest/);
    const rows = readFileSync(join(studio, "history.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(rows[rows.length - 1].profile, "modest");
  });

  await t.test("an issue planned before 0.2.0 carries no profile and is treated as modest", async () => {
    const picked = await cli(ws, ["pick", "--date", "2026-12-25"]);
    const plan = picked.json.issueId;
    const file = join(picked.json.dir, "issue.json");
    const issue = readJson(file);
    delete issue.profile;
    delete issue.brief.profile;
    write(file, JSON.stringify(issue));
    assert.equal((await cli(ws, ["status", "--issue", plan])).json.profile, "modest", "status reads an old issue as modest");
    const shots = await cli(ws, ["shots", "--set", "mini", "--issue", plan]);
    assert.equal(shots.code, 0, shots.stderr);
    assert.equal(shots.json.profile, "modest");
    assert.match(shots.json.shots.find((s) => s.id === "hero").prompt, /着装整齐端庄，衣物不透光；姿态自然得体/, "an old issue is re-planned with the margins it was picked in");
    assert.equal(readJson(join(picked.json.dir, "shots.json")).profile, "modest");
  });

  await t.test("usage errors name the problem", async () => {
    const cases = [
      [["bogus"], /没有命令/],
      [["pick", "--colour", "red"], /未知的参数/],
      [["pick", "--count"], /需要一个值/],
      [["pick", "--count", "five"], /整数/],
      [["pick", "--count", "--force"], /需要一个值/],
      [["pick", "--choose", "99"], /--choose/],
      [["review", "cover"], /--verdict/],
      [["check", "cover", join(dir, "x.png"), "extra"], /位置参数/],
      [["persona"], /persona 后面接/],
      [["persona", "dance"], /persona 后面接/],
      [["persona", "set-reference", "--invocation", "123456789"], /用法：persona set-reference/],
      [["shots", "--lock=maybe"], /不带值/],
      [["pick", "--profile", "fancy"], /--profile 只能是/],
      [["shots", "--profile", "loud"], /--profile 只能是/],
      [["review", "cover", "--verdict", "pass", "--appeal", "9"], /--appeal/],
      [["review", "cover", "--verdict", "pass", "--appeal", "four"], /整数/],
    ];
    for (const [args, pattern] of cases) {
      const r = await cli(ws, args);
      assert.equal(r.code, 2, `${args.join(" ")} -> ${r.stdout}`);
      assert.match(r.json.usage, pattern, args.join(" "));
      assert.equal(r.json.ok, false);
    }
    const help = await cli(ws, ["help"]);
    assert.equal(help.code, 0);
    assert.ok(help.stdout.startsWith("ootd.mjs <命令>"), "help is plain text");
    for (const word of ["pick", "shots", "check", "review", "status", "guard", "finish", "published", "persona", "coverage", "framing", "街拍档", "--appeal", "--vary", "--profile"]) assert.ok(help.stdout.includes(word), word);
  });
});

