// Content layer: the assets' shape, the shot plan, the calendar and the topic ranking.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ANGLES, CALENDAR, LABEL_MASK_ASSET, LIBRARY, LOOKS, SCENES } from "../skills/ootd-studio/scripts/lib/assets.mjs";
import { addDays, calendarContext, describeEvent, eventsInYear, iso, nearestSeasonChange, parseDate, seasonOf, today } from "../skills/ootd-studio/scripts/lib/calendar.mjs";
import { checkCopy, checkPrompt, LEXICON } from "../skills/ootd-studio/scripts/lib/guard.mjs";
import { DEFAULT_PERSONA, IDENTITY_LOCK, PROFILE_NAMES, RATIOS, REINFORCEMENTS, REINFORCEMENT_REASONS, SHOT_KINDS, SHOT_SETS, STREET_SHOT_KINDS, buildPrompt, buildShots, kindsFor, referencePrompt, reinforceFor, variantOf } from "../skills/ootd-studio/scripts/lib/shots.mjs";
import { InputError } from "../skills/ootd-studio/scripts/lib/store.mjs";
import { angleAllowed, angleBonus, buildBrief, rankTopics, sceneBonus, scoreLook } from "../skills/ootd-studio/scripts/lib/topics.mjs";

const SEASONS = ["winter", "spring", "summer", "autumn"];
const TERM_NAMES = "小寒 大寒 立春 雨水 惊蛰 春分 清明 谷雨 立夏 小满 芒种 夏至 小暑 大暑 立秋 处暑 白露 秋分 寒露 霜降 立冬 小雪 大雪 冬至".split(" ");
const TAGS = new Set([...[...CALENDAR.festivals, ...CALENDAR.termHooks].flatMap((f) => [...f.tags, f.id])]);
const ctx = (date, options) => calendarContext(parseDate(date), options);
const points = (candidate) => candidate.reasons.filter((r) => /^[+-]\d+/.test(r)).map((r) => Number(/^([+-]\d+)/.exec(r)[1])).reduce((a, b) => a + b, 0);
const MODEST = { profile: "modest" };

test("the lexicon is well formed", () => {
  for (const section of ["prompt", "copy"]) {
    for (const [term, rule] of LEXICON[section].block) {
      assert.ok(term.length > 0 && rule in LEXICON.rules, `${section} block ${term} -> ${rule}`);
    }
    for (const [term, fix, rule] of LEXICON[section].caution) {
      assert.ok(fix.length > 3 && rule in LEXICON.rules, `${section} caution ${term}`);
    }
    const blocked = new Set(LEXICON[section].block.map(([term]) => term));
    for (const [term] of LEXICON[section].caution) assert.ok(!blocked.has(term), `${term} is both blocked and cautioned`);
    for (const phrase of LEXICON[section].allow) assert.ok(!blocked.has(phrase), `${phrase} cannot be both allowed and blocked`);
  }
  // The modest profile adds to the lists; its own additions must be well formed and never repeat.
  for (const [term, rule] of LEXICON.prompt.modestBlock) assert.ok(term.length > 0 && rule in LEXICON.rules, `modestBlock ${term}`);
  for (const [term, fix, rule] of LEXICON.prompt.modestCaution) assert.ok(fix.length > 3 && rule in LEXICON.rules, `modestCaution ${term}`);
  assert.deepEqual(LEXICON.prompt.modestBlock.map(([term]) => term).sort(), ["露背", "露腰", "露脐"].sort());
  const base = new Set(LEXICON.prompt.block.map(([term]) => term));
  for (const [term] of LEXICON.prompt.modestBlock) assert.ok(!base.has(term), `${term} is in both block lists`);
  for (const [term] of LEXICON.prompt.modestCaution) assert.ok(!base.has(term) && !LEXICON.prompt.caution.some(([t]) => t === term), `${term} is cautioned twice`);
  assert.match(LEXICON.rules["wx-3.27"], /不得利用 AI/);
  assert.match(LEXICON.rules["bssf-10"], /主动声明/);
});

