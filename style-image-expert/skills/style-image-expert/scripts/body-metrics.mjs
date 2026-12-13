#!/usr/bin/env node
// 身体的围度与比例：胸腰臀的平衡、腰线清晰度、头身比、上下身比、腰位。
// 给穿搭里的比例判断用，不给身材打分。零依赖，需要 Node.js 18 及以上。
//
//   node body-metrics.mjs --height 162 --weight 55 --bust 86 --waist 68 --hip 93
//                          [--belly 78] [--head 22] [--waist-height 99] [--sit-height 86] [--thigh 56]
//                          [--sex f|m] [--health] [--json]
//   node body-metrics.mjs --help
//
// 单位是厘米和千克。参数都是可选的，给多少算多少。
// 不加 --health 不算 BMI、腰高比这些健康指标：它们是健康筛查的口径，不是审美标准，也不进穿搭建议。
// --sex 只在算健康指标时用到（腰围和腰臀比的界值分男女）。

import { fail, optNum, out, parseArgs, round, width } from "./lib/cli.mjs";

const U_T = 5; // 胸臀差占两者平均值的百分比，超过它算上重或下重
const W_HI = 23; // 胸臀里较小的围度比腰围大这么多，算腰线明显
const W_LO = 12; // 不到这么多，算腰线不明显

const HELP = `身体的围度与比例（厘米、千克）

  node body-metrics.mjs --height 162 --weight 55 --bust 86 --waist 68 --hip 93
                        [--belly 78] [--head 22] [--waist-height 99] [--sit-height 86] [--thigh 56]
                        [--sex f|m] [--health] [--json]

  --height        身高，不穿鞋
  --weight        体重（只在加 --health 时用到）
  --bust          胸围，最丰满处，水平一圈，穿日常内衣
  --waist         腰围，肋骨和髋骨之间最细的一圈，自然呼吸不吸腹
  --hip           臀围，臀部最丰满处，水平一圈
  --belly         腹围，腹部最粗处（常在肚脐水平），判断苹果型和选裤腰用
  --thigh         大腿围，大腿根最粗处
  --head          头高，头顶到下巴
  --waist-height  腰节高，腰线离地的垂直距离
  --sit-height    坐高，坐直时座面到头顶
  --sex           f 或 m，算健康指标的界值用
  --health        顺带算 BMI、腰高比、腰围、腰臀比
  --json          输出 JSON

界值（本插件的经验值，都打印在结果里）：胸臀差超过平均值的 5% 算上重或下重；
胸臀里较小的围度比腰围大 23 厘米以上算腰线明显，不到 12 厘米算不明显。`;

