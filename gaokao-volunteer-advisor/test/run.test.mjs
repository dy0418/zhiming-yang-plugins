// 高考志愿填报专家的自测：node --test "test/*.test.mjs"（在插件根目录运行）。不需要网络、密钥或第三方包。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { bool, num, parseArgs, parseCsv, readText, siblingOutput } from "../skills/gaokao-volunteer-advisor/scripts/lib/cli.mjs";
import { normalizeRankTable, rankAtScore, scoreAtRank } from "../skills/gaokao-volunteer-advisor/scripts/lib/rank.mjs";
import { createNormal, createRng, normCdf, sampleSd, weightedMean } from "../skills/gaokao-volunteer-advisor/scripts/lib/stats.mjs";
import { Workbook, colName } from "../skills/gaokao-volunteer-advisor/scripts/lib/xlsx.mjs";
import { crc32, zip } from "../skills/gaokao-volunteer-advisor/scripts/lib/zip.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(ROOT, "skills", "gaokao-volunteer-advisor");
const SCRIPTS = join(SKILL, "scripts");
const PYTHON = "C:\\Users\\Jimmy\\.zcode\\preinstalled-tools\\production\\bin\\zcode-python.exe";
const TMP = mkdtempSync(join(tmpdir(), "gaokao-advisor-test-"));
process.on("exit", () => rmSync(TMP, { recursive: true, force: true }));

function run(script, args = [], { cwd = TMP } = {}) {
  const result = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { cwd, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: TMP } });
  return { status: result.status, out: result.stdout, err: result.stderr };
}
const write = (name, data) => {
  const file = join(TMP, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  return file;
};
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const flat = (rank) => [2025, 2024, 2023].map((year) => ({ year, rank }));
const programme = (id, school, extra = {}) => ({ id, school, major: "计算机科学与技术", history: flat(10000), ...extra });
const byId = (data) => Object.fromEntries(data.options.map((item) => [item.id, item]));

// ---------- 概率与随机数 ----------
test("normCdf matches published values and is symmetric", () => {
  assert.equal(normCdf(0), 0.5);
  assert.ok(Math.abs(normCdf(1) - 0.841345) < 1e-5);
  assert.ok(Math.abs(normCdf(1.96) - 0.975) < 1e-4);
  assert.ok(Math.abs(normCdf(-1.2816) - 0.1) < 1e-4);
  assert.ok(Math.abs(normCdf(1.2816) - 0.9) < 1e-4);
  for (const z of [-3, -1.5, -0.3, 0, 0.3, 1.5, 3]) assert.ok(Math.abs(normCdf(-z) - (1 - normCdf(z))) < 1e-9);
  assert.equal(normCdf(-20), 0);
  assert.equal(normCdf(20), 1);
  assert.ok(Number.isNaN(normCdf(NaN)));
});

test("random draws are reproducible and standard normal", () => {
  const first = createRng(7);
  const again = createRng(7);
  assert.deepEqual([first(), first()], [again(), again()]);
  const normal = createNormal(11);
  const draws = Array.from({ length: 40000 }, () => normal());
  const mean = draws.reduce((sum, value) => sum + value, 0) / draws.length;
  assert.ok(Math.abs(mean) < 0.02, `mean ${mean}`);
  assert.ok(Math.abs(sampleSd(draws) - 1) < 0.02, `sd ${sampleSd(draws)}`);
  assert.equal(weightedMean([1, 3], [1, 1]), 2);
  assert.equal(weightedMean([1, 3], [3, 1]), 1.5);
  assert.equal(sampleSd([5]), 0);
});

// ---------- 命令行与文件读取 ----------
test("parseArgs handles flags, aliases, switches and the -- terminator", () => {
  const parsed = parseArgs(["a.json", "-o", "out.json", "--year=2026", "--rank", "-5", "--show-criteria", "--no-x", "--", "--literal"], { booleans: ["showCriteria"], aliases: { o: "output" } });
  assert.deepEqual(parsed._, ["a.json", "--literal"]);
  assert.equal(parsed.output, "out.json");
  assert.equal(parsed.year, "2026");
  assert.equal(parsed.rank, "-5");
  assert.equal(parsed.showCriteria, true);
  assert.equal(parsed.noX, "true");
  assert.equal(parseArgs(["--show-criteria=false"], { booleans: ["showCriteria"] }).showCriteria, false);
});

test("parseCsv handles quotes, embedded newlines, tabs and blank lines", () => {
  const rows = parseCsv('\uFEFFa,b,c\r\n"x, y","he said ""hi""","line\nbreak"\n1,2,3\n');
  assert.deepEqual(rows, [["a", "b", "c"], ["x, y", 'he said "hi"', "line\nbreak"], ["1", "2", "3"]]);
  assert.deepEqual(parseCsv("id\tname\n1\t甲\n"), [["id", "name"], ["1", "甲"]]);
  assert.deepEqual(parseCsv("a;b\n1;2\n"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseCsv("a\n\n \nb\n"), [["a"], ["b"]]);
  assert.deepEqual(parseCsv(""), []);
});

const GBK = new TextDecoder("gbk");
const gbkBytes = new Map();
function toGbk(text) {
  const bytes = [];
  for (const char of text) {
    if (char.charCodeAt(0) < 128) {
      bytes.push(char.charCodeAt(0));
      continue;
    }
    if (!gbkBytes.has(char)) {
      let found = null;
      for (let lead = 0x81; lead <= 0xfe && !found; lead += 1) for (let trail = 0x40; trail <= 0xfe; trail += 1) if (GBK.decode(Uint8Array.of(lead, trail)) === char) found = [lead, trail];
      if (!found) throw new Error(`cannot encode ${char} as GBK`);
      gbkBytes.set(char, found);
    }
    bytes.push(...gbkBytes.get(char));
  }
  return Buffer.from(bytes);
}

test("readText decodes UTF-8, UTF-16 and the GBK files Chinese Excel exports", () => {
  const file = join(TMP, "gbk.csv");
  const text = "院校,专业\n四川大学,计算机";
  writeFileSync(file, toGbk(text));
  assert.ok(!readFileSync(file).includes(0xef), "fixture should not be valid UTF-8");
  assert.equal(readText(file), text);
  writeFileSync(file, Buffer.from("分数,位次\n650,100", "utf8"));
  assert.equal(readText(file), "分数,位次\n650,100");
  writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("分数", "utf16le")]));
  assert.equal(readText(file), "分数");
});

test("num, bool and the default output path accept the ways people write them", () => {
  assert.equal(num("15,800"), 15800);
  assert.equal(num(" 612 "), 612);
  assert.equal(num(""), NaN);
  assert.equal(num(null), NaN);
  assert.equal(num(undefined), NaN);
  assert.equal(bool("是"), true);
  assert.equal(bool("服从"), true);
  assert.equal(bool("0"), false);
  assert.equal(bool(""), undefined);
  assert.equal(bool("x"), undefined);
  assert.equal(siblingOutput(join(TMP, "a", "options.json"), ".assess.json"), join(TMP, "a", "options.assess.json"));
});

// ---------- 一分一段表 ----------
test("normalizeRankTable sorts, de-duplicates and repairs cumulative counts", () => {
  const table = normalizeRankTable([{ score: 648, cum: 165 }, { score: 650, cum: 100 }, { score: 649, cum: 130 }, { score: 648, cum: 160 }, { score: 647, cum: 120 }], "2025");
  assert.deepEqual(table, [
    { score: 650, cum: 100, width: 1 },
    { score: 649, cum: 130, width: 1 },
    { score: 648, cum: 165, width: 1 },
    { score: 647, cum: 165, width: 1 },
  ]);
});