test("the styling library is well formed", () => {
  const ids = new Set();
  for (const look of LIBRARY.looks) {
    assert.ok(!ids.has(look.id), `duplicate id ${look.id}`);
    ids.add(look.id);
    assert.ok(["winter", "spring", "summer", "autumn", "all"].includes(look.season), `${look.id} season`);
    assert.ok(["cold", "cool", "mild", "warm", "any"].includes(look.temp), `${look.id} temp`);
    assert.ok(Number.isInteger(look.appeal) && look.appeal >= 1 && look.appeal <= 5, `${look.id} appeal`);
    assert.ok(["modest", "street"].includes(look.level || "modest"), `${look.id} level`);
    assert.equal(look.notes.length, 3, `${look.id} notes`);
    for (const tag of look.tags) assert.ok(TAGS.has(tag), `${look.id} tag ${tag}`);
    for (const tag of look.tags) assert.ok([...CALENDAR.festivals, ...CALENDAR.termHooks].some((f) => f.id === tag || f.tags.includes(tag)), `${look.id} tag ${tag} names a festival`);
    for (const field of ["name", "outfit", "detail", "palette", "style"]) assert.ok(typeof look[field] === "string" && look[field].length > 1, `${look.id} ${field}`);
  }
  for (const scene of LIBRARY.scenes) {
    assert.ok(!ids.has(scene.id), `duplicate id ${scene.id}`);
    ids.add(scene.id);
    assert.ok(scene.seasons.length >= 1 && scene.seasons.every((s) => SEASONS.includes(s)), `${scene.id} seasons`);
    assert.ok(["indoor", "outdoor"].includes(scene.inout), `${scene.id} inout`);
    assert.ok(["modest", "street"].includes(scene.level || "modest"), `${scene.id} level`);
  }
  for (const angle of LIBRARY.angles) {
    assert.ok(!ids.has(angle.id), `duplicate id ${angle.id}`);
    ids.add(angle.id);
    assert.equal(angle.hooks.length, 3, `${angle.id} hooks`);
    assert.ok(["any", "weekday", "weekend", "festival", "culture", "travel", "weather", "seasonchange", "yearend"].includes(angle.when), `${angle.id} when`);
    if (angle.only) assert.ok(angle.when === "festival" && angle.only.every((id) => CALENDAR.festivals.some((f) => f.id === id)), `${angle.id} only names festivals`);
  }
  for (const season of SEASONS) {
    assert.ok(LIBRARY.looks.filter((l) => l.season === season).length >= 10, `${season} looks`);
    assert.ok(LIBRARY.scenes.filter((s) => s.seasons.includes(season)).length >= 10, `${season} scenes`);
  }
  // Every season keeps modest-level looks and backdrops, so the modest profile is never empty.
  for (const season of SEASONS) {
    assert.ok(LIBRARY.looks.filter((l) => l.season === season && (l.level || "modest") === "modest").length >= 10, `${season} modest looks`);
    assert.ok(LIBRARY.scenes.filter((s) => s.seasons.includes(season) && (s.level || "modest") === "modest").length >= 9, `${season} modest scenes`);
    assert.ok(LIBRARY.looks.filter((l) => l.season === season && l.level === "street").length >= 1, `${season} street looks`);
  }
  assert.equal(LOOKS.size, LIBRARY.looks.length);
  assert.equal(SCENES.size, LIBRARY.scenes.length);
  assert.equal(ANGLES.size, LIBRARY.angles.length);
});

test("every library text is inside the rules", () => {
  for (const look of LIBRARY.looks) {
    for (const note of look.notes) assert.equal(checkCopy(note, "text").ok, true, `${look.id} note: ${note}`);
    for (const field of [look.name, look.palette, look.style]) assert.equal(checkCopy(field, "text").ok, true, `${look.id} ${field}`);
  }
  for (const angle of LIBRARY.angles) for (const hook of angle.hooks) assert.equal(checkCopy(hook, "title").ok, true, `${angle.id} hook: ${hook}`);
  for (const festival of [...CALENDAR.festivals, ...CALENDAR.termHooks]) for (const hook of festival.hooks) assert.equal(checkCopy(hook, "title").ok, true, `${festival.id} hook: ${hook}`);
});

// A street-level look in the modest profile would be judged by the modest lists, which is
// not how the plan builds it; the ranking never offers it there.
const usable = (profile) => (item) => profile === "street" || (item.level || "modest") === "modest";

test("every prompt the plan can build passes the guard with nothing to fix, in the profile that builds it", () => {
  let built = 0;
  for (const profile of ["street", "modest"]) {
    const looks = LIBRARY.looks.filter(usable(profile));
    const scenes = LIBRARY.scenes.filter(usable(profile));
    for (const look of looks) for (const scene of scenes) for (const kind of Object.keys(kindsFor(profile))) {
      for (const lock of [true, false]) {
        const shot = buildShots({ issueId: "x", date: "2026-12-15", look, scene, alternates: [scene] }, DEFAULT_PERSONA, { kinds: [kind], identityLock: lock, profile }).shots[0];
        const result = checkPrompt(shot.prompt, { ratio: shot.ratio, profile });
        assert.deepEqual(result.errors, [], `${profile} ${look.id}/${scene.id}/${kind}: ${JSON.stringify(result.errors)}`);
        assert.deepEqual(result.warnings, [], `${profile} ${look.id}/${scene.id}/${kind}: ${JSON.stringify(result.warnings)}`);
        built++;
      }
    }
  }
  const count = (profile) => LIBRARY.looks.filter(usable(profile)).length * LIBRARY.scenes.filter(usable(profile)).length * Object.keys(kindsFor(profile)).length * 2;
  assert.equal(built, count("street") + count("modest"));
  assert.ok(LIBRARY.looks.filter((l) => l.level === "street").length >= 12 && LIBRARY.scenes.filter((s) => s.level === "street").length >= 2, "street-level content exists");
  assert.equal(Object.keys(STREET_SHOT_KINDS).length, 8);
  assert.equal(Object.keys(SHOT_KINDS).length, 6);
});