function compute(f) {
  const m = {
    height: optNum(f.height, "height", 100, 250),
    weight: optNum(f.weight, "weight", 20, 300),
    bust: optNum(f.bust, "bust", 50, 200),
    waist: optNum(f.waist, "waist", 35, 200),
    belly: optNum(f.belly, "belly", 40, 220),
    hip: optNum(f.hip, "hip", 50, 220),
    thigh: optNum(f.thigh, "thigh", 20, 120),
    head: optNum(f.head, "head", 12, 40),
    waistHeight: optNum(f["waist-height"], "waist-height", 40, 160),
    sitHeight: optNum(f["sit-height"], "sit-height", 40, 130),
  };
  if (!Object.values(m).some((v) => v !== undefined)) fail(`至少给一个尺寸\n\n${HELP}`);
  if (f.health && ![...["f", "m", "female", "male", "女", "男"]].includes(String(f.sex))) {
    if (f.sex !== undefined) fail("--sex 写 f 或 m");
  }
  const sex = ["m", "male", "男"].includes(String(f.sex)) ? "m" : ["f", "female", "女"].includes(String(f.sex)) ? "f" : null;

  const warns = [];
  const notes = [];
  const shape = {};
  const proportion = {};
  const hints = [];

  if (m.bust !== undefined && m.waist !== undefined && m.hip !== undefined) {
    const u = m.bust - m.hip;
    const uPct = (u / ((m.bust + m.hip) / 2)) * 100;
    const w = Math.min(m.bust, m.hip) - m.waist;
    const balance = uPct > U_T ? "上重" : uPct < -U_T ? "下重" : "平衡";
    const waistDef = w >= W_HI ? "明显" : w >= W_LO ? "中等" : "不明显";
    const apple = m.belly !== undefined && m.belly >= m.hip;
    // 男士不套沙漏的说法，只说上下哪边宽、腰线清不清楚
    const male = ["m", "male", "男"].includes(String(f.sex));
    const name = apple
      ? "苹果型"
      : male
        ? { 上重: "倒三角型（胸宽于臀）", 平衡: "上下均衡", 下重: "梨形（臀宽于胸）" }[balance]
        : balance === "平衡"
          ? waistDef === "明显" ? "沙漏型" : waistDef === "中等" ? "柔沙漏型" : "直筒型"
          : balance === "下重"
            ? waistDef === "明显" ? "勺型（腰细臀大的梨形）" : "梨形"
            : waistDef === "不明显" ? "倒三角型" : "倒三角偏沙漏型";
    Object.assign(shape, { u, uPct, w, balance, waistDef, apple, name });

    if (m.waist > m.bust + 2) warns.push("腰围比胸围大：确认腰围量的是最细的一圈，不是腹部最粗处（腹部另用 --belly 量）。");
    if (m.hip < m.waist) warns.push("臀围比腰围小：确认臀围量的是臀部最丰满处，皮尺保持水平。");
    if (Math.abs(uPct) > 30) warns.push(`胸臀差很大（${round(Math.abs(uPct))}%）：复核一下测量；确实如此就按结果调整。`);
    if (m.belly !== undefined && m.belly - m.waist > 15) notes.push(`腹围比腰围大 ${round(m.belly - m.waist)} 厘米：裤子的腰头要按腹围选码，见 size-fit.mjs。`);

    // 苹果型最宽处在腰腹，上下平衡的提示不适用
    if (!apple) {
      hints.push(
        {
          上重: "量感偏上：下半身用浅色、宽腿、A 字、横线条加分量；上半身用深色和简洁的线条，V 领或开领把视线往中间收。",
          平衡: "上下量感接近：重点是定腰线和拉长比例，不用补哪一边。",
          下重: "量感偏下：上半身用浅色、亮色、结构肩线、横线条加分量；下半身用深色、直线条，口袋和装饰少一点，外套下摆别停在臀最宽处。",
        }[balance]
      );
    }
    hints.push(
      {
        明显: "腰线是亮点：收腰款、腰带、塞衣角都能用；外套选收腰或系带的。",
        中等: "腰线可以强调：腰带系在最细处，上衣塞进高腰下装。",
        不明显: "先定一条腰线：高腰下装加短上衣，或腰带系在高腰位；避开下摆停在腰腹的短外套和宽腰封。",
      }[waistDef]
    );
    if (apple) hints.push("腰腹是全身最宽处：纵向线条（开襟、V 领、长项链）、直筒或 A 字下装；避开腰部的横向分割，腰头按腹围选。");
  } else if ([m.bust, m.waist, m.hip].some((v) => v !== undefined)) {
    notes.push("胸围、腰围、臀围要三个都给，才能判断上下平衡和腰线。");
  }

  if (m.height && m.head) {
    const r = m.height / m.head;
    const band = r < 7 ? "偏小" : r > 7.6 ? "偏大" : "中等";
    proportion.headRatio = { value: r, band };
    if (band === "偏小") hints.push(`头身比 ${round(r)}，头相对身体偏大：提高腰线、同色顺色延伸、头发别做得太蓬，鞋加一点跟高或厚底。`);
    if (band === "偏大") hints.push(`头身比 ${round(r)}，头相对身体偏小：大量感的配饰、宽檐帽、大廓形都撑得住。`);
    if (r < 5.5 || r > 8.5) warns.push(`头身比 ${round(r)} 不太可能：--head 量的是头顶到下巴的直线距离。`);
  }
  if (m.height && m.sitHeight) {
    const lower = m.height - m.sitHeight;
    const r = lower / m.sitHeight;
    const band = r < 0.8 ? "偏短" : r > 0.92 ? "偏长" : "中等";
    proportion.legRatio = { value: r, lower, band, ref: 0.85 };
    if (band === "偏短") hints.push(`下身和上身的比 ${round(r, 2)}，腿相对偏短：高腰下装、短上衣、裤鞋同色，把腰线画在自然腰线以上。`);
    if (band === "偏长") hints.push(`下身和上身的比 ${round(r, 2)}，腿相对偏长：低腰、长上衣、九分裤都压得住。`);
    if (m.sitHeight / m.height > 0.62 || m.sitHeight / m.height < 0.45) warns.push("坐高和身高的比例不寻常：坐高是坐直时座面到头顶。");
  }
  if (m.height && m.waistHeight) {
    const r = m.waistHeight / m.height;
    const band = r < 0.6 ? "偏低" : r > 0.63 ? "偏高" : "中等";
    proportion.waistIndex = { value: r, band, ref: 0.615 };
    if (band === "偏低") hints.push(`腰位指数 ${round(r, 3)}，自然腰线偏低：别把腰带系在自然腰线，往上提 2 到 4 厘米。`);
    if (band === "偏高") hints.push(`腰位指数 ${round(r, 3)}，自然腰线偏高：低腰、中腰的下装更合适，超短上衣会把比例拉过头。`);
    if (r > 0.75 || r < 0.45) warns.push("腰节高和身高的比例不寻常：腰节高是腰线离地的距离，不是腰围。");
  }

  let health = null;
  if (f.health) {
    health = {};
    if (m.height && m.weight) {
      const bmi = m.weight / (m.height / 100) ** 2;
      const cn = bmi < 18.5 ? "体重过低" : bmi < 24 ? "正常" : bmi < 28 ? "超重" : "肥胖";
      const who = bmi < 18.5 ? "偏轻" : bmi < 25 ? "正常" : bmi < 30 ? "超重" : "肥胖";
      health.bmi = { value: bmi, cn, who };
    }
    if (m.height && m.waist) {
      const whtr = m.waist / m.height;
      const band = whtr < 0.4 ? "偏低" : whtr < 0.5 ? "在常见范围内" : whtr < 0.6 ? "升高" : "高";
      health.whtr = { value: whtr, band };
      if (sex) health.waist = { value: m.waist, central: sex === "m" ? m.waist >= 90 : m.waist >= 85 };
    }
    if (sex && m.waist && m.hip) {
      const whr = m.waist / m.hip;
      health.whr = { value: whr, central: whr >= (sex === "m" ? 0.9 : 0.85) };
    }
    if (!sex) notes.push("没给 --sex：腰围和腰臀比的界值分男女，没有算。");
    if (!Object.keys(health).length) notes.push("--health 需要 --height 加 --weight 或 --waist。");
  } else if (m.weight !== undefined) notes.push("体重只记下，不算健康指标；要算加 --health。");

  return { measures: m, sex, shape, proportion, health, warns, notes, hints };
}