test("scoreAtRank and rankAtScore interpolate inside coarse bands", () => {
  const fine = normalizeRankTable([[650, 100], [649, 130], [648, 165]]);
  assert.deepEqual(scoreAtRank(fine, 140), { beyond: false, score: 648, frac: 648 + 25 / 35, width: 1, band: [131, 165] });
  assert.deepEqual(scoreAtRank(fine, 50), { beyond: false, score: 650, frac: 650.5, width: 1, band: [1, 100] });
  assert.equal(scoreAtRank(fine, 500).beyond, true);
  assert.equal(scoreAtRank([], 1).beyond, true);
  assert.deepEqual(rankAtScore(fine, 649), { rank: 130, exact: true, width: 1, band: [101, 130] });
  const coarse = normalizeRankTable([[610, 15000], [600, 20000], [595, 22000]]);
  assert.deepEqual(scoreAtRank(coarse, 21000), { beyond: false, score: 595, frac: 597.5, width: 5, band: [20001, 22000] });
  assert.deepEqual(rankAtScore(coarse, 604), { rank: 18000, exact: false, width: 10, band: [15001, 20000] });
  assert.equal(rankAtScore(coarse, 611).rank, NaN);
  assert.equal(rankAtScore(coarse, 590).rank, NaN);
  assert.equal(rankAtScore([], 600).rank, NaN);
});

test("rank-convert turns this year's score into earlier years' equivalent scores", () => {
  const input = write("locate.json", {
    candidate: { year: 2026, score: 612 },
    tables: {
      2026: { rows: [[614, 9000], [613, 9500], [612, 10100], [611, 10700]], complete: true },
      2025: [[601, 8800], [600, 9600], [599, 10300], [598, 10900]],
    },
    lines: { 2026: { 本科: 480, 特控: 530 }, 2025: { 本科: 470, 特控: 520 } },
  });
  const output = join(TMP, "locate.out.json");
  const result = run("rank-convert.mjs", [input, "-o", output]);
  assert.equal(result.status, 0, result.err);
  const data = readJson(output);
  assert.equal(data.summary.rank, 10100);
  assert.deepEqual(data.summary.sameScoreBand, [9501, 10100]);
  assert.equal(data.summary.equivalents[2025], 599);
  assert.equal(data.years[0].equivalentScoreFrac, 599.3);
  assert.deepEqual(data.years[0].bandRange, [600, 599]);
  assert.equal(data.years[0].bandWidth, 1);
  assert.equal(data.years[0].lineName, "特殊类型招生控制线");
  assert.equal(data.years[0].line, 520);
  assert.equal(data.years[0].lineDiff, 82);
  assert.equal(data.years[0].lineEquivalentScore, 602);
  assert.equal(data.current.rankShareOfTable, 0.9439);
  assert.match(result.out, /位次换算/);
  assert.match(result.out, /前 94\.4%/);
  assert.match(result.out, /线差法按特殊类型招生控制线折算/);
  assert.ok(existsSync(join(TMP, "locate.locate.json")) === false, "an explicit -o must be the only output");
});

test("rank-convert defaults its output next to the input and uses an exact rank as given", () => {
  const input = write("exact/locate.json", {
    candidate: { year: 2026, rank: 21000 },
    tables: { 2026: [[610, 15000], [600, 20000], [595, 22000]], 2025: [[610, 15000], [600, 20000], [595, 22000]] },
  });
  const result = run("rank-convert.mjs", [input]);
  assert.equal(result.status, 0, result.err);
  const data = readJson(join(TMP, "exact", "locate.locate.json"));
  assert.equal(data.current.score, 595);
  assert.deepEqual(data.current.sameScoreBand, [20001, 22000]);
  assert.equal(data.years[0].equivalentScore, 598);
  assert.equal(data.years[0].bandWidth, 5);
  assert.equal(data.current.rankShareOfTable, null);
  assert.ok(data.warnings.some((message) => /5 分一段/.test(message)));
  assert.doesNotMatch(result.out, /排在/);
});

test("rank-convert refuses tables it cannot read instead of guessing", () => {
  const unknown = write("unknown.json", { candidate: { year: 2026, score: 600 }, tables: { 2026: [{ 分数: 650, 本段人数: 10 }] } });
  const first = run("rank-convert.mjs", [unknown]);
  assert.equal(first.status, 1);
  assert.match(first.err, /没有识别到「分数」和「累计人数」两列/);
  const missingRow = write("missing-row.json", { candidate: { year: 2026, score: 612 }, tables: { 2026: [[614, 9000], [611, 10700]] } });
  const interpolated = run("rank-convert.mjs", [missingRow, "-o", join(TMP, "missing-row.out.json")]);
  assert.equal(interpolated.status, 0, interpolated.err);
  assert.equal(readJson(join(TMP, "missing-row.out.json")).summary.rank, 10133);
  const offTable = write("off-table.json", { candidate: { year: 2026, rank: 99999 }, tables: { 2026: [[614, 9000], [613, 9500]] } });
  assert.equal(run("rank-convert.mjs", [offTable]).status, 1);
  const mismatch = write("mismatch.json", { candidate: { year: 2026, score: 614, rank: 9400 }, tables: { 2026: [[614, 9000], [613, 9500]], 2025: [[601, 8800], [600, 9600]] } });
  const warned = run("rank-convert.mjs", [mismatch, "-o", join(TMP, "mismatch.out.json")]);
  assert.equal(warned.status, 0, warned.err);
  assert.ok(readJson(join(TMP, "mismatch.out.json")).warnings.some((message) => /不一致/.test(message)));
});

test("score tables can be referenced as CSV and JSON files, resolved against the input file", () => {
  mkdirSync(join(TMP, "tables"), { recursive: true });
  // 整张一分一段表都是从考试院下载的文件，路径相对输入文件解析，CSV 还可能是 Excel 导出的 GBK 编码
  writeFileSync(join(TMP, "tables", "table-2025.csv"), toGbk("分数,累计人数\n601,9870\n600,10100\n599,10330\n"));
  writeFileSync(join(TMP, "tables", "table-2026.json"), JSON.stringify([[612, 10100], [611, 10290], [610, 10480]]));
  const input = write("tables/locate.json", { candidate: { year: 2026, score: 612 }, tables: { 2026: "table-2026.json", 2025: "table-2025.csv" } });
  const output = join(TMP, "tables", "out.json");
  const result = run("rank-convert.mjs", [input, "-o", output]);
  assert.equal(result.status, 0, result.err);
  const data = readJson(output);
  assert.equal(data.summary.rank, 10100);
  assert.equal(data.years[0].equivalentScore, 600);
  const outside = write("tables/outside.json", { candidate: { year: 2026, score: 612 }, tables: { 2026: "../tables/table-2026.json" } });
  assert.equal(run("rank-convert.mjs", [outside, "-o", join(TMP, "tables", "outside.out.json")]).status, 0);
  assert.equal(run("rank-convert.mjs", [write("tables/escape.json", { tables: { 2026: "no-such-table.csv" } }), "-o", join(TMP, "tables", "x.json")]).status, 1);
});