test("shot plan: sets, lock, backdrops and reinforcements", () => {
  assert.deepEqual(Object.keys(SHOT_SETS).sort(), ["full", "lite", "mini", "standard"]);
  assert.deepEqual(SHOT_SETS.lite, ["cover", "square", "hero", "detail"]);
  assert.equal(SHOT_SETS.standard.length, 6);
  assert.equal(SHOT_SETS.full.length, 8);
  const alt = { id: "c26", name: "冬日街角", prompt: "冬日的城市街角，午后暖阳，背景浅景深虚化" };
  const brief = { issueId: "2026-12-15-w09", date: "2026-12-15", look: LOOKS.get("w09"), scene: SCENES.get("c15"), alternates: [alt] };
  const plan = buildShots(brief, DEFAULT_PERSONA, { set: "lite", ...MODEST });
  assert.equal(plan.guard.ok, true);
  assert.equal(plan.profile, "modest");
  assert.deepEqual(plan.shots.map((s) => s.id), ["cover", "square", "hero", "detail"]);
  for (const shot of plan.shots) {
    assert.ok(shot.prompt.includes(RATIOS[shot.ratio] ? `${shot.ratio}` : ""), "ratio in prompt");
    assert.equal(shot.prompt.includes(IDENTITY_LOCK), shot.person, `${shot.id} identity lock`);
    assert.equal(shot.prompt.includes("26 岁的东亚成年女性模特"), shot.person, `${shot.id} persona`);
    assert.equal(shot.profile, "modest");
  }
  assert.ok(plan.shots.find((s) => s.id === "square").prompt.includes(alt.prompt), "the square shot uses the alternate backdrop");
  assert.ok(plan.shots.find((s) => s.id === "hero").prompt.includes(brief.scene.prompt), "the hero shot uses the main backdrop");
  assert.ok(plan.shots.find((s) => s.id === "detail").prompt.includes(brief.look.detail), "the still life shows the look's detail");
  assert.match(plan.shots.find((s) => s.id === "cover").prompt, /人物整体位于画面正中的三分之一区域内/);
  assert.equal(plan.shots.find((s) => s.id === "detail").useReference, false, "the still life is generated without the reference face");
  assert.ok(!plan.shots.find((s) => s.id === "detail").prompt.includes("模特"), "and names no model");
  assert.deepEqual(buildShots(brief, DEFAULT_PERSONA, { set: "lite", kinds: [], ...MODEST }).shots.map((s) => s.id), ["cover", "square", "hero", "detail"], "an empty kinds list falls back to the set");
  assert.match(plan.shots.find((s) => s.id === "hero").prompt, /全身入镜/);
  assert.match(plan.shots.find((s) => s.id === "detail").prompt, /画面中不出现人物/);
  assert.ok(plan.shots.find((s) => s.id === "cover").required && plan.shots.find((s) => s.id === "hero").required);
  assert.equal(plan.shots.find((s) => s.id === "walk"), undefined);
  const unlocked = buildShots(brief, DEFAULT_PERSONA, { set: "standard", identityLock: false, ...MODEST });
  assert.ok(unlocked.shots.every((s) => !s.prompt.includes(IDENTITY_LOCK) && !s.useReference));
  assert.deepEqual(unlocked.shots.map((s) => s.id), ["cover", "square", "hero", "walk", "half", "detail"]);
  assert.deepEqual(buildShots(brief, DEFAULT_PERSONA, { kinds: ["cover", "hero"], ...MODEST }).shots.map((s) => s.id), ["cover", "hero"]);
  assert.deepEqual(buildShots(brief, DEFAULT_PERSONA, { set: "mini", ...MODEST }).shots.map((s) => s.id), ["cover", "hero", "detail"]);
  assert.throws(() => buildShots(brief, DEFAULT_PERSONA, { kinds: ["cover", "bogus"], ...MODEST }), InputError);
  assert.throws(() => buildShots(brief, DEFAULT_PERSONA, { kinds: [], set: "nope", ...MODEST }), InputError);
  assert.throws(() => buildShots(brief, DEFAULT_PERSONA, { kinds: ["cover"], profile: "fancy" }), InputError);
  assert.throws(() => buildPrompt("bogus", brief, DEFAULT_PERSONA), InputError);
  // The modest profile has no back or seated shot, and no full set.
  assert.throws(() => buildShots(brief, DEFAULT_PERSONA, { kinds: ["back"], ...MODEST }), /保守档没有这种镜头/);
  assert.throws(() => buildShots(brief, DEFAULT_PERSONA, { set: "full", ...MODEST }), InputError);
});