function print(r) {
  const m = r.measures;
  out("身体数据（厘米、千克）");
  const list = [["身高", m.height], ["体重", m.weight], ["胸围", m.bust], ["腰围", m.waist], ["腹围", m.belly], ["臀围", m.hip], ["大腿围", m.thigh], ["头高", m.head], ["腰节高", m.waistHeight], ["坐高", m.sitHeight]].filter(([, v]) => v !== undefined);
  out("  " + list.map(([k, v]) => `${k} ${round(v)}`).join("    "));
  out("");
  if (Object.keys(r.shape).length) {
    const s = r.shape;
    out("上下平衡与腰线");
    out(`  胸臀差 ${round(s.u)} 厘米（${round(s.uPct)}%，界值 ±${U_T}%）→ ${s.balance}`);
    out(`  腰线清晰度：胸臀里较小的围度比腰围大 ${round(s.w)} 厘米（界值 ${W_LO} / ${W_HI}）→ ${s.waistDef}`);
    out(`  俗称：${s.name}。只是这个测量组合的叫法，不是身份，也不是好坏。`);
    out("");
  }
  if (Object.keys(r.proportion).length) {
    out("比例");
    const p = r.proportion;
    if (p.headRatio) out(`  头身比 ${round(p.headRatio.value, 1)}（${p.headRatio.band}；多数成年人在 7.0 到 7.6 之间，经验值）`);
    if (p.legRatio) out(`  下身和上身的比 ${round(p.legRatio.value, 2)}（${p.legRatio.band}；下身 ${round(p.legRatio.lower)} 厘米，参照 ${p.legRatio.ref}，经验值）`);
    if (p.waistIndex) out(`  腰位指数 ${round(p.waistIndex.value, 3)}（${p.waistIndex.band}；腰节高 ÷ 身高，参照 ${p.waistIndex.ref}，经验值）`);
    out("");
  }
  if (r.hints.length) {
    out("比例上可以做的事");
    for (const h of r.hints) out(`  · ${h}`);
    out("");
  }
  if (r.health && Object.keys(r.health).length) {
    const h = r.health;
    out("健康指标（健康筛查的口径，不是审美标准，不进穿搭建议）");
    if (h.bmi) out(`  BMI ${round(h.bmi.value)}    中国标准：${h.bmi.cn}（18.5 / 24 / 28）    WHO：${h.bmi.who}（18.5 / 25 / 30）`);
    if (h.whtr) out(`  腰高比 ${round(h.whtr.value, 2)}（${h.whtr.band}；界值 0.4 / 0.5 / 0.6）`);
    if (h.waist) out(`  腰围 ${round(h.waist.value)} 厘米（${h.waist.central ? "达到" : "没到"}中国中心性肥胖的界值：男 90、女 85）`);
    if (h.whr) out(`  腰臀比 ${round(h.whr.value, 2)}（${h.whr.central ? "达到" : "没到"} WHO 腹型肥胖的界值：男 0.90、女 0.85）`);
    out("  界值出处和核验状态见 references/evidence-and-verification.md。");
    out("");
  }
  if (r.notes.length) {
    out("说明");
    for (const n of r.notes) out(`  · ${n}`);
    out("");
  }
  if (r.warns.length) {
    out("需要回头检查的测量");
    for (const w of r.warns) out(`  · ${w}`);
    out("");
  }
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  if (flags.help || flags.h) {
    out(HELP);
    return;
  }
  const r = compute(flags);
  if (flags.json) out(JSON.stringify(r, null, 2));
  else print(r);
}

main();