// ---------- 录取概率与志愿表模拟 ----------
test("a candidate at a programme's historical cutoff is estimated at fifty-fifty", () => {
  const output = join(TMP, "fifty.json");
  const input = write("fifty-in.json", { candidate: { year: 2026, rank: 10000, mode: "major" }, options: [programme("A", "甲大学")] });
  const result = run("assess.mjs", [input, "-o", output]);
  assert.equal(result.status, 0, result.err);
  const data = readJson(output);
  const a = data.options[0];
  assert.equal(a.level, 10000);
  assert.equal(a.tier, "稳");
  assert.ok(Math.abs(a.p - 0.5) < 1e-9);
  assert.ok(Math.abs(a.rankFor90 - 10000 * Math.exp(-1.2815515655446004 * a.sigma)) <= 1);
  assert.ok(a.rankFor90 < a.level && a.rankFor10 > a.level);
  assert.ok(Math.abs(a.pFinal - 0.5) < 0.02, `pFinal ${a.pFinal}`);
  assert.ok(Math.abs(a.pWanted - 0.5) < 0.02);
  assert.ok(Math.abs(data.summary.slide.moderate - 0.5) < 0.02);
  assert.equal(a.confidence, "中");
  assert.deepEqual(data.checks.map((check) => check.code), ["few_safety", "no_floor", "slide_risk"]);
  assert.match(result.out, /录取概率估算/);
});

test("programmes are sorted into reach, match, safety and floor by probability", () => {
  const tiers = {};
  for (const rank of [10612, 9717, 8651, 7686]) {
    const input = write(`tier-${rank}.json`, { candidate: { year: 2026, rank, mode: "major" }, options: [programme("A", "甲大学")] });
    const output = join(TMP, `tier-${rank}.out.json`);
    assert.equal(run("assess.mjs", [input, "-o", output]).status, 0);
    const [a] = readJson(output).options;
    tiers[a.tier] = a.p;
  }
  assert.deepEqual(Object.keys(tiers), ["冲", "稳", "保", "垫"]);
  assert.ok(Math.abs(tiers["冲"] - 0.3) < 0.01);
  assert.ok(Math.abs(tiers["稳"] - 0.6) < 0.01);
  assert.ok(Math.abs(tiers["保"] - 0.9) < 0.01);
  assert.ok(tiers["垫"] > 0.97);
});

test("a smaller plan this year lowers the estimated cutoff, and recent years count more", () => {
  const seated = [2025, 2024, 2023].map((year) => ({ year, rank: 10000, seats: 50 }));
  const input = write("plan.json", {
    candidate: { year: 2026, rank: 10000 },
    options: [
      programme("A", "甲大学", { history: seated }),
      programme("B", "乙大学", { history: seated, plan: [{ year: 2026, seats: 25 }] }),
      programme("C", "丙大学", { history: [{ year: 2025, rank: 8000 }, { year: 2024, rank: 12000 }, { year: 2023, rank: 16000 }] }),
      programme("D", "丁大学", { history: [{ year: 2025, rank: 100 }, { year: 2024, rank: 10000 }, { year: 2023, rank: 1000000 }] }),
    ],
  });
  const output = join(TMP, "plan.out.json");
  assert.equal(run("assess.mjs", [input, "-o", output]).status, 0);
  const data = readJson(output);
  const { A, B, C, D } = byId(data);
  assert.equal(A.level, 10000);
  assert.ok(Math.abs(B.level - 6156) <= 2, `B.level ${B.level}`);
  assert.ok(B.planShift < 0 && B.p < A.p);
  assert.equal(B.confidence, "低");
  const expected = Math.exp((Math.log(8000) * 1 + Math.log(12000) * 0.7 + Math.log(16000) * 0.49) / 2.19);
  assert.ok(Math.abs(C.level - expected) <= 1);
  assert.ok(C.sigma > A.sigma, "a cutoff that moved a lot in the past should be less certain");
  assert.equal(D.sigma, 0.6);
  assert.equal(D.confidence, "中", "a volatile cutoff widens the probability band; it is a data-quality question only when flagged");
});

test("earlier volunteers take the file before later ones", () => {
  const reach = programme("R", "丙大学", { history: flat(9500) });
  const safety = programme("S", "丁大学", { history: flat(12000) });
  const both = (name, list) => {
    const input = write(`${name}.json`, { candidate: { year: 2026, rank: 10000 }, options: list });
    const output = join(TMP, `${name}.out.json`);
    assert.equal(run("assess.mjs", [input, "-o", output]).status, 0);
    return readJson(output);
  };
  const safetyFirst = both("order-a", [safety, reach]);
  const reachFirst = both("order-b", [reach, safety]);
  const first = byId(safetyFirst);
  const second = byId(reachFirst);
  assert.ok(Math.abs(first.R.p - second.R.p) < 1e-12, "standalone probability must not depend on order");
  assert.ok(first.R.pFinal < 0.03, `safety first: reach reached only when safety fails (${first.R.pFinal})`);
  assert.ok(second.R.pFinal > 0.25, `reach first keeps its own chance (${second.R.pFinal})`);
  assert.ok(first.S.pFinal > second.S.pFinal + 0.2);
  assert.equal(safetyFirst.summary.outcome.median, "S");
  assert.equal(safetyFirst.summary.outcome.medianTier, "保");
  for (const data of [safetyFirst, reachFirst]) {
    const total = data.options.reduce((sum, item) => sum + item.pFinal, 0) + data.summary.slide.moderate;
    assert.ok(Math.abs(total - 1) < 1e-9, "one file, one placement: every simulation ends somewhere");
  }
  assert.ok(safetyFirst.checks.some((check) => check.code === "early_safety"));
});

test("all-reach tables slide, and correlated cutoffs slide more than independent ones", () => {
  const input = write("reach.json", { candidate: { year: 2026, rank: 10000 }, options: ["A", "B", "C", "D", "E"].map((id) => programme(id, `${id}大学`, { history: flat(9424) })) });
  const output = join(TMP, "reach.out.json");
  const result = run("assess.mjs", [input, "-o", output]);
  assert.equal(result.status, 0, result.err);
  const data = readJson(output);
  const { independent, moderate, correlated } = data.summary.slide;
  assert.ok(Math.abs(independent - 0.7 ** 5) < 0.015, `independent ${independent}`);
  assert.ok(moderate > independent && moderate < correlated);
  assert.ok(Math.abs(correlated - 0.7) < 0.015, `correlated ${correlated}`);
  assert.equal(data.checks.find((check) => check.code === "slide_risk").level, "error");
  assert.match(result.out, /必须处理/);
});

test("in the group mode, declining reassignment turns a mismatch into a rejection", () => {
  const group = (extra) => ({ id: "G", school: "戊大学", group: "02", history: flat(10000), ...extra });
  const one = (name, extra) => {
    const input = write(`${name}.json`, { candidate: { year: 2026, rank: 10000, mode: "group" }, options: [group(extra)] });
    const output = join(TMP, `${name}.out.json`);
    assert.equal(run("assess.mjs", [input, "-o", output]).status, 0);
    return readJson(output);
  };
  const decline = one("g-decline", { obey: false });
  const obey = one("g-obey", { obey: true });
  const assumed = one("g-assumed", {});
  const strict = one("g-strict", { obey: true, acceptHistory: flat(9000) });
  assert.ok(Math.abs(decline.options[0].pRejected - 0.2395) < 0.02, `rejected ${decline.options[0].pRejected}`);
  assert.equal(decline.options[0].pAdjusted, 0);
  assert.ok(decline.checks.some((check) => check.code === "reject_risk"));
  assert.ok(Math.abs(obey.options[0].pAdjusted - 0.2395) < 0.02, `adjusted ${obey.options[0].pAdjusted}`);
  assert.equal(obey.options[0].pRejected, 0);
  assert.ok(obey.checks.some((check) => check.code === "adjust_risk"));
  assert.ok(assumed.checks.some((check) => check.code === "assumption" && /服从/.test(check.message)));
  assert.equal(decline.checks.filter((check) => check.code === "assumption").length, 1, "the accept-line assumption is reported once for the whole table");
  assert.equal(assumed.checks.filter((check) => check.code === "assumption").length, 2, "…plus one for obeying reassignment");
  assert.ok(assumed.options[0].acceptEstimated && !strict.options[0].acceptEstimated);
  assert.ok(Math.abs(strict.options[0].pWanted - 0.1757) < 0.02, `wanted ${strict.options[0].pWanted}`);
});

