#!/usr/bin/env node
// 脸部的几个比例：脸长宽比、额宽和颧宽、下颌宽和颧宽。给发型、眼镜、领口、耳饰的方向用。
// 点的坐标由看图的人从正面照上读出来（离镜头 1 米以上、没有广角变形的照片），脚本只负责算比值。
// 零依赖，需要 Node.js 18 及以上。
//
//   node face-metrics.mjs --cheek x1,y1,x2,y2 --jaw x1,y1,x2,y2 --length x1,y1,x2,y2
//                          [--forehead x1,y1,x2,y2] [--top hairline|brow] [--json]
//   node face-metrics.mjs --help
//
//   --cheek     颧骨最宽处的左右两点
//   --jaw       下颌角（耳垂到下巴之间的转折处）的左右两点
//   --forehead  发际线最宽处的左右两点
//   --length    脸长的上下两点。--top hairline（默认）时上点是发际线中点；
//               --top brow 时上点是眉心，脸长按「眉心到下巴 × 1.5」估算，结果标「估算」
//
// 坐标用照片显示时的像素，左上角是 0,0。每一组写成 x1,y1,x2,y2。
// 分界是经验值，算出来的是线索，不是脸型结论。

import { fail, out, parseArgs, round } from "./lib/cli.mjs";

const LEN_LONG = 1.65;
const LEN_SHORT = 1.4;
const JAW_WIDE = 0.97;
const JAW_NARROW = 0.88;
const FORE_WIDE = 0.97;
const FORE_NARROW = 0.86;

const HELP = `脸部的几个比例（像素坐标）

  node face-metrics.mjs --cheek x1,y1,x2,y2 --jaw x1,y1,x2,y2 --length x1,y1,x2,y2
                        [--forehead x1,y1,x2,y2] [--top hairline|brow] [--json]

  --cheek     颧骨最宽处的左右两点
  --jaw       下颌角（耳垂到下巴之间的转折处）的左右两点
  --forehead  发际线最宽处的左右两点
  --length    脸长的上下两点；--top brow 时上点取眉心，脸长按眉心到下巴 × 1.5 估算

分界（经验值）：脸长宽比 1.65 以上偏长，1.40 以下偏短；下颌宽是颧宽的 0.97 以上算方，0.88 以下算收窄；
额宽是颧宽的 0.97 以上算宽，0.86 以下算窄。`;

// "x1,y1,x2,y2" → 两个点
function pairOf(value, name) {
  const nums = String(value ?? "").split(/[,;，\s]+/).filter(Boolean).map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) fail(`参数 ${name} 要写成 x1,y1,x2,y2`);
  return [
    { x: nums[0], y: nums[1] },
    { x: nums[2], y: nums[3] },
  ];
}
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