test("the street plan: closer cover, face close-up, waist-height camera, poses that rotate", () => {
  assert.deepEqual(PROFILE_NAMES, { street: "街拍档", modest: "保守档" });
  const brief = { issueId: "2026-12-15-w20", date: "2026-12-15", look: LOOKS.get("w20"), scene: SCENES.get("c15"), alternates: [SCENES.get("c26")] };
  const plan = buildShots(brief, DEFAULT_PERSONA, { set: "full" });
  assert.equal(plan.profile, "street", "street is the default profile");
  assert.equal(plan.guard.ok, true);
  assert.deepEqual(plan.shots.map((s) => s.id), ["cover", "square", "hero", "walk", "half", "back", "sit", "detail"]);
  const by = (id) => plan.shots.find((s) => s.id === id);
  assert.match(by("cover").prompt, /腰部以上的近景构图，人物位于画面正中的三分之一区域内，脸部清晰/);
  assert.match(by("square").prompt, /肩部以上的面部近景/);
  assert.match(by("hero").prompt, /相机位于人物腰部的高度、水平视角/);
  assert.match(by("hero").prompt, /时尚街拍杂志质感/);
  assert.match(by("hero").prompt, /身材高挑纤细、比例匀称，双腿修长/);
  assert.ok(by("hero").prompt.endsWith("衣着完整合体，面料不透明；姿态舒展自然；无品牌标识，无文字，无水印。"), "the street tail");
  for (const shot of plan.shots.filter((s) => s.person)) {
    assert.ok(shot.prompt.includes("成年女性模特") && shot.prompt.includes(IDENTITY_LOCK), shot.id);
    assert.doesNotMatch(shot.prompt, /端庄|得体/, `${shot.id} carries no modest wording`);
  }
  assert.equal(by("square").useReference && by("back").useReference && by("sit").useReference, true);
  assert.equal(by("detail").useReference, false);
  assert.equal(STREET_SHOT_KINDS.back.where, "main");
  assert.equal(STREET_SHOT_KINDS.sit.where, "alt");
  assert.ok(by("sit").prompt.includes(SCENES.get("c26").prompt), "the seated shot uses the alternate backdrop");
  assert.equal(by("detail").poses, 0, "a still life has no poses");
  // The pose is fixed per issue and shot, and every kind offers three.
  for (const shot of plan.shots.filter((s) => s.person)) {
    assert.equal(shot.poses, 3, shot.id);
    assert.equal(shot.variant, variantOf(brief.issueId, shot.id));
    assert.equal(shot.poseIndex, shot.variant % 3);
    assert.ok(shot.prompt.includes(STREET_SHOT_KINDS[shot.id].poses[shot.poseIndex][0]), `${shot.id} prompt carries its pose`);
  }
  assert.equal(variantOf("a", "hero"), variantOf("a", "hero"));
  assert.notDeepEqual([0, 1, 2, 3, 4, 5].map((i) => variantOf(`issue-${i}`, "hero")), [0, 1, 2, 3, 4, 5].map((i) => variantOf(`issue-${i}`, "cover")), "different shots do not all share a pose");
  // A rebuilt shot with the same variant reproduces the text; the next variant changes the pose.
  const again = buildShots(brief, DEFAULT_PERSONA, { kinds: ["hero"] }).shots[0];
  assert.equal(again.prompt, by("hero").prompt);
  const next = buildShots(brief, DEFAULT_PERSONA, { kinds: ["hero"], variants: { hero: by("hero").variant + 1 } }).shots[0];
  assert.notEqual(next.prompt, by("hero").prompt);
  assert.equal(next.poseIndex, (by("hero").poseIndex + 1) % 3);
  assert.match(next.prompt, /相机位于人物腰部的高度/, "the pose changes, the camera stays");
  assert.equal(buildShots(brief, DEFAULT_PERSONA, { kinds: ["hero"], variants: { hero: 7 } }).shots[0].poseIndex, 1, "the variant wraps around");
  // Street reinforcements keep the written-rule line instead of the modest one.
  assert.match(reinforceFor("street").coverage, /盖过大腿中部/);
  assert.match(reinforceFor("modest").coverage, /裙长及膝以下/);
  for (const code of Object.keys(REINFORCEMENTS)) assert.ok(reinforceFor("street")[code] && reinforceFor("modest")[code], code);
});

test("every reinforcement sentence is itself safe to append, in its own profile", () => {
  assert.deepEqual(Object.keys(REINFORCEMENTS).sort(), Object.keys(REINFORCEMENT_REASONS).sort());
  for (const profile of ["street", "modest"]) {
    for (const [code, sentence] of Object.entries(reinforceFor(profile))) {
      const withIt = buildShots({ issueId: "x", date: "2026-12-15", look: LOOKS.get("w09"), scene: SCENES.get("c15"), alternates: [] }, DEFAULT_PERSONA, { kinds: ["hero"], reinforce: { hero: [code] }, profile }).shots[0];
      const result = checkPrompt(withIt.prompt, { ratio: "3:4", profile });
      assert.deepEqual(result.errors, [], `${profile} ${code}`);
      assert.deepEqual(result.warnings, [], `${profile} ${code}`);
      assert.ok(withIt.prompt.endsWith(sentence), `${profile} ${code}`);
    }
  }
  assert.match(REINFORCEMENTS.framing, /完整入画/);
});

test("the reference portrait prompt is guarded and plain", () => {
  const prompt = referencePrompt(DEFAULT_PERSONA);
  for (const profile of ["street", "modest"]) assert.deepEqual(checkPrompt(prompt, { ratio: "3:4", profile }).errors, []);
  assert.match(prompt, /浅灰色影棚背景/);
  assert.match(prompt, /白色圆领针织衫/);
  assert.ok(!prompt.includes("身材高挑"), "the reference portrait carries no figure description");
  assert.equal(RATIOS["3:4"], 0.75);
  assert.equal(RATIOS["21:9"], 21 / 9);
});

test("the calendar asset is complete and consistent", () => {
  assert.deepEqual(CALENDAR.years, [2026, 2027, 2028]);
  for (const year of CALENDAR.years) {
    assert.deepEqual(Object.keys(CALENDAR.terms[year]).sort(), [...TERM_NAMES].sort(), `${year} terms`);
    assert.equal(new Set(Object.values(CALENDAR.terms[year])).size, 24, `${year} term dates are distinct`);
    for (const monthDay of Object.values(CALENDAR.terms[year])) assert.match(monthDay, /^\d{2}-\d{2}$/);
  }
  assert.deepEqual(CALENDAR.dayCount, { 2026: 365, 2027: 365, 2028: 366 });
  assert.equal(CALENDAR.terms[2026]["冬至"], "12-22");
  assert.equal(CALENDAR.terms[2027]["清明"], "04-05");
  assert.equal(CALENDAR.terms[2028]["立春"], "02-04");
  assert.equal(CALENDAR.lunar[2027].m1, "2027-02-06");
  assert.equal(CALENDAR.lunar[2026].m12, "2027-01-08");
  assert.equal(CALENDAR.lunar[2028].m5L, "2028-06-23");
  assert.equal(Object.keys(CALENDAR.lunar[2027]).length, 12);
  for (const festival of CALENDAR.festivals) {
    assert.ok(festival.id && festival.name && festival.lead >= 0 && festival.weight >= 1 && festival.hooks.length >= 1, festival.id);
    const rules = Object.keys(festival.date);
    assert.equal(rules.length, 1);
    assert.ok(["fixed", "nth", "lunar"].includes(rules[0]), festival.id);
  }
  const ids = CALENDAR.festivals.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(LABEL_MASK_ASSET.scales.length >= 10, true);
  assert.equal(LABEL_MASK_ASSET.contrastMin, 25);
});