test("assess flags the structural mistakes a reviewer would look for", () => {
  const input = write("checks.json", {
    candidate: { year: 2026, rank: 10000, slots: 3 },
    options: [
      programme("H", "H大学", { history: flat(12000) }),
      programme("A", "A大学", { history: flat(9424) }),
      programme("B", "B大学", { history: flat(9424) }),
      programme("C", "C大学", { history: flat(9424) }),
      programme("D", "A大学", { history: flat(9424) }),
      programme("E", "E大学", { history: flat(12000), flags: ["选科不符：未选化学"] }),
      programme("F", "F大学", { history: [] }),
      programme("G", "G大学", { history: flat(6000) }),
    ],
  });
  const output = join(TMP, "checks.out.json");
  const result = run("assess.mjs", [input, "-o", output]);
  assert.equal(result.status, 0, result.err);
  const data = readJson(output);
  const codes = data.checks.map((check) => check.code);
  for (const code of ["over_slots", "duplicate", "ineligible", "no_data", "few_safety", "no_floor", "slide_risk", "hopeless", "early_safety", "gap", "structure", "wasted_slot"]) {
    assert.ok(codes.includes(code), `missing check ${code}; got ${codes.join(",")}`);
  }
  assert.match(data.checks.find((check) => check.code === "wasted_slot").message, /A（单独看 30%，表内只有 [\d.]+%）排在 H（95%）之后/, "the message should name where the misplaced volunteer has to move");
  assert.equal(data.checks.find((check) => check.code === "slide_risk").level, "warn");
  assert.equal(data.summary.evaluated, 6, "ineligible and data-less options are not counted");
  const placed = data.options.reduce((sum, item) => sum + (item.pFinal || 0), 0) + data.summary.slide.moderate;
  assert.ok(Math.abs(placed - 1) < 1e-9, `ineligible options must not take a placement: placed ${placed}`);
  assert.equal(data.options[5].tier, "保");
  assert.equal(data.options[5].pFinal, undefined);
  assert.match(result.out, /不可填报/);
  assert.equal(data.options[7].tier, "冲");
  const roomy = write("roomy.json", { candidate: { year: 2026, rank: 10000, slots: 20 }, options: [programme("A", "甲大学")] });
  assert.ok(run("assess.mjs", [roomy, "-o", join(TMP, "roomy.out.json")]).status === 0);
  assert.ok(readJson(join(TMP, "roomy.out.json")).checks.some((check) => check.code === "under_slots"));
});

test("assess reads a spreadsheet export with Chinese headers as well as JSON", () => {
  const csv = join(TMP, "options.csv");
  writeFileSync(csv, toGbk("编号,院校,专业,2025位次,2024位次,2023位次,可靠度,来源\nA,甲大学,计算机,10000,10000,10000,A,省考试院\n"));
  const output = join(TMP, "csv.out.json");
  const result = run("assess.mjs", [csv, "--rank", "10000", "--year", "2026", "-o", output]);
  assert.equal(result.status, 0, result.err);
  const a = readJson(output).options[0];
  assert.equal(a.school, "甲大学");
  assert.equal(a.major, "计算机");
  assert.deepEqual(a.ranks, [10000, 10000, 10000]);
  assert.ok(Math.abs(a.p - 0.5) < 1e-9);
  assert.equal(a.confidence, "高");
  assert.equal(a.source, "省考试院");
});

test("history given as minimum scores is converted with the score table", () => {
  const input = write("scores.json", {
    candidate: { year: 2026, rank: 10000 },
    rankTables: { 2025: [[601, 8800], [600, 9600], [599, 10300]] },
    options: [{ id: "A", school: "甲大学", major: "计算机", history: [{ year: 2025, score: 600 }, { year: 2024, rank: 10000 }, { year: 2023, rank: 10000 }] }],
  });
  const output = join(TMP, "scores.out.json");
  assert.equal(run("assess.mjs", [input, "-o", output]).status, 0);
  assert.deepEqual(readJson(output).options[0].ranks, [10000, 10000, 9600]);
});

test("assess refuses to guess without a rank", () => {
  const input = write("norank.json", { candidate: { year: 2026 }, options: [programme("A", "甲大学")] });
  const result = run("assess.mjs", [input, "-o", join(TMP, "x.json")]);
  assert.equal(result.status, 1);
  assert.match(result.err, /位次/);
  assert.equal(run("assess.mjs", [join(TMP, "nope.json")]).status, 1);
});

// ---------- 方案比选 ----------
test("decide ranks alternatives by weighted scores and shows what would flip the result", () => {
  const input = write("decide.json", {
    criteria: [
      { key: "x", name: "维度甲", weight: 3 },
      { key: "y", name: "维度乙", weight: 1 },
    ],
    seed: 3,
    alternatives: [
      { id: "A", name: "甲", scores: { x: 5, y: 3 } },
      { id: "B", name: "乙", scores: { x: 3, y: 5 } },
      { id: "C", name: "丙", scores: { x: 1, y: 1 }, veto: ["色觉异常不可报"] },
    ],
  });
  const output = join(TMP, "decide.out.json");
  const result = run("decide.mjs", [input, "-o", output]);
  assert.equal(result.status, 0, result.err);
  const data = readJson(output);
  const { A, B, C } = Object.fromEntries(data.alternatives.map((item) => [item.id, item]));
  assert.equal(A.total, 87.5);
  assert.equal(B.total, 62.5);
  assert.equal(A.rank, 1);
  assert.equal(B.rank, 2);
  assert.equal(C.rank, null);
  assert.deepEqual(A.strengths, ["维度甲"]);
  assert.deepEqual(A.weaknesses, ["维度乙"]);
  assert.equal(data.flip.gap, 25);
  assert.equal(data.flip.verdict, "稳健");
  assert.ok(A.top1Share > 0.9);
  const x = data.flip.byCriterion.find((item) => item.key === "x");
  const y = data.flip.byCriterion.find((item) => item.key === "y");
  assert.equal(x.needed, 1);
  assert.equal(x.topBetter, true);
  assert.equal(y.needed, 3);
  assert.equal(y.topBetter, false);
  assert.equal(data.flip.minScoreGain, 1.3);
  assert.match(result.out, /把「维度乙」的权重从 1 提到 3，两者打平/);
});

