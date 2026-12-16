// Topic ranking: looks x scenes x angles scored against the calendar, the day of the
// week and what the account published recently. The weights are an editorial heuristic
// (documented in references/topics.md), not a model of what will go viral.
import { ANGLES, LIBRARY, LOOKS, SCENES, SEASONS_ZH } from "./assets.mjs";
import { calendarContext, daysBetween, parseDate } from "./calendar.mjs";
import { DEFAULT_PROFILE } from "./guard.mjs";

const SEASON_NEIGHBOUR = { winter: "autumn", spring: "winter", summer: "spring", autumn: "summer" };

// Where a festival hook plays best, and which scenes suit a styling family.
const EVENT_SCENES = {
  christmas: ["c15", "c26"], nye: ["c15", "c18", "c29"], cny: ["c08", "c07"], lantern: ["c07", "c08"], valentine: ["c03", "c23"],
  qixi: ["c22", "c23"], midautumn: ["c22", "c08"], national: ["c10", "c28", "c11"], labour: ["c12", "c17", "c22"],
  womens: ["c17", "c12"], 520: ["c12", "c17"], dragon: ["c22", "c06"], mothers: ["c17", "c06"], double11: ["c16"],
  newyear: ["c27", "c01", "c29"], "term-dongzhi": ["c26", "c14"], "term-lidong": ["c26", "c14"], "term-lixue": ["c14", "c26"],
  "term-daxue": ["c14"], "term-lichun": ["c12", "c17"], "term-lixia": ["c17", "c23"], "term-xiazhi": ["c11", "c06"],
  "term-liqiu": ["c13", "c06"],
};
const STYLE_SCENES = {
  新中式: ["c08", "c22", "c07"], 职场干练: ["c02", "c27", "c05"], 职场气场: ["c02", "c27", "c05"], 职场精英: ["c02", "c27", "c05"],
  高级通勤: ["c02", "c27", "c05"], 运动休闲: ["c06", "c09"], 户外休闲: ["c06", "c09"], 度假通勤: ["c10", "c11", "c22"],
  田园度假: ["c17", "c12", "c22"], 旅行轻装: ["c10", "c09", "c11"], 学院知性: ["c04", "c24"], 复古知性: ["c04", "c20"],
  街拍时髦: ["c32", "c01", "c31"], 酷感休闲: ["c32", "c09", "c29"], 节日氛围: ["c15", "c29", "c26"], 温柔约会: ["c17", "c23", "c11"],
  约会经典: ["c03", "c18", "c11"], 法式简约: ["c04", "c11", "c32"], 休闲时髦: ["c31", "c01"], 温柔通勤: ["c03", "c23"],
};
const CLIMATES = new Set(["north", "south", "any"]);

// Which angles fit a styling family, so a party look is not framed as "通勤".
const STYLE_ANGLES = {
  节日约会: ["g09", "g08"], 新中式: ["g10", "g04"], 运动休闲: ["g15", "g01"], 户外休闲: ["g13", "g14"], 度假通勤: ["g13", "g16"],
  田园度假: ["g13", "g16"], 旅行轻装: ["g13", "g17"], 职场干练: ["g01", "g11"], 职场气场: ["g01", "g18"], 职场精英: ["g01", "g12"],
  高级通勤: ["g01", "g06"], 温柔约会: ["g08", "g16"], 约会经典: ["g08", "g11"], 经典通勤: ["g01", "g11"], 知性通勤: ["g01", "g05"],
  松弛通勤: ["g01", "g15"], 清新通勤: ["g01", "g04"], 明亮通勤: ["g04", "g16"], 清爽通勤: ["g01", "g04"], 温柔通勤: ["g01", "g08"],
  利落通勤: ["g01", "g02"], 优雅通勤: ["g01", "g07"], 复古通勤: ["g01", "g18"], 英伦知性: ["g01", "g06"], 极简通勤: ["g01", "g04"],
  简约通勤: ["g01", "g04"], 极简撞色: ["g04", "g07"], 复古知性: ["g01", "g18"], 休闲时髦: ["g23", "g16", "g02"], 街头休闲: ["g15", "g16"],
  美式休闲: ["g15", "g16"], 青春休闲: ["g15", "g16"], 日常休闲: ["g15", "g05"], 酷感休闲: ["g24", "g16", "g02"], 清新休闲: ["g15", "g16"],
  甜美休闲: ["g15", "g16"], 文艺简约: ["g04", "g16"], 知性简约: ["g01", "g05"], 实用主义: ["g14", "g17"], 通勤优雅: ["g01", "g02"],
  学院知性: ["g01", "g05"], 法式简约: ["g04", "g11", "g23"], 工装休闲: ["g15", "g06"], 复古休闲: ["g15", "g06"],
  街拍时髦: ["g02", "g16", "g23"], 节日氛围: ["g09", "g08", "g24"], 温柔约会: ["g21", "g08"], 约会经典: ["g21", "g11"], 职场气场: ["g01", "g18"],
};