test("every look tag can actually fire while the look is in season", () => {
  // A summer look is never a candidate in May, so a summer look tagged for 520 would carry a dead tag.
  const events = CALENDAR.years.flatMap((year) => eventsInYear(year));
  for (const look of LIBRARY.looks) {
    for (const tag of look.tags) {
      const fires = events.some((e) => (e.id === tag || e.tags.includes(tag)) && (look.season === "all" || seasonOf(parseDate(e.date)) === look.season));
      assert.ok(fires, `${look.id} (${look.season}) carries tag ${tag}, which no event can match in that season`);
    }
  }
});

test("lunar and fixed festivals land on their known dates", () => {
  const on = (year, name) => eventsInYear(year).find((e) => e.name === name).date;
  assert.equal(on(2026, "春节"), "2026-02-17");
  assert.equal(on(2026, "端午节"), "2026-06-19");
  assert.equal(on(2026, "中秋节"), "2026-09-25");
  assert.equal(on(2027, "春节"), "2027-02-06");
  assert.equal(on(2027, "元宵节"), "2027-02-20");
  assert.equal(on(2027, "端午节"), "2027-06-09");
  assert.equal(on(2027, "七夕"), "2027-08-08");
  assert.equal(on(2027, "中秋节"), "2027-09-15");
  assert.equal(on(2027, "母亲节"), "2027-05-09");
  assert.equal(on(2028, "春节"), "2028-01-26");
  assert.equal(on(2028, "元宵节"), "2028-02-09");
  assert.equal(on(2028, "端午节"), "2028-05-28");
  assert.equal(on(2028, "七夕"), "2028-08-26");
  assert.equal(on(2028, "中秋节"), "2028-10-03");
  assert.equal(on(2026, "小年"), "2026-02-10", "腊月二十三 falls in January or February and comes from the previous lunar year");
  assert.equal(on(2027, "小年"), "2027-01-30");
  assert.equal(on(2027, "圣诞节"), "2027-12-25");
  assert.equal(on(2027, "元旦"), "2027-01-01");
  const sorted = eventsInYear(2027).map((e) => e.date);
  assert.deepEqual(sorted, [...sorted].sort());
  // A January lunar festival comes from the previous lunar year.
  assert.equal(eventsInYear(2027).some((e) => e.name === "腊八"), false);
});

test("calendar context: season, weekday and the hooks inside their window", () => {
  const dec = ctx("2026-12-15");
  assert.equal(dec.season, "winter");
  assert.equal(dec.weekdayName, "周二");
  assert.equal(dec.isWeekend, false);
  assert.equal(dec.covered, true);
  assert.equal(dec.active.id, "christmas");
  assert.equal(dec.upcoming.find((e) => e.id === "christmas").daysUntil, 10);
  assert.deepEqual(dec.today, []);
  const cny = ctx("2027-02-06");
  assert.equal(cny.isWeekend, true);
  assert.deepEqual(cny.today.map((e) => e.id), ["cny"]);
  assert.equal(describeEvent(cny.today[0]), "春节（今天）");
  assert.equal(describeEvent(dec.upcoming[0]), "圣诞节（还有 10 天）");
  const outside = ctx("2026-12-05");
  assert.equal(outside.upcoming.some((e) => e.id === "christmas"), false, "10 days before the lead window");
  const far = ctx("2029-05-01");
  assert.equal(far.covered, false);
  assert.equal(far.season, "spring");
  assert.deepEqual(far.upcoming, []);
  assert.equal(far.active, null);
  assert.deepEqual(far.today, []);
  for (const [month, season] of [[12, "winter"], [1, "winter"], [3, "spring"], [6, "summer"], [9, "autumn"], [11, "autumn"]]) {
    assert.equal(seasonOf(new Date(Date.UTC(2027, month - 1, 10))), season);
  }
});

test("season change distance and date parsing", () => {
  assert.deepEqual(nearestSeasonChange(parseDate("2027-08-08")), { name: "立秋", date: "2027-08-08", distance: 0 });
  assert.equal(nearestSeasonChange(parseDate("2027-08-01")).distance, 7);
  assert.equal(nearestSeasonChange(parseDate("2027-02-08")).name, "立春");
  assert.throws(() => parseDate("2027-02-30"), InputError);
  assert.throws(() => parseDate("2027-2-6"), InputError);
  assert.throws(() => parseDate("tomorrow"), InputError);
  assert.equal(parseDate("2028-02-29").getUTCDate(), 29);
  assert.equal(today().getUTCHours(), 12);
});

test("ranking is deterministic, additive and unique", () => {
  for (const date of ["2026-12-15", "2027-02-06", "2027-04-15", "2027-07-15", "2027-10-15", "2028-01-26"]) {
    const context = ctx(date);
    const a = rankTopics(context, [], { climate: "any" });
    const b = rankTopics(context, [], { climate: "any" });
    assert.deepEqual(a, b, date);
    assert.ok(a.length >= 10, `${date} has candidates`);
    assert.equal(new Set(a.map((c) => c.lookId)).size, a.length, `${date} one row per look`);
    for (let i = 1; i < a.length; i++) assert.ok(a[i - 1].score >= a[i].score, `${date} sorted`);
    for (const candidate of a) assert.equal(points(candidate), candidate.score, `${date} ${candidate.lookId} reasons add up`);
    // With history and a climate there are negative parts; they must still add up and show a minus sign.
    const used = { date: iso(addDays(parseDate(date), -5)), lookId: a[0].lookId, sceneId: a[0].sceneId, angleId: a[0].angleId, palette: a[0].palette, style: a[0].style };
    const loaded = rankTopics(context, [used], { climate: "south" });
    for (const candidate of loaded) {
      assert.equal(points(candidate), candidate.score, `${date} ${candidate.lookId} with history`);
      for (const reason of candidate.reasons.filter((r) => /^[+-]\d+/.test(r))) assert.ok(!reason.startsWith("+-"), `signed once: ${reason}`);
    }
    assert.ok(loaded.find((c) => c.lookId === used.lookId).reasons.some((r) => /^-\d+　这套造型/.test(r)), "the recency penalty is written as a negative number");
    for (const candidate of a) assert.equal(candidate.rank, a.indexOf(candidate) + 1);
  }
  const reseeded = rankTopics(ctx("2026-12-15"), [], { seed: "b" });
  assert.notDeepEqual(reseeded.map((c) => c.score), rankTopics(ctx("2026-12-15"), [], { seed: "a" }).map((c) => c.score));
});