test("scaling every weight leaves the decision unchanged, and a tie is called a tie", () => {
  const build = (weight) => ({
    weightNoise: 0,
    scoreNoise: 0,
    criteria: [
      { key: "x", name: "维度甲", weight: 3 * weight },
      { key: "y", name: "维度乙", weight: 1 * weight },
    ],
    alternatives: [
      { name: "甲", scores: { x: 5, y: 3 } },
      { name: "乙", scores: { x: 3, y: 5 } },
    ],
  });
  const plain = write("scale1.json", build(1));
  const tenfold = write("scale10.json", build(10));
  assert.equal(run("decide.mjs", [plain, "-o", join(TMP, "scale1.out.json")]).status, 0);
  assert.equal(run("decide.mjs", [tenfold, "-o", join(TMP, "scale10.out.json")]).status, 0);
  const a = readJson(join(TMP, "scale1.out.json"));
  const b = readJson(join(TMP, "scale10.out.json"));
  assert.equal(a.alternatives[0].total, b.alternatives[0].total);
  assert.equal(a.flip.minScoreGain, b.flip.minScoreGain);
  assert.equal(a.flip.byCriterion.find((item) => item.key === "x").gain, 1.3);
  assert.equal(a.alternatives[0].top1Share, 1);
  assert.equal(a.alternatives[1].top1Share, 0);
  const tie = write("tie.json", { seed: 5, criteria: [{ key: "x", name: "甲", weight: 1 }, { key: "y", name: "乙", weight: 1 }], alternatives: [{ name: "A", scores: { x: 5, y: 1 } }, { name: "B", scores: { x: 1, y: 5 } }] });
  const output = join(TMP, "tie.out.json");
  assert.equal(run("decide.mjs", [tie, "-o", output]).status, 0);
  const tied = readJson(output);
  assert.equal(tied.flip.gap, 0);
  assert.equal(tied.flip.verdict, "不分伯仲");
  assert.ok(Math.abs(tied.alternatives[0].top1Share - 0.5) < 0.05);
});

test("decide fills in the default dimensions and marks the ones it had to assume", () => {
  const input = write("decide-default.json", { weightNoise: 0, scoreNoise: 0, alternatives: [{ name: "甲", scores: { platform: 5, career: 4 } }, { name: "乙", scores: { platform: 3, career: 5 } }] });
  const output = join(TMP, "decide-default.out.json");
  const result = run("decide.mjs", [input, "-o", output]);
  assert.equal(result.status, 0, result.err);
  const data = readJson(output);
  assert.equal(data.criteria.length, 8);
  assert.equal(data.criteria.reduce((sum, item) => sum + item.share, 0).toFixed(4), "1.0000");
  assert.deepEqual(data.alternatives[0].estimated.sort(), ["cost", "discipline", "fit", "further", "location", "program"]);
  assert.equal(data.alternatives[0].top1Share, 1);
  assert.match(result.out, /\*/);
  const shown = run("decide.mjs", ["--show-criteria"]);
  assert.equal(shown.status, 0);
  assert.match(shown.out, /深造机会/);
  assert.equal(run("decide.mjs", [write("one.json", { alternatives: [{ name: "甲" }] })]).status, 1);
  assert.ok(existsSync(join(TMP, "one.decide.json")) === false);
  const defaulted = write("defaulted.json", { weightNoise: 0, scoreNoise: 0, alternatives: [{ name: "甲", scores: { x: 5 } }, { name: "乙", scores: { x: 2 } }], criteria: [{ key: "x", name: "甲", weight: 1 }] });
  assert.equal(run("decide.mjs", [defaulted]).status, 0);
  assert.equal(readJson(siblingOutput(defaulted, ".decide.json")).alternatives[0].rank, 1);
});

// ---------- ZIP 与 xlsx ----------
function unzip(packed) {
  const end = packed.length - 22;
  assert.equal(packed.readUInt32LE(end), 0x06054b50, "end of central directory");
  let offset = packed.readUInt32LE(end + 16);
  const files = [];
  while (offset < end) {
    assert.equal(packed.readUInt32LE(offset), 0x02014b50);
    const method = packed.readUInt16LE(offset + 10);
    const crc = packed.readUInt32LE(offset + 16);
    const size = packed.readUInt32LE(offset + 20);
    const raw = packed.readUInt32LE(offset + 24);
    const nameLength = packed.readUInt16LE(offset + 28);
    const local = packed.readUInt32LE(offset + 42);
    const name = packed.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    assert.equal(packed.readUInt32LE(local), 0x04034b50);
    assert.equal(packed.readUInt16LE(local + 8), method, `${name}: local method`);
    assert.equal(packed.readUInt32LE(local + 14), crc, `${name}: local crc`);
    assert.equal(packed.readUInt32LE(local + 18), size, `${name}: local size`);
    assert.equal(packed.readUInt32LE(local + 22), raw, `${name}: local uncompressed size`);
    const start = local + 30 + packed.readUInt16LE(local + 26) + packed.readUInt16LE(local + 28);
    const content = method === 8 ? inflateRawSync(packed.subarray(start, start + size)) : packed.subarray(start, start + size);
    assert.equal(content.length, raw, name);
    assert.equal(crc32(content), crc, name);
    files.push({ name, data: content });
    offset += 46 + nameLength + packed.readUInt16LE(offset + 30) + packed.readUInt16LE(offset + 32);
  }
  return files;
}