function hash(text) {
  let h = 2166136261;
  for (const ch of text) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

const signed = (n) => `${n >= 0 ? "+" : ""}${n}`;

// Street-level looks and backdrops exist only in the street profile.
const usableIn = (profile) => {
  const street = (profile ?? DEFAULT_PROFILE) === "street";
  return (item) => street || item.level !== "street";
};

// A look's tags are its festival tags plus its season (solar-term hooks carry seasons),
// and a tag may simply be the event's own id ("qixi", "520", "national").
const tagsOf = (look) => (look.season === "all" ? look.tags || [] : [...(look.tags || []), look.season]);
const tagsMatch = (look, event) => tagsOf(look).some((tag) => event.tags.includes(tag) || tag === event.id);

export function angleAllowed(angle, look, ctx, opts) {
  switch (angle.when) {
    case "weekday": return !ctx.isWeekend;
    case "weekend": return ctx.isWeekend;
    case "festival": {
      if (!ctx.active || !tagsMatch(look, ctx.active)) return false;
      // `only` narrows a festival angle to named events (the family-visiting angle is about 春节).
      return !(angle.only || []).length || angle.only.includes(ctx.active.id);
    }
    case "culture": return look.style === "新中式";
    case "travel": return (look.tags || []).includes("travel") || ctx.isWeekend;
    case "weather": return ["rain", "snow"].includes(opts.weather) || (ctx.season === "winter" && look.temp === "cold");
    case "seasonchange": return Boolean(ctx.seasonChange) && ctx.seasonChange.distance <= 14;
    // Year-end parties: December, or January up to the twentieth.
    case "yearend": return /^\d{4}-12-/.test(ctx.date) || /^\d{4}-01-(0\d|1\d|20)$/.test(ctx.date);
    default: return true;
  }
}

// Scores one look in this context, returning the parts so the reasons can be shown.
export function scoreLook(look, ctx, history, opts) {
  const parts = [];
  const add = (points, reason) => {
    if (points !== 0) parts.push({ points, reason });
  };
  const reasons = [];
  add(look.appeal * 10, `编辑吸引力 ${look.appeal}/5`);
  if (look.season === "all") add(18, "四季皆宜");
  else if (look.season === ctx.season) add(30, `应季（${SEASONS_ZH[ctx.season]}）`);
  else return null;
  let best = null;
  for (const event of ctx.upcoming) {
    if (!tagsMatch(look, event)) continue;
    const points = Math.round((14 + event.weight * 4) * (1 - event.daysUntil / (event.lead + 1)));
    if (!best || points > best.points) best = { points, event };
  }
  if (best) add(best.points, `${best.event.name}${best.event.daysUntil === 0 ? "就在今天" : `还有 ${best.event.daysUntil} 天`}`);
  if (opts.climate === "south" && ctx.season === "winter" && look.temp === "cold") add(-18, "南方冬季对厚外套需求低");
  if (opts.climate === "south" && ctx.season === "winter" && look.temp === "cool") add(6, "南方冬季的适宜厚度");
  if (opts.climate === "north" && ["spring", "autumn"].includes(ctx.season) && look.temp === "warm") add(-8, "北方春秋偏凉");
  const recent = history
    .filter((h) => h.lookId === look.id)
    .map((h) => ({ ...h, age: daysBetween(parseDate(h.date), parseDate(ctx.date)) }))
    .filter((h) => h.age >= 0)
    .sort((a, b) => a.age - b.age)[0];
  if (recent) {
    if (recent.age <= 14) add(-70, `这套造型 ${recent.age === 0 ? "今天" : `${recent.age} 天前`}刚用过`);
    else if (recent.age <= 45) add(-35, `这套造型 ${recent.age} 天前用过`);
    else if (recent.age <= 120) add(-12, `这套造型 ${recent.age} 天前用过`);
  }
  for (const part of parts) reasons.push(`${signed(part.points)}　${part.reason}`);
  return { score: parts.reduce((sum, p) => sum + p.points, 0), reasons, event: best ? best.event : null };
}

export function angleBonus(angle, look, ctx, opts) {
  const style = (STYLE_ANGLES[look.style] || []).includes(angle.id);
  const wet = ["rain", "snow"].includes(opts.weather);
  // A festival angle narrowed with `only` scores only with the events it names.
  const named = !(angle.only || []).length || angle.only.includes(ctx.active?.id);
  if (angle.when === "festival" && ctx.active && named && tagsMatch(look, ctx.active)) return 8;
  if (angle.when === "weather" && wet && style) return 8;
  if ((angle.when === "weekday" && !ctx.isWeekend) || (angle.when === "weekend" && ctx.isWeekend) || angle.when === "yearend") return 6;
  if (style) return 6;
  if (angle.when === "travel" && ctx.active && ctx.active.tags.includes("travel")) return 6;
  if (angle.when === "seasonchange" && ctx.seasonChange && ctx.seasonChange.distance <= 7) return 6;
  if (angle.when === "weather" && wet) return 4;
  return 0;
}

export function sceneBonus(scene, look, event) {
  let points = 0;
  if (event && (EVENT_SCENES[event.id] || []).includes(scene.id)) points += 8;
  if ((STYLE_SCENES[look.style] || []).includes(scene.id)) points += 4;
  // A backdrop with strong contrast makes the figure read at feed size.
  if (scene.pop) points += 4;
  return points;
}

// Every eligible look with its best combination, best first.
export function rankTopics(ctx, history, opts = {}) {
  if (!CLIMATES.has(opts.climate)) opts = { ...opts, climate: "any" };
  const usable = usableIn(opts.profile);
  const sorted = [...history].sort((a, b) => (a.date < b.date ? 1 : -1));
  const last = sorted[0] || null;
  const rows = [];
  for (const look of LIBRARY.looks) {
    if (!usable(look)) continue;
    const scored = scoreLook(look, ctx, history, opts);
    if (!scored) continue;
    const combos = [];
    for (const scene of LIBRARY.scenes) {
      if (!scene.seasons.includes(ctx.season) || !usable(scene)) continue;
      const scenePoints = sceneBonus(scene, look, ctx.active);
      for (const angle of LIBRARY.angles) {
        if (!angleAllowed(angle, look, ctx, opts)) continue;
        const anglePoints = angleBonus(angle, look, ctx, opts);
        const tie = (hash(`${ctx.date}|${look.id}|${angle.id}|${opts.seed ?? "a"}`) % 3) - 1;
        let points = scored.score + scenePoints + anglePoints;
        const reasons = [...scored.reasons];
        if (scenePoints) reasons.push(`+${scenePoints}　${ctx.active && (EVENT_SCENES[ctx.active.id] || []).includes(scene.id) ? `${ctx.active.name}应景的场景` : scene.pop && !(STYLE_SCENES[look.style] || []).includes(scene.id) ? "背景对比强、人物更突出" : "风格与场景相配"}`);
        if (anglePoints) reasons.push(`+${anglePoints}　${(STYLE_ANGLES[look.style] || []).includes(angle.id) ? "风格适合这个角度" : `${ctx.isWeekend ? "周末" : "工作日"}或当下节点适合这个角度`}`);
        if (last) {
          if (last.sceneId === scene.id) { points -= 12; reasons.push("-12　上一期用了同一个场景"); }
          if (last.angleId === angle.id) { points -= 10; reasons.push("-10　上一期用了同一个角度"); }
          if (last.palette === look.palette) { points -= 6; reasons.push("-6　上一期用了同一组色系"); }
          if (last.style === look.style) { points -= 6; reasons.push("-6　上一期是同一种风格"); }
        }
        combos.push({ scene, angle, points, reasons, tie });
      }
    }
    if (!combos.length) continue;
    // Points decide; the small random value only orders combinations that scored the same.
    combos.sort((a, b) => b.points - a.points || b.tie - a.tie);
    const jitter = (hash(`${ctx.date}|${look.id}|${opts.seed ?? "a"}`) % 9) - 4;
    rows.push({ look, combos, score: combos[0].points + jitter, jitter, event: scored.event });
  }
  rows.sort((a, b) => b.score - a.score);
  // Pick one scene per topic so a shortlist never shows the same backdrop five times.
  const chosen = [], usedScenes = new Set();
  for (const row of rows) {
    const pick = row.combos.find((c) => !usedScenes.has(c.scene.id)) || row.combos[0];
    usedScenes.add(pick.scene.id);
    const reasons = [...pick.reasons];
    if (pick !== row.combos[0]) reasons.push(`（为了让候选的场景不重复，已从 ${row.combos[0].scene.name} 换到这里，少 ${row.combos[0].points - pick.points} 分）`);
    reasons.push(`${signed(row.jitter)}　随机扰动`);
    chosen.push({
      score: pick.points + row.jitter,
      lookId: row.look.id, lookName: row.look.name, style: row.look.style, palette: row.look.palette,
      sceneId: pick.scene.id, sceneName: pick.scene.name, angleId: pick.angle.id, angleName: pick.angle.name,
      eventId: row.event ? row.event.id : null, reasons,
    });
  }
  return chosen.sort((a, b) => b.score - a.score).map((row, i) => ({ rank: i + 1, ...row }));
}

// The writer's brief for one chosen topic.
export function buildBrief(ctx, candidate, opts = {}) {
  const look = LOOKS.get(candidate.lookId), scene = SCENES.get(candidate.sceneId), angle = ANGLES.get(candidate.angleId);
  const event = ctx.upcoming.find((e) => e.id === candidate.eventId) || null;
  const usable = usableIn(opts.profile);
  const alternates = LIBRARY.scenes
    .filter((s) => s.seasons.includes(ctx.season) && usable(s) && s.id !== scene.id)
    .sort((a, b) => sceneBonus(b, look, event) - sceneBonus(a, look, event))
    .slice(0, 2)
    .map((s) => ({ id: s.id, name: s.name, prompt: s.prompt }));
  return {
    issueId: `${ctx.date}-${look.id}`,
    date: ctx.date,
    weekdayName: ctx.weekdayName,
    season: ctx.season,
    seasonName: SEASONS_ZH[ctx.season],
    profile: opts.profile ?? DEFAULT_PROFILE,
    climate: opts.climate || "any",
    weather: opts.weather || null,
    audience: opts.audience || "25–35 岁的通勤女性",
    look: { id: look.id, name: look.name, outfit: look.outfit, detail: look.detail, palette: look.palette, style: look.style, temp: look.temp, notes: look.notes },
    scene: { id: scene.id, name: scene.name, prompt: scene.prompt },
    alternates,
    angle: { id: angle.id, name: angle.name },
    titleDirections: [...angle.hooks, ...(event ? event.hooks : [])],
    event: event ? { id: event.id, name: event.name, date: event.date, daysUntil: event.daysUntil } : null,
    calendarNote: ctx.covered ? "" : "年历只覆盖 2026–2028 年，本期没有节日与节气信息。",
  };
}