test("ranking follows the season, the festival and the day of the week", () => {
  const dec = rankTopics(ctx("2026-12-15"), [], {});
  assert.ok(dec.every((c) => ["winter", "all"].includes(LOOKS.get(c.lookId).season)), "only in-season looks");
  // The festival look that ranks first keeps the Christmas market; the next one is moved to a free backdrop and says so.
  const festive = dec.filter((c) => ["w09", "w17", "w18", "w20", "w21", "w22"].includes(c.lookId));
  const first = festive[0];
  assert.equal(first.angleId, "g09", "a festival look gets the festival angle before Christmas");
  assert.equal(first.sceneId, "c15", "and the Christmas market backdrop");
  assert.ok(first.reasons.some((r) => r.includes("圣诞节")));
  assert.equal(festive[1].angleId, "g09", "a second festival look keeps the angle");
  assert.notEqual(festive[1].sceneId, "c15", "but not the backdrop the first one took");
  assert.ok(festive[1].reasons.some((r) => r.includes("场景不重复")), `${festive[1].lookId}: ${festive[1].reasons.join(" ; ")}`);
  const july = rankTopics(ctx("2027-07-15"), [], {});
  assert.ok(july.every((c) => ["summer", "all"].includes(LOOKS.get(c.lookId).season)));
  assert.ok(july[0].score >= july[1].score);
  const saturday = rankTopics(ctx("2027-02-06"), [], {});
  assert.ok(saturday.some((c) => c.angleId === "g15"), "a weekend angle is available on Saturday");
  assert.ok(dec.some((c) => c.angleId === "g01"), "a commuting angle on a weekday");
});

test("history pushes used looks, scenes and angles down", () => {
  const context = ctx("2026-12-15");
  const fresh = rankTopics(context, [], {});
  const top = fresh[0];
  const history = [{ date: "2026-12-10", lookId: top.lookId, sceneId: top.sceneId, angleId: top.angleId, palette: top.palette, style: top.style }];
  const after = rankTopics(context, history, {});
  const same = after.find((c) => c.lookId === top.lookId);
  assert.ok(top.score - same.score >= 60, `used look drops from ${top.score} to ${same.score}`);
  assert.ok(after.indexOf(same) > 4, "no longer near the top");
  assert.ok(same.reasons.some((r) => r.includes("刚用过")));
  const otherScene = after.find((c) => c.sceneId === top.sceneId);
  if (otherScene && otherScene !== same) assert.ok(otherScene.reasons.some((r) => r.includes("同一个场景")), "reusing last issue's scene is penalised");
  const old = rankTopics(context, [{ ...history[0], date: "2026-01-10" }], {});
  const aged = old.find((c) => c.lookId === top.lookId);
  // Only the same-issue penalties remain (scene 12, angle 10, palette 6, style 6); the recency penalty has faded.
  assert.ok(top.score - aged.score <= 34, `a look used eleven months ago keeps its freshness (${top.score} vs ${aged.score})`);
  assert.ok(!aged.reasons.some((r) => r.includes("用过")), "no recency reason after eleven months");
  const scored = scoreLook(LOOKS.get(top.lookId), context, [{ ...history[0], date: "2026-12-15" }], {});
  assert.ok(scored.reasons.some((r) => r.includes("今天")), "same-day use");
});

test("appeal is worth ten points a step and shows in the reasons", () => {
  const context = ctx("2026-12-15");
  const base = LOOKS.get("w01");
  const high = scoreLook({ ...base, appeal: 5 }, context, [], {});
  const low = scoreLook({ ...base, appeal: 3 }, context, [], {});
  assert.equal(high.score - low.score, 20);
  assert.ok(high.reasons.includes("+50　编辑吸引力 5/5"));
  assert.ok(low.reasons.includes("+30　编辑吸引力 3/5"));
  assert.equal(scoreLook({ ...base, season: "summer" }, context, [], {}), null, "out of season is not scored");
  assert.equal(scoreLook({ ...base, season: "all" }, context, [], {}).reasons.includes("+18　四季皆宜"), true);
});