function compute(f) {
  const warns = [];
  const cheek = f.cheek ? pairOf(f.cheek, "--cheek") : null;
  const jaw = f.jaw ? pairOf(f.jaw, "--jaw") : null;
  const forehead = f.forehead ? pairOf(f.forehead, "--forehead") : null;
  const length = f.length ? pairOf(f.length, "--length") : null;
  const top = f.top === undefined || f.top === true ? "hairline" : String(f.top);
  if (!["hairline", "brow"].includes(top)) fail("--top 写 hairline 或 brow");
  if (!cheek || !length) fail(`至少要给 --cheek 和 --length\n\n${HELP}`);

  for (const [name, pr] of [["--cheek", cheek], ["--jaw", jaw], ["--forehead", forehead]]) {
    if (!pr) continue;
    const dy = Math.abs(pr[0].y - pr[1].y);
    const w = Math.abs(pr[0].x - pr[1].x);
    if (dy > Math.max(6, w * 0.12)) warns.push(`${name} 的两个点不在同一条水平线上（高低差 ${round(dy)} 像素）：照片可能歪了，或者不是正面。`);
  }

  const cheekW = dist(...cheek);
  const rawLen = dist(...length);
  const estimated = top === "brow";
  const faceLen = estimated ? rawLen * 1.5 : rawLen;
  const lenRatio = faceLen / cheekW;
  const jawRatio = jaw ? dist(...jaw) / cheekW : null;
  const foreRatio = forehead ? dist(...forehead) / cheekW : null;

  const lenBand = lenRatio >= LEN_LONG ? "偏长" : lenRatio <= LEN_SHORT ? "偏短" : "中等";
  const jawBand = jawRatio === null ? null : jawRatio >= JAW_WIDE ? "方" : jawRatio <= JAW_NARROW ? "收窄" : "中等";
  const foreBand = foreRatio === null ? null : foreRatio >= FORE_WIDE ? "宽" : foreRatio <= FORE_NARROW ? "窄" : "中等";

  if (lenRatio < 1.05) warns.push(`脸长 ${round(faceLen)} 像素只比脸宽 ${round(cheekW)} 像素长一点：--length 的上点是不是取低了，或者 --cheek 取的不是最宽处。`);
  if (lenRatio > 2.4) warns.push(`脸长宽比 ${round(lenRatio, 2)} 不太可能：--length 的下点是不是取到了脖子。`);

  const hints = [];
  if (lenBand === "偏长") hints.push(`脸长宽比 ${round(lenRatio, 2)}，脸偏长：发型用刘海、横向的线条、两侧留蓬松度；眼镜镜框高一点；领口用一字领、圆领、高领比深 V 平衡；耳饰选短的、有分量的。`);
  if (lenBand === "偏短") hints.push(`脸长宽比 ${round(lenRatio, 2)}，脸偏短：发型做出顶部高度、纵向线条、露出额头；领口用 V 领和开领拉长；耳饰选垂坠的。`);
  if (jawBand === "方") hints.push(`下颌宽是颧宽的 ${round(jawRatio, 2)}，下颌偏方：发尾别齐停在颌线，做层次或侧分；镜框别太方；耳饰的坠子别正好落在下颌角。`);
  if (jawBand === "收窄") hints.push(`下颌宽是颧宽的 ${round(jawRatio, 2)}，下颌收得清楚：头发剪到颌线附近很占优势；镜框下缘别比下颌宽。`);
  if (foreBand === "宽") hints.push(`额宽是颧宽的 ${round(foreRatio, 2)}，额头偏宽：侧分或斜刘海收窄额头；帽子别箍得太紧。`);
  if (foreBand === "窄") hints.push(`额宽是颧宽的 ${round(foreRatio, 2)}，额头偏窄：中分、额前做出蓬松度或者往上梳；帽子选浅帽檐。`);

  return {
    top,
    estimated,
    cheekW,
    faceLen,
    lenRatio,
    jawRatio,
    foreRatio,
    lenBand,
    jawBand,
    foreBand,
    hints,
    warns,
  };
}

function print(r) {
  out("脸部比例（像素）");
  out(`  颧宽 ${round(r.cheekW)}    脸长 ${round(r.faceLen)}${r.estimated ? "（估算：眉心到下巴 × 1.5）" : ""}`);
  out(`  脸长宽比 ${round(r.lenRatio, 2)} → ${r.lenBand}（界值 ${LEN_SHORT} / ${LEN_LONG}）`);
  if (r.jawRatio !== null) out(`  下颌宽 ÷ 颧宽 ${round(r.jawRatio, 2)} → ${r.jawBand}（界值 ${JAW_NARROW} / ${JAW_WIDE}）`);
  if (r.foreRatio !== null) out(`  额宽 ÷ 颧宽 ${round(r.foreRatio, 2)} → ${r.foreBand}（界值 ${FORE_NARROW} / ${FORE_WIDE}）`);
  out("");
  if (r.hints.length) {
    out("对应的方向");
    for (const h of r.hints) out(`  · ${h}`);
    out("");
  }
  out("这些是线索，不是脸型结论：脸型分类本身很粗，分界是经验值；发型和眼镜最后要上头试。");
  if (r.warns.length) {
    out("");
    out("需要回头检查的点");
    for (const w of r.warns) out(`  · ${w}`);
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