function wellFormed(source, where) {
  const stack = [];
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+(?:="[^"]*"|='[^']*'))*)\s*(\/?)>|[^<]+|</g;
  let last = 0;
  for (const match of source.matchAll(token)) {
    assert.equal(match.index, last, `${where}: 多出的「<」：${source.slice(last, last + 40)}`);
    last = match.index + match[0].length;
    const [text, closing, opening, attributes, selfClosing] = match;
    if (opening) {
      for (const attribute of attributes.matchAll(/\s+([^\s=/>]+)((?:="[^"]*"|='[^']*'))?/g)) assert.ok(attribute[2], `${where}: <${opening}> 的属性 ${attribute[1]} 没有加引号`);
      if (!selfClosing) stack.push(opening);
    } else if (closing) assert.equal(stack.pop(), closing, `${where}: 标签不配对`);
    else assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text), `${where}: 文本里有未转义的 &`);
  }
  assert.equal(stack.length, 0, `${where}: 没有闭合的标签 ${stack.join(", ")}`);
}

/** 用独立工具再读一遍：Python 标准库逐个解析 XML 部件、校验 ZIP；装了 openpyxl 时再用它打开工作簿。 */
function checkWithPython(file) {
  if (!existsSync(PYTHON)) return "skipped: zcode-python not found";
  const code = [
    "import sys, zipfile, xml.etree.ElementTree as ET",
    "z = zipfile.ZipFile(sys.argv[1])",
    "assert z.testzip() is None, 'corrupt member'",
    "for name in z.namelist():",
    "    if name.endswith(('.xml', '.rels')):",
    "        ET.fromstring(z.read(name))",
    "try:",
    "    import openpyxl",
    "    book = openpyxl.load_workbook(sys.argv[1])",
    "    print('openpyxl', book.sheetnames, book[book.sheetnames[0]].max_row, book[book.sheetnames[0]].max_column)",
    "except ImportError:",
    "    print('xml ok, openpyxl not installed')",
  ].join("\n");
  const result = spawnSync(PYTHON, ["-I", "-X", "utf8", "-c", code, file], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stderr}`);
  return result.stdout.trim();
}

test("zip writes entries that inflate back with the right checksum", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  const packed = zip([
    { name: "a.txt", data: "hello".repeat(1000) },
    { name: "dir/b.xml", data: "<x>中文</x>" },
    { name: "c.bin", data: Buffer.from([0, 1, 2, 255]) },
  ]);
  const files = unzip(packed);
  assert.deepEqual(files.map((file) => file.name), ["a.txt", "dir/b.xml", "c.bin"]);
  assert.equal(files[0].data.toString(), "hello".repeat(1000));
  assert.equal(files[1].data.toString(), "<x>中文</x>");
  assert.deepEqual([...files[2].data], [0, 1, 2, 255]);
});

/** 读出某个单元格样式里的字体颜色（六位十六进制），用来断言配色 */
function cellColor(parts, sheetXml, ref) {
  const styles = parts["xl/styles.xml"];
  const styleId = Number(sheetXml.match(new RegExp(`<c r="${ref}" s="(\\d+)"`))?.[1]);
  const cellXfs = [...styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)[1].matchAll(/<xf [^>]*?>/g)].map((match) => match[0]);
  const fontId = Number(cellXfs[styleId].match(/fontId="(\d+)"/)[1]);
  const fonts = [...styles.match(/<fonts[^>]*>([\s\S]*?)<\/fonts>/)[1].matchAll(/<font>.*?<\/font>/g)].map((match) => match[0]);
  return fonts[fontId].match(/<color rgb="FF([0-9A-F]{6})"/)?.[1];
}

test("Workbook writes a well-formed xlsx that independent parsers accept", () => {
  const book = new Workbook({ title: "测试 & 书" });
  const head = book.style({ bold: true, color: "FFFFFF", fill: "16202E", align: "center", border: true });
  const percent = book.style({ percent: true, color: "C44536" });
  assert.equal(book.style({ bold: true, color: "FFFFFF", fill: "16202E", align: "center", border: true }), head, "identical styles share one definition");
  book.addSheet("志愿表", { cols: [{ width: 8 }, { width: 20 }], rows: [[{ v: "A & B <c>", s: head }, { v: "概率", s: head }], [1, { v: 0.625, s: percent }], ["中文\n换行", null], []], freeze: { rows: 1, cols: 1 }, merges: ["A1:B1"] });
  book.addSheet("表二", { rows: [["x"]] });
  const file = join(TMP, "book.xlsx");
  writeFileSync(file, book.toBuffer({ date: new Date(Date.UTC(2026, 5, 26, 8, 0, 0)) }));
  const parts = Object.fromEntries(unzip(readFileSync(file)).map((part) => [part.name, part.data.toString("utf8")]));
  assert.deepEqual(Object.keys(parts).sort(), ["[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
  for (const [name, source] of Object.entries(parts)) wellFormed(source, name);
  assert.match(parts["xl/worksheets/sheet1.xml"], /<c r="A1" s="\d+" t="inlineStr"><is><t xml:space="preserve">A &amp; B &lt;c&gt;<\/t><\/is><\/c>/);
  assert.match(parts["xl/worksheets/sheet1.xml"], /<c r="B2" s="\d+"><v>0\.625<\/v><\/c>/);
  assert.match(parts["xl/worksheets/sheet1.xml"], /<pane xSplit="1" ySplit="1" topLeftCell="B2"/);
  assert.match(parts["xl/worksheets/sheet1.xml"], /<mergeCell ref="A1:B1"\/>/);
  assert.equal((parts["xl/worksheets/sheet1.xml"].match(/<row /g) || []).length, 3, "empty rows are not written");
  assert.match(parts["xl/styles.xml"], /<numFmt numFmtId="164" formatCode="0\.0%"\/>/);
  // 百分比单元格必须真的引用百分比格式，光有格式定义不算
  const percentStyle = Number(parts["xl/worksheets/sheet1.xml"].match(/<c r="B2" s="(\d+)">/)?.[1]);
  const cellXfs = [...parts["xl/styles.xml"].match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)[1].matchAll(/<xf [^>]*?>/g)].map((match) => match[0]);
  assert.match(cellXfs[percentStyle], /numFmtId="164"/);
  assert.match(cellXfs[percentStyle], /applyNumberFormat="1"/);
  assert.match(cellXfs[0], /numFmtId="0"/);
  assert.doesNotMatch(cellXfs[0], /applyNumberFormat/);
  assert.equal((parts["xl/styles.xml"].match(/<fill>/g) || []).length, (parts["xl/styles.xml"].match(/<\/fill>/g) || []).length);
  assert.match(parts["xl/workbook.xml"], /<sheet name="志愿表" sheetId="1" r:id="rId1"\/>/);
  assert.match(parts["docProps/core.xml"], /<dc:title>测试 &amp; 书<\/dc:title>/);
  assert.match(parts["docProps/core.xml"], /<dcterms:created xsi:type="dcterms:W3CDTF">2026-06-26T08:00:00Z<\/dcterms:created>/);
  assert.match(checkWithPython(file), /openpyxl \['志愿表', '表二'\] 3 2|xml ok/);
  assert.deepEqual([0, 25, 26, 51, 52].map(colName), ["A", "Z", "AA", "AZ", "BA"]);
});

// ---------- 志愿表 ----------
test("build-plan turns an assessment into a workbook with the supporting sheets", () => {
  const locateInput = write("chain/locate.json", {
    candidate: { year: 2026, score: 612 },
    tables: { 2026: [[614, 9000], [613, 9500], [612, 10100], [611, 10700]], 2025: [[601, 8800], [600, 9600], [599, 10300], [598, 10900]] },
    lines: { 2026: { 特控: 530 }, 2025: { 特控: 520 } },
  });
  const locateOut = join(TMP, "chain", "locate.out.json");
  assert.equal(run("rank-convert.mjs", [locateInput, "-o", locateOut]).status, 0);
  const assessInput = write("chain/options.json", {
    candidate: { year: 2026, rank: 10100, score: 612, province: "四川", subject: "物理+化学+生物", batch: "本科批", slots: 5, mode: "group", majorsPerGroup: 2, name: "李同学" },
    options: [
      { id: "V01", school: "甲大学", group: "02", history: flat(9424), majors: ["计算机科学与技术", "软件工程"], obey: true, subject: "物理+化学", source: "省考试院《2025 年录取统计》" },
      { id: "V02", school: "乙大学", group: "01", history: flat(11000), majors: ["电子信息工程"], obey: false, subject: "物理+化学" },
      { id: "V03", school: "丙大学", group: "03", note: "缺历年数据" },
      { id: "V04", school: "丁大学", group: "01", history: flat(12000), flags: ["选科不符"] },
      { id: "V05", school: "戊大学", group: "01", history: flat(13000), majors: ["自动化"], obey: true, subject: "物理" },
    ],
  });
  const assessOut = join(TMP, "chain", "assess.json");
  assert.equal(run("assess.mjs", [assessInput, "-o", assessOut]).status, 0);
  const xlsx = join(TMP, "chain", "plan.xlsx");
  const result = run("build-plan.mjs", [assessOut, "-o", xlsx, "--locate", locateOut, "--as-of", "2026-06-26"]);
  assert.equal(result.status, 0, result.err);
  const parts = Object.fromEntries(unzip(readFileSync(xlsx)).map((part) => [part.name, part.data.toString("utf8")]));
  for (const [name, source] of Object.entries(parts)) wellFormed(source, name);
  assert.match(parts["xl/workbook.xml"], /志愿表.*风险核对.*定位换算.*数据来源.*口径说明/);
  const sheet = parts["xl/worksheets/sheet1.xml"];
  for (const header of ["院校", "专业组", "选科要求", "2023 年位次", "2025 年位次", "预估位次", "录取概率", "表内概率", "录到所报专业", "被调剂", "专业 1", "专业 2", "服从调剂", "可靠度", "备注"]) assert.ok(sheet.includes(header), `header ${header}`);
  assert.match(sheet, /<t xml:space="preserve">考生：李同学　｜　省份：四川　｜　选科：物理\+化学\+生物　｜　批次：本科批　｜　分数：612　｜　位次：10,100　｜　志愿数：5 \/ 5　｜　策略：均衡<\/t>/);
  assert.match(sheet, /<t xml:space="preserve">整表模拟（20000 次）：/);
  assert.match(sheet, /<pane xSplit="3" ySplit="4" topLeftCell="D5"/);
  assert.match(sheet, /<autoFilter ref="A4:R9"\/>/);
  assert.match(sheet, /<t xml:space="preserve">计算机科学与技术<\/t>/);
  assert.match(sheet, /<t xml:space="preserve">不服从<\/t>/);
  assert.match(sheet, /<t xml:space="preserve">无数据<\/t>/);
  assert.match(sheet, /不可填报/);
  // 两列概率要与估算结果里的数值逐一相等（对调两列必须被发现）
  const cellNumber = (sheetXml, ref) => Number(sheetXml.match(new RegExp(`<c r="${ref}" s="\\d+"><v>([\\d.]+)</v>`))?.[1]);
  const assessed = readJson(assessOut).options;
  const [v01, v02] = assessed;
  const v05 = assessed[4];
  assert.equal(cellNumber(sheet, "J5"), v01.p, "录取概率 column");
  assert.equal(cellNumber(sheet, "K5"), v01.pFinal, "表内概率 column");
  assert.notEqual(v01.p, v01.pFinal);
  assert.ok(v01.p < 0.45 && v02.p >= 0.45 && v02.p < 0.85 && v05.p >= 0.85, "the three rows must sit in the three colour bands");
  // 概率的字体颜色按区间分：冲用橙色，稳用深色，保录用绿色
  assert.equal(cellColor(parts, sheet, "J5"), "B45309");
  assert.equal(cellColor(parts, sheet, "J6"), "334155");
  assert.equal(cellColor(parts, sheet, "J8"), "1F7A5C");
  assert.match(sheet, /<c r="F5" s="\d+"><v>9424<\/v>/, "a historical rank is stored as a number");
  assert.match(parts["xl/worksheets/sheet3.xml"], /<c r="A4" s="\d+"><v>2025<\/v>/);
  assert.match(parts["xl/worksheets/sheet3.xml"], /特殊类型招生控制线 520 分/);
  assert.doesNotMatch(parts["xl/worksheets/sheet3.xml"], /前 0\.0%/, "a truncated score table has no percentile to report");
  assert.match(parts["xl/worksheets/sheet3.xml"], /等效分取同位次在往年所对应的最低分，偏保守/);
  assert.match(parts["xl/worksheets/sheet4.xml"], /省考试院《2025 年录取统计》/);
  assert.match(parts["xl/worksheets/sheet5.xml"], /分数优先、遵循志愿、一轮投档/);
  assert.match(checkWithPython(xlsx), /openpyxl \['志愿表', '风险核对', '定位换算', '数据来源', '口径说明'\]|xml ok/);
  assert.match(result.out, /已生成：/);
  const majorMode = write("chain/major.json", { candidate: { year: 2026, rank: 10100 }, options: [programme("A", "甲大学", { history: flat(10612) })] });
  const majorAssess = join(TMP, "chain", "major.assess.json");
  assert.equal(run("assess.mjs", [majorMode, "-o", majorAssess]).status, 0);
  const majorDir = join(TMP, "chain", "major");
  mkdirSync(majorDir, { recursive: true });
  assert.equal(run("build-plan.mjs", [majorAssess], { cwd: majorDir }).status, 0);
  const majorParts = Object.fromEntries(unzip(readFileSync(join(majorDir, "gaokao-plan-10100.xlsx"))).map((part) => [part.name, part.data.toString("utf8")]));
  assert.doesNotMatch(majorParts["xl/workbook.xml"], /定位换算/);
  assert.match(majorParts["xl/worksheets/sheet1.xml"], /<t xml:space="preserve">专业<\/t>/);
});

// ---------- 示例与汇报 PPT：整条链跑一遍 ----------
const EXAMPLES = join(SKILL, "examples");
const runChain = (name) => {
  const dir = join(TMP, name);
  mkdirSync(dir, { recursive: true });
  cpSync(EXAMPLES, dir, { recursive: true });
  const step = (script, args) => run(script, args, { cwd: dir });
  for (const [script, args] of [["rank-convert.mjs", ["locate-input.json"]], ["assess.mjs", ["options-input.json"]], ["decide.mjs", ["decide-input.json"]]]) {
    const result = step(script, args);
    assert.equal(result.status, 0, `${script}: ${result.err}`);
  }
  return { dir, step };
};

test("the shipped example runs as documented: every default output lands beside its input", () => {
  const { dir } = runChain("example");
  const locate = readJson(join(dir, "locate-input.locate.json"));
  assert.equal(locate.summary.equivalents["2025"], 600);
  assert.equal(locate.summary.equivalents["2024"], 605);
  assert.equal(locate.years.find((row) => row.year === 2025).lineEquivalentScore, 606);
  const assessed = readJson(join(dir, "options-input.assess.json"));
  assert.equal(assessed.summary.count, 30);
  assert.equal(assessed.summary.evaluated, 28);
  assert.deepEqual(assessed.summary.byTier, { 冲: 8, 稳: 11, 保: 4, 垫: 5 });
  assert.ok(assessed.summary.slide.correlated < 0.001);
  const codes = assessed.checks.map((check) => check.code);
  assert.ok(codes.includes("wasted_slot"), "V07 is deliberately misplaced and must be caught");
  assert.ok(codes.includes("ineligible") && codes.includes("no_data") && codes.includes("under_slots") === false);
  const compared = readJson(join(dir, "decide-input.decide.json"));
  assert.equal(compared.flip.verdict, "基本成立");
  assert.equal(compared.flip.minScoreGain, 0.5);
  assert.equal(compared.alternatives.find((item) => item.id === "C").rank, null);
});

test("build-deck turns the example into a clean presentation", (t) => {
  const { dir, step } = runChain("deck");
  const result = step("build-deck.mjs", ["deck.json", "-o", "deck.pptx"]);
  if (/找不到 pptxgenjs/.test(result.err)) {
    t.skip("pptxgenjs is not installed on this machine");
    return;
  }
  assert.equal(result.status, 0, result.err);
  const pages = Number(result.out.match(/（(\d+) 页）/)?.[1]);
  assert.equal(pages, 16);
  assert.ok(!/提示：/.test(result.out), `layout warnings were printed:\n${result.out}`);
  const parts = unzip(readFileSync(join(dir, "deck.pptx")));
  const names = parts.map((part) => part.name);
  const slides = parts.filter((part) => /^ppt\/slides\/slide\d+\.xml$/.test(part.name));
  assert.equal(slides.length, pages);
  assert.ok(names.includes("ppt/presentation.xml") && names.includes("[Content_Types].xml"));
  for (const part of parts.filter((item) => /\.(xml|rels)$/.test(item.name))) wellFormed(part.data.toString("utf8"), part.name);
  assert.ok(slides.every((part) => /<a:ea typeface="微软雅黑"/.test(part.data.toString("utf8"))), "every slide carries the East Asian font");
  const all = slides.map((part) => part.data.toString("utf8")).join("\n");
  assert.deepEqual([...new Set([...all.matchAll(/<a:t>\d{2}　([^<]+)<\/a:t>/g)].map((match) => match[1]))], ["核心结论", "定位", "志愿表", "梯队结构", "录取分布", "风险清单", "方案比选", "关键取舍", "下一步", "数据来源与局限", "附录"]);
  for (const expected of ["核心结论", "定位", "志愿表", "梯队结构", "录取分布", "风险清单", "方案比选", "关键取舍", "下一步", "数据来源与局限", "组内专业志愿明细", "锦江大学", "不可选", "低于 0.1%"]) {
    assert.ok(all.includes(expected), `deck should contain ${expected}`);
  }
  assert.equal(parts.find((part) => part.name === "docProps/core.xml").data.toString("utf8").includes("虚构示例"), true);
  // 录取分布页的下图按表内概率定标，最高的一根柱子固定 1.3 英寸高；定标用错了数，柱高就不对。
  // 一根柱子由「录到所报专业、被调剂、退档」几段叠成，所以要按同一个横坐标把各段高度加起来
  const distribution = slides.map((part) => part.data.toString("utf8")).find((xml) => xml.includes("录取分布"));
  const bars = new Map();
  for (const match of distribution.matchAll(/<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)) {
    if (Number(match[2]) < 4.5 * 914400) continue;
    const key = `${match[1]}|${match[3]}`;
    bars.set(key, (bars.get(key) || 0) + Number(match[4]) / 914400);
  }
  const tallest = Math.max(...bars.values());
  assert.ok(bars.size >= 20 && Math.abs(tallest - 1.3) < 0.005, `the tallest bottom bar should be 1.3 in tall; tallest ${tallest.toFixed(3)} in over ${bars.size} bars`);
  // 上图一根柱子对应一个可估算且有资格填报的志愿：示例里是 28 个（另有一个缺数据、一个不可填报）
  const topBars = new Set([...distribution.matchAll(/<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)].filter((match) => Number(match[2]) > 2.0 * 914400 && Number(match[2]) + Number(match[4]) <= 4.06 * 914400 && Number(match[3]) < 0.5 * 914400).map((match) => match[1]));
  assert.equal(topBars.size, 28, "one bar per eligible volunteer with data");
  assert.ok(all.includes("不含 2 个不可填报或缺数据的志愿"), "the chart states how many volunteers it leaves out");
});

test("build-deck works without the optional parts and refuses an incomplete deck", (t) => {
  const dir = join(TMP, "deck-min");
  mkdirSync(dir, { recursive: true });
  cpSync(EXAMPLES, dir, { recursive: true });
  assert.equal(run("assess.mjs", ["options-input.json", "--rank", "50000"], { cwd: dir }).status, 0);
  const minimal = write("deck-min/deck.json", {
    meta: { asOf: "2026-06-26" },
    assess: "options-input.assess.json",
    summary: { items: ["只有一句话的结论。", { lead: "带导语", text: "带一句说明。" }, "第三条结论。"] },
    sources: { notCovered: "没有做位次换算。" },
  });
  const result = run("build-deck.mjs", [minimal, "-o", join(dir, "min.pptx")], { cwd: dir });
  if (/找不到 pptxgenjs/.test(result.err)) {
    t.skip("pptxgenjs is not installed on this machine");
    return;
  }
  assert.equal(result.status, 0, result.err);
  const pages = Number(result.out.match(/（(\d+) 页）/)?.[1]);
  assert.ok(pages >= 7, `at least cover, summary, one table page, structure, distribution, one risk page and sources (got ${pages})`);
  assert.ok(!/提示：/.test(result.out), `layout warnings were printed:\n${result.out}`);
  const all = unzip(readFileSync(join(dir, "min.pptx")))
    .filter((part) => /^ppt\/slides\/slide\d+\.xml$/.test(part.name))
    .map((part) => part.data.toString("utf8"))
    .join("\n");
  assert.deepEqual([...new Set([...all.matchAll(/<a:t>\d{2}　([^<]+)<\/a:t>/g)].map((match) => match[1]))], ["核心结论", "志愿表", "梯队结构", "录取分布", "风险清单", "数据来源与局限", "附录"], "slides that need locate, decide or narrative sections are left out when they are missing");
  assert.equal(run("build-deck.mjs", [minimal], { cwd: dir }).status, 1, "an output path is required");
  const broken = write("deck-min/broken.json", { meta: { asOf: "2026-06-26" }, assess: "options-input.assess.json", sources: { notCovered: "x" } });
  const failed = run("build-deck.mjs", [broken, "-o", join(dir, "broken.pptx")], { cwd: dir });
  assert.equal(failed.status, 1);
  assert.match(failed.err, /summary\.items/);
  const missing = write("deck-min/missing.json", { meta: { asOf: "2026-06-26" }, assess: "no-such-file.json", summary: { items: ["a", "b", "c"] }, sources: { notCovered: "x" } });
  assert.equal(run("build-deck.mjs", [missing, "-o", join(dir, "missing.pptx")], { cwd: dir }).status, 1);
});

// ---------- 源码卫生 ----------
function listFiles(dir, found = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const file = join(dir, name);
    if (statSync(file).isDirectory()) listFiles(file, found);
    else found.push(file);
  }
  return found;
}

test("sources are clean: syntax, no stray notes, every documented file exists, every usage line works", () => {
  const files = listFiles(ROOT);
  for (const file of files.filter((name) => name.endsWith(".mjs"))) {
    const check = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(check.status, 0, `${file}: ${check.stderr}`);
  }
  const markers = [/```js\b/, /\bHmm\b/, /\bWait,/, /\bLet me\b/, /\bI need to\b/, new RegExp("\\bTO" + "DO\\b"), new RegExp("\\bFIX" + "ME\\b")];
  for (const file of files.filter((name) => /\.(mjs|json|md)$/.test(name) && !name.includes(`${sep}test${sep}`))) {
    const source = readFileSync(file, "utf8");
    for (const marker of markers) assert.ok(!marker.test(source), `${marker} found in ${file}`);
    assert.ok(!/[\u200B-\u200F\u2060\u00AD\uFEFF]/.test(source), `invisible character in ${file}`);
    if (file.endsWith(".mjs")) assert.ok(!/[\u201C\u201D]/.test(source), `curly quotes in ${file}`);
  }
  const manifest = JSON.parse(readFileSync(join(ROOT, ".zcode-plugin", "plugin.json"), "utf8"));
  assert.equal(manifest.name, "gaokao-volunteer-advisor");
  assert.equal(manifest.version, JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(existsSync(join(ROOT, manifest.skills)));
  assert.equal(manifest.description, manifest.description_i18n["zh-CN"]);
  for (const doc of files.filter((name) => name.endsWith(".md") && name.startsWith(SKILL))) {
    const source = readFileSync(doc, "utf8");
    for (const match of source.matchAll(/(?:references|scripts|examples)\/[A-Za-z0-9_./-]+\.(?:md|json|mjs)/g)) {
      assert.ok(existsSync(join(SKILL, match[0])), `${doc} mentions ${match[0]} but it does not exist`);
    }
  }
  for (const script of readdirSync(SCRIPTS).filter((name) => name.endsWith(".mjs"))) {
    const source = readFileSync(join(SCRIPTS, script), "utf8");
    const usage = source.match(/用法：(node [^\n]+)/);
    assert.ok(usage, `${script} has no usage line`);
    assert.ok(usage[1].startsWith(`node ${script} `), `${script}: usage line names another script`);
    const help = run(script, ["--help"]);
    assert.equal(help.status, 1, `${script} --help should stop without input`);
    assert.match(help.err, /用法：/);
  }
});