test("climate and explicit bonuses", () => {
  const context = ctx("2026-12-15");
  const south = rankTopics(context, [], { climate: "south" });
  assert.notEqual(LOOKS.get(south[0].lookId).temp, "cold", "on a mild southern winter a heavy coat is not the first pick");
  assert.ok(south.find((c) => c.lookId === "w07").reasons.some((r) => r.includes("南方冬季")));
  assert.ok(south.find((c) => c.lookId === "w09").reasons.some((r) => r.includes("南方冬季对厚外套需求低")));
  const rain = rankTopics(ctx("2027-04-15"), [], { weather: "rain" });
  const x04 = rain.find((c) => c.lookId === "x04");
  assert.equal(x04.angleId, "g14");
  assert.equal(angleBonus(ANGLES.get("g01"), LOOKS.get("w09"), context, {}), 6, "commuting angle on a weekday");
  assert.equal(angleBonus(ANGLES.get("g01"), LOOKS.get("w09"), ctx("2027-02-06"), {}), 0, "not on a Saturday");
  assert.equal(angleBonus(ANGLES.get("g01"), LOOKS.get("w01"), ctx("2027-02-06"), {}), 6, "but it fits the look's style any day");
  assert.equal(angleBonus(ANGLES.get("g14"), LOOKS.get("x04"), ctx("2027-04-15"), { weather: "rain" }), 8);
  assert.equal(angleBonus(ANGLES.get("g14"), LOOKS.get("x04"), ctx("2027-04-15"), {}), 6, "still its style's angle without rain");
  assert.equal(angleBonus(ANGLES.get("g14"), LOOKS.get("w01"), ctx("2027-04-15"), { weather: "rain" }), 4, "a weather angle without the style affinity");
  assert.equal(angleBonus(ANGLES.get("g10"), LOOKS.get("w05"), context, {}), 6);
  assert.equal(angleBonus(ANGLES.get("g10"), LOOKS.get("w01"), context, {}), 0);
  assert.equal(angleBonus(ANGLES.get("g09"), LOOKS.get("w09"), context, {}), 8);
  assert.equal(sceneBonus(SCENES.get("c15"), LOOKS.get("w09"), context.active), 8);
  assert.equal(sceneBonus(SCENES.get("c08"), LOOKS.get("w05"), null), 4);
  assert.equal(sceneBonus(SCENES.get("c13"), LOOKS.get("w01"), null), 0);
});

test("a look tagged with an event's own id is boosted on that day, and so is every in-season look on a solar term", () => {
  const qixi = rankTopics(ctx("2027-08-08"), [], {});
  const u12 = qixi.find((c) => c.lookId === "u12");
  assert.ok(u12.reasons.some((r) => r.includes("七夕")), `u12 on 七夕: ${u12.reasons.join(" ; ")}`);
  const dongzhi = rankTopics(ctx("2026-12-22"), [], {});
  for (const c of dongzhi.filter((x) => x.lookId.startsWith("w"))) assert.ok(c.reasons.some((r) => r.includes("冬至")), `${c.lookId} on 冬至`);
  // 七夕's own tags are valentine and date; u12 is tagged with the id alone.
  assert.deepEqual(LOOKS.get("u12").tags, ["qixi"]);
  assert.ok(!rankTopics(ctx("2027-07-27"), [], {}).find((c) => c.lookId === "u12").reasons.some((r) => r.includes("七夕")), "not before the ten-day window");
  const midSummer = rankTopics(ctx("2027-07-15"), [], {});
  assert.ok(midSummer.every((c) => !c.reasons.some((r) => r.includes("冬至"))));
});

test("a hook is active from exactly its lead window until the day itself", () => {
  const ids = (date) => ctx(date).upcoming.map((e) => e.id);
  assert.ok(ids("2026-12-13").includes("christmas"), "12 days before: inside");
  assert.ok(!ids("2026-12-12").includes("christmas"), "13 days before: outside");
  assert.ok(ids("2026-12-25").includes("christmas"), "on the day");
  assert.ok(!ids("2026-12-26").includes("christmas"), "the day after");
  assert.ok(ids("2026-12-25").includes("nye"), "跨年 has a six-day window");
  assert.ok(!ids("2026-12-24").includes("nye"));
});

test("scenes do not repeat in a shortlist unless candidates outnumber backdrops", () => {
  for (const date of ["2026-12-15", "2027-02-06", "2027-04-15", "2027-07-15", "2027-10-15"]) {
    const context = ctx(date);
    const ranked = rankTopics(context, [], {});
    const backdrops = LIBRARY.scenes.filter((s) => s.seasons.includes(context.season)).length;
    const distinct = new Set(ranked.map((c) => c.sceneId)).size;
    if (ranked.length <= backdrops) assert.equal(distinct, ranked.length, date);
    else assert.equal(distinct, backdrops, date);
  }
});

test("the brief describes the chosen topic for the writer", () => {
  const context = ctx("2026-12-15");
  const chosen = rankTopics(context, [], {})[0];
  const brief = buildBrief(context, chosen, { climate: "south", audience: "学生" });
  assert.equal(brief.issueId, `2026-12-15-${chosen.lookId}`);
  assert.equal(brief.season, "winter");
  assert.equal(brief.climate, "south");
  assert.equal(brief.profile, "street", "the brief records the profile it was picked in");
  assert.equal(brief.look.id, chosen.lookId);
  assert.equal(brief.scene.id, chosen.sceneId);
  assert.equal(brief.angle.id, chosen.angleId);
  assert.ok(brief.alternates.length <= 2 && brief.alternates.every((s) => s.id !== brief.scene.id));
  const eventHooks = ctx("2026-12-15").upcoming.find((e) => e.id === brief.event.id).hooks;
  assert.equal(brief.titleDirections.length, ANGLES.get(chosen.angleId).hooks.length + eventHooks.length);
  for (const hook of eventHooks) assert.ok(brief.titleDirections.includes(hook), hook);
  assert.equal(brief.event.name, "圣诞节");
  assert.equal(brief.calendarNote, "");
  const uncovered = buildBrief(ctx("2029-05-01"), rankTopics(ctx("2029-05-01"), [], {})[0], {});
  assert.match(uncovered.calendarNote, /2026–2028/);
  assert.equal(uncovered.event, null);
});

test("the modest profile never offers street-level looks or backdrops; street offers everything", () => {
  for (const date of ["2026-12-15", "2027-04-15", "2027-07-15", "2027-10-15"]) {
    const context = ctx(date);
    const modest = rankTopics(context, [], { profile: "modest" });
    const street = rankTopics(context, [], { profile: "street" });
    assert.ok(modest.length >= 10, `${date} still has candidates in the modest profile`);
    assert.ok(street.length > modest.length, `${date}: street offers more looks than modest (${street.length} vs ${modest.length})`);
    for (const candidate of modest) {
      assert.equal(LOOKS.get(candidate.lookId).level, undefined, `${date} ${candidate.lookId} is a modest look`);
      assert.equal(SCENES.get(candidate.sceneId).level, undefined, `${date} ${candidate.sceneId} is a modest backdrop`);
    }
    assert.ok(street.some((c) => LOOKS.get(c.lookId).level === "street"), `${date}: street-level looks are ranked in the street profile`);
    const brief = buildBrief(context, modest[0], { profile: "modest" });
    assert.equal(brief.profile, "modest");
    for (const alternate of brief.alternates) assert.equal(SCENES.get(alternate.id).level, undefined, `${alternate.id} is a modest backdrop`);
    assert.equal(rankTopics(context, [], {}).length, street.length, "no profile means street");
  }
});

test("a high-contrast backdrop scores a little extra, and the reason says so", () => {
  assert.deepEqual(LIBRARY.scenes.filter((s) => s.pop).map((s) => s.id), ["c29", "c30", "c31", "c32"], "four backdrops are marked pop");
  const pop = SCENES.get("c32");
  const plain = SCENES.get("c13");
  assert.equal(sceneBonus(pop, LOOKS.get("w01"), null), 4, "pop only");
  assert.equal(sceneBonus(pop, LOOKS.get("w17"), null), 8, "pop plus the style's scene");
  assert.equal(sceneBonus(SCENES.get("c15"), LOOKS.get("w09"), ctx("2026-12-15").active), 8, "an event backdrop without pop is unchanged");
  assert.equal(sceneBonus(plain, LOOKS.get("w01"), null), 0);
  const ranked = rankTopics(ctx("2026-12-15"), [], {});
  const named = ranked.filter((c) => c.reasons.some((r) => r.includes("背景对比强、人物更突出")));
  assert.ok(named.length > 0, "a candidate that chose a pop backdrop for the pop alone names it");
  for (const candidate of named) assert.ok(["c29", "c30", "c31", "c32"].includes(candidate.sceneId), candidate.sceneId);
  // The reason is written only when the style itself did not ask for that backdrop.
  assert.ok(ranked.every((c) => !c.reasons.some((r) => r.includes("背景对比强")) || ["c29", "c30", "c31", "c32"].includes(c.sceneId)));
});

test("the year-end angle lives in December and early January; the family angle only with 春节", () => {
  const allowed = (angleId, date) => rankTopics(ctx(date), [], {}).some((c) => c.angleId === angleId);
  assert.equal(allowed("g19", "2026-12-15"), true);
  assert.equal(allowed("g19", "2027-01-20"), true);
  assert.equal(allowed("g19", "2027-01-21"), false);
  assert.equal(allowed("g19", "2027-11-30"), false);
  assert.equal(allowed("g19", "2027-06-15"), false);
  assert.equal(angleBonus(ANGLES.get("g19"), LOOKS.get("w01"), ctx("2026-12-15"), {}), 6, "inside its window the angle scores like a weekday angle");
  assert.equal(angleBonus(ANGLES.get("g20"), LOOKS.get("w21"), ctx("2027-02-06"), {}), 8, "a 春节 look with the 春节 angle");
  assert.equal(angleBonus(ANGLES.get("g20"), LOOKS.get("w09"), ctx("2026-12-15"), {}), 0, "the family angle does not fire before Christmas");
  // Scoring alone hides a broken `only` rule (a zero bonus loses to every other angle), so the gate itself is asserted.
  assert.equal(angleAllowed(ANGLES.get("g20"), LOOKS.get("w09"), ctx("2026-12-15"), {}), false, "not available before Christmas even for a Christmas look, whatever the score");
  assert.equal(angleAllowed(ANGLES.get("g20"), LOOKS.get("w21"), ctx("2027-02-06"), {}), true, "available on 春节 with a 春节 look");
  assert.equal(angleAllowed(ANGLES.get("g20"), LOOKS.get("w01"), ctx("2027-02-06"), {}), false, "on 春节 but the look carries no matching tag");
  assert.equal(angleAllowed(ANGLES.get("g09"), LOOKS.get("w09"), ctx("2026-12-15"), {}), true, "the plain festival angle keeps its own rule");
  assert.equal(angleAllowed(ANGLES.get("g19"), LOOKS.get("w01"), ctx("2026-01-20"), {}), true, "the year-end angle is a gate too");
  const christmas = rankTopics(ctx("2026-12-15"), [], {});
  assert.ok(!christmas.some((c) => c.angleId === "g20"), "no family angle in a December shortlist");
  const cny = rankTopics(ctx("2027-02-06"), [], {});
  assert.ok(cny.find((c) => c.lookId === "w21").reasons.some((r) => r.includes("春节")), "the red dress is boosted on 春节");
  assert.ok(cny.filter((c) => c.angleId === "g20").length > 0, "with 春节 looks available, the family angle is reachable");
});
