// 自测：把五个脚本各跑一遍，检查产物和关键数值。不联网，不装任何依赖。
// 运行：node test/smoke.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = resolve(fileURLToPath(import.meta.url), "..");
const skill = join(here, "..", "skills", "embodied-ai-expert");
const scripts = join(skill, "scripts");
const data = join(skill, "data");
const work = mkdtempSync(join(tmpdir(), "embodied-ai-expert-smoke-"));
const root = join(work, "root"); // 测试用的工作区，所有产物都落在这里
// 宿主的真实工作区：测试前后比对，确认没有产物写进去
const realDir = process.env.CLAUDE_PROJECT_DIR ? join(process.env.CLAUDE_PROJECT_DIR, "embodied-ai") : "";
const realExisted = realDir ? existsSync(realDir) : true;
const importLib = (name) => import(pathToFileURL(join(scripts, "lib", name)).href);
const verifyCore = await importLib("verify-core.mjs");
const stats = await importLib("stats.mjs");

/** 最基础的 XML 闭合检查：标签必须正确嵌套闭合。声明、注释、自闭合的标签不算。返回空串表示没问题。 */
function wellFormed(xml) {
  const stack = [];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/([^\s>]+)|<([^\s/>]+)([^>]*)>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[1] !== undefined) {
      const top = stack.pop();
      if (top !== m[1]) return `</${m[1]}> 对不上还没闭合的 <${top ?? "（没有开标签）"}>`;
    } else if (m[2] !== undefined && !/\/\s*$/.test(m[3])) stack.push(m[2]);
  }
  return stack.length ? `<${stack[stack.length - 1]}> 没有闭合` : "";
}

/** 读出 zip 里的每个条目（Word 文件就是个 zip） */
function readZipEntries(buffer) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("不是 zip：找不到中央目录结束记录");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("中央目录条目签名不对");
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + compressed);
    entries.set(name, method === 0 ? raw : inflateRawSync(raw));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

let passed = 0;
const failures = [];
const check = (label, ok, detail = "") => {
  if (ok) passed += 1;
  else failures.push(`${label}${detail ? `：${detail}` : ""}`);
};
const near = (actual, expected, tolerance, label) => check(label, typeof actual === "number" && Math.abs(actual - expected) <= tolerance, `实际 ${actual}，期望 ${expected} ±${tolerance}`);

const run = (script, args, options = {}) => {
  const result = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8", cwd: work, env: { ...process.env, CLAUDE_PROJECT_DIR: root }, ...options });
  return { code: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
};
const jsonOf = (out) => {
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
};
const calcJson = (command, args) => jsonOf(run("calc.mjs", [command, "--json", ...args]).out);
const tempInput = (name, object) => {
  const path = join(work, name);
  writeFileSync(path, JSON.stringify(object));
  return path;
};
const ROOT = ["--root", root];

// ---------- calc：本体 ----------
{
  const r = calcJson("joint", ["--mass", "3", "--com", "0.3", "--maxSpeed", "3", "--accel", "15", "--ratio", "100"]);
  check("joint：输出可解析的 JSON", !!r);
  near(r?.gravityTorque, 8.825985, 1e-4, "joint：重力力矩 3×9.80665×0.3");
  near(r?.inertiaTorque, 4.05, 1e-6, "joint：惯性力矩 0.27×15");
  near(r?.peakTorque, 12.875985, 1e-4, "joint：峰值力矩 = 重力 + 惯性");
  near(r?.rmsTorque, 9.00993, 1e-3, "joint：按循环加权的均方根力矩");
  near(r?.motorPeak, 0.151482, 1e-5, "joint：电机侧峰值 = 12.876 ÷ 85");
  near(r?.motorRms, 0.105999, 1e-5, "joint：电机侧均方根");
  near(r?.motorRpm, 2864.79, 0.05, "joint：电机转速 3×100×60÷2π");
  near(r?.requiredPeak, 0.227223, 1e-5, "joint：选型峰值乘安全系数 1.5");
  const text = run("calc.mjs", ["joint", "--mass", "3", "--com", "0.3", "--maxSpeed", "3", "--accel", "15", "--ratio", "100"]).out;
  check("joint：Markdown 里标出用了默认值的输入", text.includes("| 默认值 |") && text.includes("按 85.0% 计算"));
  const tri = run("calc.mjs", ["joint", "--mass", "3", "--com", "0.3", "--maxSpeed", "3", "--accel", "15", "--ratio", "100", "--strokeDeg", "20"]).out;
  check("joint：行程太短时速度曲线是三角形", tri.includes("三角形") && tri.includes("2.288"), tri.split("\n").filter((line) => line.includes("速度曲线")).join(" / "));
  const vertical = run("calc.mjs", ["joint", "--mass", "3", "--com", "0.3", "--maxSpeed", "3", "--accel", "15", "--ratio", "100", "--angleDeg", "90", "--json"]);
  near(jsonOf(vertical.out)?.gravityTorque, 0, 1e-9, "joint：竖直姿态重力力矩为 0");
}
{
  const input = tempInput("battery.json", { batteryWh: 900, dod: "80%", efficiency: "90%", loads: [
    { name: "计算", power: 60, duty: 100 }, { name: "传感", power: 25, duty: 100 }, { name: "关节", power: 180, duty: 60 }, { name: "通信", power: 10, duty: 100 },
  ] });
  const r = calcJson("battery", ["--in", input]);
  near(r?.avgPower, 203, 1e-6, "battery：平均功率 60+25+108+10");
  near(r?.peakPower, 275, 1e-6, "battery：峰值功率");
  near(r?.usableWh, 648, 1e-6, "battery：可用电量 900×80%×90%");
  near(r?.runtimeH, 3.192118, 1e-5, "battery：续航 648÷203");
  near(r?.peakCrate, 0.30556, 1e-4, "battery：放电倍率 275÷900");
  check("battery：8 小时班次要 3 组电池", r?.batterySets === 3, `实际 ${r?.batterySets}`);
  const text = run("calc.mjs", ["battery", "--in", input]).out;
  check("battery：有负载明细表和口径说明", text.includes("| 负载 | 功率 | 占空比 | 平均功率 |") && text.includes("低温下电池可用容量下降"));
  check("battery：放电倍率超阈值时给出提醒", run("calc.mjs", ["battery", "--batteryWh", "300", "--avgPower", "900"]).out.includes("超过提醒阈值 2.0 C"));
}
{
  const r = calcJson("thermal", ["--surfaceM2", "0.15", "--heatW", "100"]);
  near(r?.passiveW, 27, 1e-6, "thermal：自然散热 6×0.15×30");
  near(r?.hNeeded, 22.222, 1e-3, "thermal：需要的换热系数 100÷4.5");
  check("thermal：结论是加热管加强制风冷", r?.verdict.includes("热管"), r?.verdict);
  const cool = calcJson("thermal", ["--surfaceM2", "0.5", "--heatW", "20"]);
  check("thermal：余量够时结论是自然散热", cool?.verdict.includes("自然散热够用"), cool?.verdict);
  const text = run("calc.mjs", ["thermal", "--surfaceM2", "0.15", "--heatW", "100"]).out;
  check("thermal：默认换热系数标成默认值", text.includes("默认值"));
  const sources = tempInput("heat.json", { surfaceM2: 0.3, heatSources: [{ name: "计算模组", power: 80 }, { name: "驱动器", power: 30, toHeat: "100%" }] });
  const listed = calcJson("thermal", ["--in", sources]);
  near(listed?.heatW, 110, 1e-6, "thermal：热源清单合计");
  check("thermal：热源清单进了输出", run("calc.mjs", ["thermal", "--in", sources]).out.includes("| 热源 | 功率 | 转化为热的比例 | 发热 |"));
}
{
  const r = calcJson("stability", ["--robotMass", "55", "--footLength", "0.25", "--payloadMass", "5", "--reach", "0.5"]);
  near(r?.leverM, 0.125, 1e-9, "stability：力臂是脚长的一半");
  near(r?.ratio, 2.75, 1e-9, "stability：稳定裕度比 67.42÷24.52");
  near(r?.maxPayloadKg, 13.75, 1e-9, "stability：刚好翻倒时的负载");
  near(r?.safePayloadKg, 9.1667, 1e-3, "stability：按安全系数折算的负载上限");
  check("stability：5 kg 前伸 0.5 m 时静态不倾覆", r?.stable === true);
  const bad = calcJson("stability", ["--robotMass", "55", "--footLength", "0.25", "--payloadMass", "12", "--reach", "0.5"]);
  check("stability：12 kg 时裕度不足", bad?.stable === false);
}

// ---------- calc：智能与数据 ----------
{
  const r = calcJson("latency", ["--prefillTokens", "480", "--prefillTps", "2400", "--actionTokens", "40", "--decodeTps", "40", "--actionsPerChunk", "8", "--actionHz", "20", "--targetSpeed", "0.2"]);
  near(r?.prefillMs, 200, 1e-6, "latency：预填充 480÷2400");
  near(r?.decodeMs, 1000, 1e-6, "latency：解码 40÷40");
  near(r?.inferenceMs, 1205, 1e-6, "latency：一次推理 200+1000+5");
  near(r?.latencyMs, 1248, 1e-6, "latency：端到端 33+10+1205");
  near(r?.horizonMs, 400, 1e-6, "latency：动作分块 8÷20");
  near(r?.stallMs, 805, 1e-6, "latency：断流 1205−400");
  near(r?.maxAgeMs, 1598, 1e-6, "latency：最大指令年龄 1248+400−50");
  near(r?.maxErrorM, 0.3196, 1e-4, "latency：0.2 m/s 下的位置滞后");
  const ok = calcJson("latency", ["--prefillMs", "50", "--actionTokens", "8", "--decodeTps", "40", "--actionsPerChunk", "20", "--actionHz", "50"]);
  check("latency：动作块够长时没有断流", ok?.stallMs === 0, `实际 ${ok?.stallMs}`);
}
{
  const r = calcJson("train", ["--paramsB", "3", "--hours", "10000", "--fps", "10", "--tokensPerFrame", "300", "--gpus", "64", "--achievedTflops", "346"]);
  near(r?.tokens, 1.08e11, 1e4, "train：总 token 数");
  near(r?.totalFlops, 1.944e21, 1e17, "train：总浮点运算量 6×3e9×token");
  near(r?.gpuHours, 2229.58, 0.05, "train：GPU 时");
  near(r?.wallHours, 34.84, 0.02, "train：64 卡墙钟小时");
}
{
  const input = tempInput("data.json", { cameras: [
    { name: "头部", width: 1920, height: 1080, fps: 30 }, { name: "腕部L", width: 1280, height: 720, fps: 30 }, { name: "腕部R", width: 1280, height: 720, fps: 30 },
  ], stateHz: 30, stateDims: 40, stateBytes: 4, hoursTarget: 10000, hoursPerDay: 4, yield: 70, daysPerWeek: 6, weeks: 12 });
  const r = calcJson("data", ["--in", input]);
  near(r?.totalMbps, 11.7888, 1e-6, "data：总码率 6.2208+2.7648×2+0.0384");
  near(r?.gbPerHour, 5.30496, 1e-5, "data：每小时 GB");
  near(r?.totalTb, 53.05, 0.01, "data：一万小时对应的 TB");
  check("data：12 周拿到一万小时要 50 个工位", r?.stations === 50, `实际 ${r?.stations}`);
  check("data：50 个操作员", r?.people === 50);
  check("data：工位数向上取整（48.11 取 49）", calcJson("data", ["--in", input, "--hoursTarget", "9700"])?.stations === 49);
  near(r?.weeks, 12, 1e-9, "data：周期取输入的周数");
  const given = calcJson("data", ["--in", input, "--weeks", "", "--stations", "10"]);
  near(given?.weeks, 59.524, 0.01, "data：给定 10 个工位时需要约 59.5 周");
  const text = run("calc.mjs", ["data", "--in", input]).out;
  check("data：输出里有数据流明细表", text.includes("| 数据流 | 规格 | 每像素比特 | 码率 Mbps |") && text.includes("腕部L"));
  const withStream = tempInput("streams.json", { streams: [{ name: "激光雷达", mbps: 10 }], hoursTarget: 100, stations: 2 });
  near(calcJson("data", ["--in", withStream])?.totalMbps, 10, 1e-9, "data：只给其他数据流时按码率计");
}
{
  const r = calcJson("sim", ["--gpus", "8", "--envsPerGpu", "1024", "--stepsPerSec", "60", "--controlHz", "30", "--episodeSec", "10", "--episodesTarget", "1000000"]);
  near(r?.stepsPerSec, 245760, 1e-6, "sim：总步频 8×1024×60×50%");
  near(r?.speedup, 8192, 1e-6, "sim：加速比");
  near(r?.simHoursPerDay, 196608, 1e-3, "sim：每天仿真时长");
  near(r?.episodesPerDay, 70778880, 1, "sim：每天回合数");
  near(r?.days, 0.014125, 1e-5, "sim：一百万回合要多少天");
}

// ---------- calc：评测与可靠性 ----------
{
  const r = calcJson("ci", ["--n", "100", "--k", "87"]);
  near(r?.p, 0.87, 1e-9, "ci：观测成功率");
  near(r?.low, 0.7902, 2e-4, "ci：Wilson 区间下限");
  near(r?.high, 0.9224, 2e-4, "ci：Wilson 区间上限");
  const bad = run("calc.mjs", ["ci", "--n", "10", "--k", "11"]);
  check("ci：成功次数多于试验次数时报错", bad.code === 1 && bad.out.includes("不能多于试验次数"), bad.out.slice(0, 200));
  const edge = calcJson("ci", ["--n", "20", "--k", "0"]);
  check("ci：20 次全失败时区间下限为 0、上限大于 0", edge?.low === 0 && edge?.high > 0.1);
}
{
  // 独立算一遍 Wilson 半宽，找最小的 n
  const z = 1.959963985;
  const half = (n, p) => (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  const minimal = (p, target) => {
    let n = 2;
    while (half(n, p) > target) n += 1;
    return n;
  };
  const r = calcJson("sample", ["--halfWidth", "5%"]);
  check("sample：半宽 5%、成功率按 50% 估时的试验次数与独立计算一致", r?.nPerTask === minimal(0.5, 0.05), `实际 ${r?.nPerTask}，独立计算 ${minimal(0.5, 0.05)}`);
  check("sample：结果落在常见的 384 到 400 之间", r?.nPerTask >= 375 && r?.nPerTask <= 400, `实际 ${r?.nPerTask}`);
  const p80 = calcJson("sample", ["--halfWidth", "3%", "--planP", "80", "--tasks", "4"]);
  check("sample：预估成功率 80%、半宽 3% 时与独立计算一致", p80?.nPerTask === minimal(0.8, 0.03) && p80?.total === 4 * p80.nPerTask, `实际 ${p80?.nPerTask}，独立计算 ${minimal(0.8, 0.03)}`);
  const p80same = calcJson("sample", ["--halfWidth", "5%", "--planP", "80%"]);
  check("sample：半宽相同时预估成功率 80% 需要的次数比 50% 少", p80same?.nPerTask < r?.nPerTask && p80same?.nPerTask === minimal(0.8, 0.05), `实际 ${p80same?.nPerTask}，独立计算 ${minimal(0.8, 0.05)}`);
}
{
  check("zero-failure：证明 99% 要 299 次无失败", calcJson("zero-failure", ["--reliability", "99%"])?.n === 299);
  check("zero-failure：证明 99.9% 要 2995 次无失败", calcJson("zero-failure", ["--reliability", "99.9%"])?.n === 2995);
  check("zero-failure：证明 95% 要 59 次无失败", calcJson("zero-failure", ["--reliability", "95%"])?.n === 59);
}
{
  const r = calcJson("detect", ["--p1", "80%", "--p2", "90%"]);
  check("detect：检出 80% 与 90% 的差异每组要 199 次", r?.nPerArm === 199 && r?.total === 398, `实际 ${r?.nPerArm}`);
  const small = calcJson("detect", ["--p1", "80%", "--p2", "85%"]);
  check("detect：差异减半时次数约四倍", small?.nPerArm > r?.nPerArm * 3, `实际 ${small?.nPerArm}`);
  const same = run("calc.mjs", ["detect", "--p1", "80%", "--p2", "80%"]);
  check("detect：两个成功率相同时算不了", same.code === 1 && same.out.includes("没有差异可检出"), same.out.slice(0, 160));
}
{
  const r = calcJson("compare", ["--n1", "100", "--k1", "80", "--n2", "100", "--k2", "90"]);
  near(r?.diff, -0.1, 1e-9, "compare：差值");
  near(r?.low, -0.197998, 1e-5, "compare：差值置信区间下限");
  near(r?.high, -0.0020018, 1e-6, "compare：差值置信区间上限");
  near(r?.pValue, 0.04766, 1e-4, "compare：双侧 p 值");
  check("compare：区间不含 0，差异统计显著", r?.significant === true);
  const weak = calcJson("compare", ["--n1", "30", "--k1", "24", "--n2", "30", "--k2", "27"]);
  check("compare：每组 30 次时同样的差距不显著", weak?.significant === false && weak?.low < 0 && weak?.high > 0, `区间 ${weak?.low} 到 ${weak?.high}`);
  const text = run("calc.mjs", ["compare", "--n1", "30", "--k1", "24", "--n2", "30", "--k2", "27"]).out;
  check("compare：不显著时提示不能据此选型", text.includes("差异不显著") && text.includes("分辨不出"), text.split("\n").filter((line) => line.includes("显著")).join(" / "));
}
{
  const r = calcJson("reliability", ["--hours", "1000", "--failures", "4", "--interventions", "50"]);
  near(r?.mtbfH, 250, 1e-9, "reliability：平均无故障时间 1000÷4");
  near(r?.mtbfLowerH, 114.12, 0.15, "reliability：95% 置信下限 2000÷χ²(0.975, 8)");
  near(r?.reliability, 0.984127, 1e-5, "reliability：连续 4 小时不出故障的概率");
  near(r?.interventionPerHour, 0.05, 1e-9, "reliability：干预频率 50÷1000");
  const none = calcJson("reliability", ["--hours", "300"]);
  check("reliability：没有故障时只给下限", none?.mtbfH === null && none?.zeroFailure === true);
  near(none?.mtbfLowerH, 100.142, 0.01, "reliability：无故障时平均无故障时间下限 300÷(−ln 0.05)");
  const given = calcJson("reliability", ["--mtbfH", "500", "--runHours", "8"]);
  near(given?.reliability, 0.984127, 1e-5, "reliability：直接给平均无故障时间 500 h 时连续 8 小时的概率");
  const missing = run("calc.mjs", ["reliability", "--runHours", "4"]);
  check("reliability：缺运行时长时报错", missing.code === 1 && missing.out.includes("算不了"), missing.out.slice(0, 160));
}
{
  const r = calcJson("fleet", ["--robots", "100", "--interventionsPerHour", "0.5", "--minutesPerIntervention", "6"]);
  near(r?.interventionsPerHour, 50, 1e-9, "fleet：全队每小时干预 100×0.5");
  near(r?.load, 5, 1e-9, "fleet：每小时 5 人·h");
  check("fleet：繁忙度 60% 时要 9 名操作员", r?.operators === 9, `实际 ${r?.operators}`);
  near(r?.robotsPerOperator, 11.111, 1e-3, "fleet：人均照看台数");
  check("fleet：8 小时班次 400 次干预、40 人·h", r?.interventionsPerShift === 400 && r?.operatorHoursPerShift === 40);
}

// ---------- calc：商业化 ----------
{
  const input = tempInput("bom.json", { yield: 95, items: [
    { name: "执行器", cost: 2000, qty: 20 }, { name: "灵巧手", cost: 8000, qty: 2 }, { name: "算力", cost: 15000, qty: 1 }, { name: "结构件", cost: 6000, qty: 1 },
  ] });
  const r = calcJson("bom", ["--in", input]);
  near(r?.unitBom, 77000, 1e-6, "bom：单台物料成本");
  near(r?.effectiveBom, 81052.63, 0.05, "bom：按良率 95% 折算");
  check("bom：成本最大的是执行器", r?.top?.[0]?.name === "执行器");
  near(r?.top?.[0]?.share, 0.51948, 1e-4, "bom：执行器占比");
  near(r?.priceRange?.[0], 162105.26, 0.1, "bom：售价参考下限");
  near(r?.priceRange?.[1], 324210.53, 0.1, "bom：售价参考上限");
  const text = run("calc.mjs", ["bom", "--in", input, "--targetPrice", "120000"]).out;
  check("bom：目标售价低于经验倍数时提醒", text.includes("大概率盖不住"), text.split("\n").filter((line) => line.includes("倍")).join(" / "));
}
{
  const r = calcJson("tco", ["--price", "300000", "--robotsPerOperator", "5", "--operatorSalaryPerMonth", "10000", "--margin", "30%"]);
  near(r?.annualCost, 148480, 1e-6, "tco：年度成本 100000+24000+480+24000");
  near(r?.totalCost, 745440, 1e-6, "tco：三年总拥有成本");
  near(r?.productiveHours, 5400, 1e-6, "tco：有效工作时长 8×250×90%×3");
  near(r?.costPerHour, 138.0444, 1e-3, "tco：每小时成本");
  near(r?.breakEvenHourlyPrice, 197.2063, 1e-3, "tco：毛利率 30% 的保本报价");
  const text = run("calc.mjs", ["tco", "--price", "300000"]).out;
  check("tco：没算看护人力时提醒", text.includes("没有计入看护人力"), text.split("\n").filter((line) => line.includes("看护")).join(" / "));
}
{
  const r = calcJson("roi", ["--capex", "300000", "--laborCostPerMonth", "10000", "--laborEquivalent", "1"]);
  near(r?.monthlySaving, 10000, 1e-9, "roi：每月省下的人力成本");
  near(r?.monthlyCost, 2049.92, 1e-6, "roi：每月运行成本 2000+49.92");
  near(r?.monthlyNet, 7950.08, 1e-6, "roi：每月净收益");
  near(r?.paybackMonths, 37.7354, 1e-3, "roi：回本周期");
  near(r?.roi, -0.04599, 1e-5, "roi：三年投资回报率");
  check("roi：三年净现值为负", r?.npv < 0, `实际 ${r?.npv}`);
  const text = run("calc.mjs", ["roi", "--capex", "300000", "--laborCostPerMonth", "10000", "--laborEquivalent", "1"]).out;
  check("roi：回本周期超过测算年限时提示", text.includes("超过 3.0 年的测算年限"), text.split("\n").filter((line) => line.includes("回本")).join(" / "));
  const half = calcJson("roi", ["--capex", "300000", "--laborCostPerMonth", "10000", "--laborEquivalent", "1", "--hoursPerDay", "4"]);
  near(half?.monthlySaving, 5000, 1e-9, "roi：每天只干 4 小时时人力节省折半");
  const loss = run("calc.mjs", ["roi", "--capex", "3000000", "--laborCostPerMonth", "1000", "--laborEquivalent", "1"]);
  check("roi：运行成本高于人力节省时提示赚不回", loss.out.includes("赚不回投入") && loss.out.includes("无法回本"), loss.out.split("\n").filter((line) => line.includes("回本")).join(" / "));
}

// ---------- calc：参数处理 ----------
{
  const missing = run("calc.mjs", ["joint"]);
  check("calc：缺必填参数时一次报全并退出 1", missing.code === 1 && ["总质量", "质心到关节轴的距离", "最大角速度", "角加速度", "减速比"].every((s) => missing.out.includes(s)), missing.out);
  const unknown = run("calc.mjs", ["joint", "--mass", "1", "--com", "0.1", "--maxSpeed", "1", "--accel", "1", "--ratio", "10", "--turbo", "1"]);
  check("calc：不认识的参数报错", unknown.code === 1 && unknown.out.includes("不认识的参数 --turbo"), unknown.out.slice(0, 200));
  const range = run("calc.mjs", ["joint", "--mass", "-3", "--com", "0.1", "--maxSpeed", "1", "--accel", "1", "--ratio", "10"]);
  check("calc：超出合理范围时报错", range.code === 1 && range.out.includes("超出合理范围"), range.out.slice(0, 200));
  const text = run("calc.mjs", ["joint", "--mass", "3", "--com", "0.3", "--maxSpeed", "3", "--accel", "15", "--ratio", "100", "--efficiency", "90"]).out;
  check("calc：比例写成 90 时按 90% 理解并写进假设", text.includes("按 90.0% 理解") && !text.includes("按 0.9 倍"), text.split("\n").filter((line) => line.includes("传动效率")).join(" / "));
  const out = join(work, "joint-estimate.md");
  const written = run("calc.mjs", ["joint", "--mass", "3", "--com", "0.3", "--maxSpeed", "3", "--accel", "15", "--ratio", "100", "--out", out]);
  check("calc：--out 写出 Markdown 文件", written.code === 0 && existsSync(out) && readFileSync(out, "utf8").includes("电机选型要求"), written.out);
  const again = run("calc.mjs", ["joint", "--mass", "3", "--com", "0.3", "--maxSpeed", "3", "--accel", "15", "--ratio", "100", "--out", out]);
  check("calc：输出文件已存在时拒绝覆盖", again.code === 1 && again.out.includes("输出文件已存在"), again.out.slice(0, 160));
  const list = run("calc.mjs", ["--list"]).out;
  const commands = ["joint", "battery", "thermal", "stability", "latency", "train", "data", "sim", "ci", "sample", "zero-failure", "detect", "compare", "reliability", "fleet", "bom", "tco", "roi"];
  check("calc：--list 列出全部 18 个子命令", commands.every((name) => list.includes(`\t${name}\t`)), list);
  const help = run("calc.mjs", ["zero-failure", "--help"]).out;
  check("calc：子命令 --help 列出参数", help.includes("--reliability") && help.includes("必填"));
  const nope = run("calc.mjs", ["warp"]);
  check("calc：不认识的子命令报错", nope.code === 1 && nope.out.includes("没有叫「warp」的子命令"));
  const array = run("calc.mjs", ["battery", "--loads", "x"]);
  check("calc：清单类参数不能用命令行传", array.code === 1 && array.out.includes("要写成数组"), array.out.slice(0, 200));
  const empty = tempInput("empty-bom.json", { items: [] });
  const emptyRun = run("calc.mjs", ["bom", "--in", empty]);
  check("calc：空清单报错", emptyRun.code === 1 && emptyRun.out.includes("是空数组"), emptyRun.out.slice(0, 200));
  const badRow = tempInput("bad-loads.json", { batteryWh: 100, loads: [{ name: "计算" }] });
  const badRun = run("calc.mjs", ["battery", "--in", badRow]);
  check("calc：清单行缺字段时指出是第几行", badRun.code === 1 && badRun.out.includes("第 1 行的 power"), badRun.out.slice(0, 200));
}

// ---------- chain ----------
{
  const chain = JSON.parse(readFileSync(join(data, "chain.json"), "utf8"));
  const nodes = chain.segments.flatMap((segment) => segment.nodes);
  const empty = run("chain.mjs", ["status", ...ROOT]);
  check("chain：没有项目时给出新建提示", empty.code === 0 && empty.out.includes("还没有项目"), empty.out);
  const project = join(root, "embodied-ai", "tote-picking");
  check("chain：数据文件是六段十八环、十一个阶段", chain.segments.length === 6 && nodes.length === 18 && chain.stages.length === 11);
  check("chain：init 需要名称", run("chain.mjs", ["init", project]).code === 1);
  check("chain：目录名不合规时报错", run("chain.mjs", ["init", join(root, "embodied-ai", "Bad Name"), "--name", "x"]).code === 1);
  check("chain：不认识的路线报错", run("chain.mjs", ["init", project, "--name", "抓取", "--mode", "warp"]).code === 1);
  const init = run("chain.mjs", ["init", project, "--name", "料箱拣选", "--mode", "buy-integrate"]);
  check("chain：init 建出十一个阶段目录", init.code === 0 && chain.stages.every((stage) => existsSync(join(project, stage.dir))), init.out);
  check("chain：重复 init 报错", run("chain.mjs", ["init", project, "--name", "x"]).code === 1);
  const status = run("chain.mjs", ["status", project]).out;
  check("chain：status 指出第一步和完成标准", status.includes("需求与场景定义（brief）") && status.includes("可以检验的句子"), status);
  check("chain：status 列出十一个阶段", (status.match(/\d\d-/g) ?? []).length >= 11);
  check("chain：产物没齐时拒绝标记完成", run("chain.mjs", ["done", project, "brief"]).code === 1);
  writeFileSync(join(project, "00-brief", "brief.md"), "   \n");
  check("chain：空文件不算产物", run("chain.mjs", ["done", project, "brief"]).code === 1);
  writeFileSync(join(project, "00-brief", "brief.md"), "# 需求\n");
  const done = run("chain.mjs", ["done", project, "brief"]);
  check("chain：产物齐了可以标记完成并指向下一步", done.code === 0 && done.out.includes("形态比选与选型（form）"), done.out);
  check("chain：不认识的阶段名报错", run("chain.mjs", ["done", project, "nope"]).code === 1);

  const card = join(project, "02-design", "chain.json");
  const templated = run("chain.mjs", ["template", project, "--form", "humanoid-wheeled"]);
  check("chain：template 生成覆盖卡骨架", templated.code === 0 && existsSync(card), templated.out);
  const skeleton = existsSync(card) ? JSON.parse(readFileSync(card, "utf8")) : { nodes: {} };
  check("chain：骨架里十八环都是待定", Object.keys(skeleton.nodes).length === 18 && Object.values(skeleton.nodes).every((node) => node.approach === "todo"));
  check("chain：骨架带上路线和形态，没定形态时写 undecided", skeleton.mode === "buy-integrate" && skeleton.form === "humanoid-wheeled");
  check("chain：template 不覆盖已有文件", run("chain.mjs", ["template", project]).code === 1);
  const raw = run("chain.mjs", ["cover", card]);
  check("chain：全是待定时 cover 不通过", raw.code === 1 && raw.out.includes("18 环") && raw.out.includes("待定"), raw.out.split("\n").filter((line) => line.includes("结论")).join(" / "));
  check("chain：cover 列出待定的环要回答的问题", raw.out.includes("**C3 具身大模型**（待定）") && raw.out.includes("用现成基座还是自己训练"));
  writeFileSync(join(project, "02-design", "chain.md"), "# 全链路设计\n");
  const blocked = run("chain.mjs", ["done", project, "design"]);
  check("chain：覆盖卡没过时拒绝标记设计完成", blocked.code === 1 && blocked.out.includes("覆盖卡还没过检查"), blocked.out.slice(0, 300));
  const forced = run("chain.mjs", ["done", project, "design", "--allow-missing", "--note", "先往下推"]);
  check("chain：--allow-missing 可以带原因通过", forced.code === 0);
  run("chain.mjs", ["reopen", project, "design"]);

  const full = { project: "tote-picking", mode: "buy-integrate", form: "humanoid-wheeled", route: "整机外购，自己做任务适配", nodes: {} };
  for (const node of nodes) full.nodes[node.id] = { approach: "buy", decision: `外购：${node.name}`, owner: "系统组" };
  full.nodes.train = { approach: "na", decision: "", open: "外购成熟能力，不涉及训练" };
  full.nodes.vla = { approach: "todo", decision: "", open: "" };
  writeFileSync(card, JSON.stringify(full));
  const one = run("chain.mjs", ["cover", card]);
  check("chain：只剩一环待定时指出是哪一环", one.code === 1 && one.out.includes("1 环") && one.out.includes("**C3 具身大模型**"), one.out.split("\n").filter((line) => line.includes("结论") || line.includes("C3")).join(" / "));
  check("chain：写了理由的不涉及不算未决", !one.out.includes("D3 训练与飞轮**"));
  full.nodes.vla = { approach: "reuse", decision: "用开源基座微调", owner: "算法组" };
  writeFileSync(card, JSON.stringify(full));
  const md = join(work, "coverage.md");
  const passedCover = run("chain.mjs", ["cover", card, "--md", md]);
  check("chain：十八环都有结论时 cover 通过", passedCover.code === 0 && passedCover.out.includes("十八环都有结论（已定 17 环、不涉及 1 环）"), passedCover.out.split("\n").filter((line) => line.includes("结论")).join(" / "));
  check("chain：cover --md 写出 Markdown 报告", existsSync(md) && readFileSync(md, "utf8").includes("| 段 | 环 | 做法 | 结论 | 未决 |"));
  const design = run("chain.mjs", ["done", project, "design"]);
  check("chain：覆盖卡通过后可以标记设计完成", design.code === 0, design.out);
  const badCard = JSON.parse(JSON.stringify(full));
  badCard.nodes.safety = { approach: "na", decision: "" };
  badCard.nodes.warp = { approach: "buy", decision: "x" };
  writeFileSync(join(work, "bad-card.json"), JSON.stringify(badCard));
  const bad = run("chain.mjs", ["cover", join(work, "bad-card.json")]);
  check("chain：不涉及没写理由、出现不认识的环都报出来", bad.code === 1 && bad.out.includes("必须写理由") && bad.out.includes("不是链路上的环"), bad.out.slice(0, 400));

  run("chain.mjs", ["done", project, "integration", "--allow-missing", "--note", "待补"]);
  const reopened = run("chain.mjs", ["reopen", project, "form"]);
  check("chain：reopen 把后面的已完成阶段标成需重做", reopened.out.includes("全链路设计、实机集成与调试 受影响"), reopened.out);
  check("chain：status 把受影响的阶段标成需重做", run("chain.mjs", ["status", project]).out.includes("! 02-design 全链路设计"), run("chain.mjs", ["status", project]).out);
  run("chain.mjs", ["done", project, "form", "--allow-missing", "--note", "先往下推"]);
  run("chain.mjs", ["done", project, "design"]);
  check("chain：skip 必须写原因", run("chain.mjs", ["skip", project, "data"]).code === 1);
  const skipped = run("chain.mjs", ["skip", project, "data", "--note", "外购成熟能力"]);
  check("chain：skip 之后指向下一个未跳过的阶段", skipped.code === 0 && skipped.out.includes("下一步：模型与训练（model）"), skipped.out);
  const after = run("chain.mjs", ["status", project]).out;
  check("chain：status 显示跳过原因", after.includes("已跳过：外购成熟能力"), after);
  check("chain：形态不认识时报错", run("chain.mjs", ["form", project, "flying-car"]).code === 1);
  check("chain：mode 记录路线", run("chain.mjs", ["mode", project, "hybrid"]).out.includes("混合：部分环节自研、部分外购"), run("chain.mjs", ["mode", project, "hybrid"]).out);
  const form = run("chain.mjs", ["form", project, "humanoid-wheeled"]);
  check("chain：form 记录产品形态", form.out.includes("轮式人形"), form.out);
  run("chain.mjs", ["decide", project, "--note", "整机外购"]);
  run("chain.mjs", ["assume", project, "--note", "单臂负载 3 kg 够用"]);
  const recorded = run("chain.mjs", ["status", project]).out;
  check("chain：status 列出决策和假设", recorded.includes("决策：整机外购") && recorded.includes("待确认假设：单臂负载 3 kg 够用"), recorded);
  const list = run("chain.mjs", ["status", ...ROOT]).out;
  check("chain：项目列表显示路线、形态、进度和跳过数", list.includes("料箱拣选") && list.includes("轮式人形") && list.includes("跳过 1"), list);
  check("chain：reopen 跳过的阶段会把它改回待办", run("chain.mjs", ["reopen", project, "data"]).out.includes("数据与仿真 已改回待办"));
  const asks = run("chain.mjs", ["asks", "control"]).out;
  check("chain：asks 只列指定的段", asks.includes("B2 运动控制") && !asks.includes("A1 执行与传动") && !asks.includes("C1 感知与空间智能"));
  check("chain：asks 列出全部六段", (run("chain.mjs", ["asks"]).out.match(/^## /gm) ?? []).length === 6);
  check("chain：asks 不认识的段名报错", run("chain.mjs", ["asks", "warp"]).code === 1);
}

// ---------- products ----------
{
  const forms = run("products.mjs", ["forms"]).out;
  check("products：forms 列出形态分类", forms.includes("humanoid-full") && forms.includes("mobile-manipulator") && forms.includes("humanoid-torso"));
  const humanoids = run("products.mjs", ["list", "--form", "humanoid-full", "--evidence", "verified"]).out;
  check("products：list 按形态和证据筛选", humanoids.includes("unitree-h1") && humanoids.includes("limx-oli") && !humanoids.includes("lead-tesla-optimus") && !humanoids.includes("unitree-g1"), humanoids.split("\n")[0]);
  const cheap = run("products.mjs", ["list", "--max-usd", "13500"]).out;
  check("products：list 按价格上限筛选（只有 G1 登记了美元价）", cheap.includes("unitree-g1") && !cheap.includes("unitree-h1-2"), cheap.split("\n")[0]);
  const models = run("products.mjs", ["list", "--kind", "model"]).out;
  check("products：list 按类别筛选", models.includes("groot-n17") && models.includes("helix") && !models.includes("bd-spot"), models.split("\n")[0]);
  const q = run("products.mjs", ["list", "--q", "Jetson"]).out;
  check("products：list 按关键词检索", q.includes("nvidia-jetson-thor") && q.includes("1x-neo"), q.split("\n")[0]);
  const byCountry = run("products.mjs", ["list", "--country", "US", "--json"]).out;
  check("products：list 按国家筛选并输出 JSON", Array.isArray(jsonOf(byCountry)) && jsonOf(byCountry).length > 5 && jsonOf(byCountry).every((product) => product.country === "US"), byCountry.slice(0, 120));
  const show = run("products.mjs", ["show", "unitree-g1"]).out;
  check("products：show 带出参数、来源和核对时读到的内容", show.includes("US$13.5K") && show.includes("https://www.unitree.com/g1") && show.includes("1320×450×200 mm") && show.includes("核验于 2026-12-13"), show.slice(0, 500));
  const lead = run("products.mjs", ["show", "lead-tesla-optimus"]).out;
  check("products：线索条目明说没核过", lead.includes("〔线〕") && lead.includes("不能直接写进选型结论") && lead.includes("https://www.tesla.com/Optimus"), lead.slice(0, 400));
  const both = run("products.mjs", ["compare", "unitree-g1", "limx-oli"]);
  check("products：两款都已核时对比通过", both.code === 0 && both.out.includes("〔核〕") && both.out.includes("可以进入打分与推荐") && !both.out.includes("待核候选"), both.out.split("\n").slice(-6).join(" / "));
  const mixed = run("products.mjs", ["compare", "unitree-g1", "limx-oli", "lead-tesla-optimus"]);
  check("products：混入线索条目时对比表标出待核候选", mixed.code === 0 && mixed.out.includes("待核候选") && mixed.out.includes("1 款"), mixed.out.split("\n").slice(-6).join(" / "));
  check("products：核对清单给出线索条目去哪核对", mixed.out.includes("先打开 https://www.tesla.com/Optimus"));
  const strict = run("products.mjs", ["compare", "unitree-g1", "lead-tesla-optimus", "--strict"]);
  check("products：--strict 下有未核条目就退出 1", strict.code === 1 && strict.out.includes("未通过核验"), strict.out.slice(0, 200));
  check("products：compare 缺 id 或少于两个报错", run("products.mjs", ["compare", "unitree-g1"]).code === 1 && run("products.mjs", ["compare", "unitree-g1", "nope"]).code === 1);
  const out = join(work, "compare.md");
  check("products：compare --out 写文件", run("products.mjs", ["compare", "unitree-g1", "limx-oli", "--out", out]).code === 0 && existsSync(out));

  const registry = join(root, "embodied-ai", "registry", "products.json");
  const good = tempInput("good.json", { products: [
    { id: "test-robot-x", name: "测试机器人 X", vendor: "测试厂", form: "quadruped", kind: "robot", summary: "测试用。", specs: { 负载: "10 kg" }, num: { payloadKg: 10 }, status: "on-sale", evidence: "verified", source: "https://example.com/robot-x", verified: "2026-12-01" },
    { id: "test-lead-y", name: "测试线索 Y", vendor: "测试厂", form: "arm", kind: "robot", summary: "测试线索。", evidence: "lead", status: "unknown" },
  ] });
  check("products：add 之前工作区没有登记表", !existsSync(registry));
  const added = run("products.mjs", ["add", good, ...ROOT]);
  check("products：add 把条目写进工作区登记表", added.code === 0 && existsSync(registry) && added.out.includes("test-robot-x（核）"), added.out);
  check("products：新登记的条目能查到", run("products.mjs", ["show", "test-robot-x", ...ROOT]).out.includes("example.com/robot-x"));
  const again = run("products.mjs", ["add", good, ...ROOT]);
  check("products：重复 add 报错", again.code === 1 && again.out.includes("已经在登记表里"), again.out.slice(0, 200));
  const replaced = run("products.mjs", ["add", good, "--replace", ...ROOT]);
  check("products：add --replace 覆盖同名条目", replaced.code === 0 && JSON.parse(readFileSync(registry, "utf8")).products.length === 2);
  const overrides = tempInput("override.json", { products: [
    { id: "unitree-g1", name: "宇树 G1（本地修订）", vendor: "宇树", form: "humanoid-small", kind: "robot", summary: "本地修订。", evidence: "lead" },
  ] });
  check("products：工作区条目盖住内置的同名条目", run("products.mjs", ["add", overrides, "--replace", ...ROOT]).code === 0 && run("products.mjs", ["show", "unitree-g1", ...ROOT]).out.includes("宇树 G1（本地修订）"), run("products.mjs", ["add", overrides, "--replace", ...ROOT]).out + run("products.mjs", ["show", "unitree-g1", ...ROOT]).out.slice(0, 200));
  const badRecords = [
    [{ id: "Bad_Id", name: "x", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "lead" }, "id 只能用小写字母"],
    [{ id: "no-source", name: "x", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "verified", verified: "2026-12-01" }, "标成已核必须给出来源网址"],
    [{ id: "no-date", name: "x", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "verified", source: "https://example.com/a" }, "必须写核验日期"],
    [{ id: "bad-date", name: "x", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "verified", source: "https://example.com/a", verified: "2026年12月1日" }, "必须写核验日期"],
    [{ id: "future", name: "x", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "verified", source: "https://example.com/a", verified: "2999-01-01" }, "晚于今天"],
    [{ id: "bad-form", name: "x", vendor: "y", form: "flying-car", kind: "robot", summary: "s", evidence: "lead" }, "形态「flying-car」不认识"],
    [{ id: "bad-num", name: "x", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "lead", num: { speed: 10 } }, "num 里的「speed」不认识"],
    [{ id: "lead-with-date", name: "x", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "lead", verified: "2026-12-01" }, "不该带核验日期"],
    [{ id: "no-name", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "lead" }, "缺少 name"],
  ];
  for (const [record, expected] of badRecords) {
    const file = tempInput(`bad-${record.id}.json`, { products: [record] });
    const result = run("products.mjs", ["add", file, ...ROOT]);
    check(`products：add 拒绝不合格条目（${record.id}）`, result.code === 1 && result.out.includes(expected), result.out.slice(0, 260));
  }
  const emptyFile = tempInput("empty.json", { products: [] });
  check("products：add 拒绝空数组", run("products.mjs", ["add", emptyFile, ...ROOT]).code === 1);
  const manual = tempInput("manual.json", { products: [
    { id: "from-manual", name: "x", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "verified", sourceId: "iso-10218-2025", verified: "2026-12-01" },
  ] });
  const manualResult = run("products.mjs", ["add", manual, ...ROOT]);
  check("products：人工核对项不能当已核来源", manualResult.code === 1 && manualResult.out.includes("人工核对项"), manualResult.out.slice(0, 260));
  const clean = run("products.mjs", ["check", ...ROOT]);
  check("products：check 对合格的登记表通过", clean.code === 0 && clean.out.includes("工作区登记 3 条"), clean.out);
  const old = tempInput("old.json", { products: [
    { id: "old-robot", name: "老条目", vendor: "y", form: "arm", kind: "robot", summary: "s", evidence: "verified", source: "https://example.com/old", verified: "2020-01-01" },
  ] });
  run("products.mjs", ["add", old, ...ROOT]);
  const checked = run("products.mjs", ["check", ...ROOT]);
  check("products：check 提示核验过期的条目", checked.code === 0 && checked.out.includes("核验已超过 90 天") && checked.out.includes("old-robot（2020-01-01）"), checked.out);
  const stale = run("products.mjs", ["compare", "unitree-g1", "old-robot", "--stale-days", "7", ...ROOT]).out;
  check("products：核验过期时对比表提示复核", stale.includes("建议复核") && stale.includes("待核候选"), stale.split("\n").filter((line) => line.includes("核验于")).join(" / "));
  check("products：不认识的命令报错", run("products.mjs", ["warp"]).code === 1);
}

// ---------- verify：离线部分 ----------
{
  const html = "<html><body><table><tr><td>1</td><td>GB 11291.2-2013</td><td>采</td><td>机器人与机器人装备 工业机器人的安全要求 第2部分：机器人系统与集成</td><td>强标</td><td>现行</td><td>2013-12-17</td><td>2014-11-01</td><td>查看详细</td></tr><tr><td>2</td><td>GB/Z 218.1-2026</td><td></td><td>人工智能 具身智能数据质量规范 第1部分：真实数据</td><td>指导</td><td>现行</td><td>2026-08-27</td><td></td><td>查看详细</td></tr><tr><td>3</td><td>GB/T 48317.1-2026</td><td></td><td>人形机器人技术要求 第1部分：总则</td><td>推标</td><td>即将实施</td><td>2026-09-28</td><td>2027-04-01</td><td>查看详细</td></tr></table></body></html>";
  const rows = verifyCore.parseStandardRows(verifyCore.htmlToText(html));
  check("verify：解析出三行国标", rows.length === 3, JSON.stringify(rows));
  check("verify：解析出标准号、名称、类别、状态和日期", rows[0]?.no === "GB 11291.2-2013" && rows[0]?.adopted === true && rows[0]?.kind === "强标" && rows[0]?.status === "现行" && rows[0]?.effective === "2014-11-01" && rows[0]?.name.includes("第2部分：机器人系统与集成"), JSON.stringify(rows[0]));
  check("verify：指导性技术文件没有实施日期", rows[1]?.no === "GB/Z 218.1-2026" && rows[1]?.kind === "指导" && rows[1]?.effective === "" && rows[1]?.adopted === false, JSON.stringify(rows[1]));
  const expect = [
    { no: "GB 11291.2-2013", name: "工业机器人 第2部分", status: "现行" },
    { no: "GB/Z 218.1-2026", name: "具身智能数据质量规范", status: "现行" },
    { no: "GB/T 48317.1-2026", name: "总则", status: "即将实施" },
  ];
  const same = verifyCore.checkOpenstd(html, expect);
  check("verify：编号和状态都没变时通过", same.state === "ok" && same.detail[0].includes("3 条标准"), JSON.stringify(same));
  const effective = verifyCore.checkOpenstd(html.replace("即将实施", "现行"), expect);
  check("verify：即将实施变成现行时报出来", effective.state === "changed" && effective.detail[0].includes("GB/T 48317.1-2026 的状态从「即将实施」变成「现行」"), JSON.stringify(effective));
  const gone = verifyCore.checkOpenstd(html.replace("GB 11291.2-2013", "GB 11291.2-2025"), expect);
  check("verify：旧标准被新版顶替时既报查不到也报新出现", gone.state === "changed" && gone.detail.some((text) => text.includes("没有查到 GB 11291.2-2013")) && gone.detail.some((text) => text.includes("新出现 GB 11291.2-2025")), JSON.stringify(gone));
  const page = verifyCore.checkPage("<html><body><p>Payload&nbsp;20KG &amp; Runtime 5HR</p><script>bad()</script></body></html>", ["payload 20kg", "Runtime 5HR"]);
  check("verify：网页比对不看大小写并还原实体", page.state === "ok", JSON.stringify(page));
  const pageMissing = verifyCore.checkPage("<html><body><p>Runtime 5HR</p></body></html>", ["Payload 20KG"]);
  check("verify：网页上找不到期望内容时报缺失", pageMissing.state === "missing" && pageMissing.detail[0].includes("Payload 20KG"));
  check("verify：脚本文本不算正文", verifyCore.checkPage("<html><script>Payload 20KG</script><body>其他</body></html>", ["Payload 20KG"]).state === "missing");
  check("verify：正文为空时报缺失", verifyCore.checkPage("<html><body></body></html>", ["x"]).state === "missing");
  const emptySearch = verifyCore.checkOpenstd("<html><body>找到相关标准 0 条</body></html>", expect);
  check("verify：检索结果为空时报出来", emptySearch.state === "changed" && emptySearch.detail.includes("检索结果是空的"), JSON.stringify(emptySearch));
  const withOld = html.replace("</table>", "<tr><td>4</td><td>GB 11291-1997</td><td></td><td>工业机器人 安全规范</td><td>强标</td><td>废止</td><td>1997-09-02</td><td>1998-04-01</td><td>查看详细</td></tr></table>");
  check("verify：没有基线时，检索结果里多出来的旧版会被报成新出现", verifyCore.checkOpenstd(withOld, expect).state === "changed" && verifyCore.checkOpenstd(withOld, expect).detail[0].includes("新出现 GB 11291-1997"), JSON.stringify(verifyCore.checkOpenstd(withOld, expect)));
  const known = { "GB 11291-1997": "废止" };
  check("verify：有基线后，一直都在的旧版不再误报", verifyCore.checkOpenstd(withOld, expect, known).state === "ok", JSON.stringify(verifyCore.checkOpenstd(withOld, expect, known)));
  const revived = verifyCore.checkOpenstd(withOld.replace(">废止<", ">现行<"), expect, known);
  check("verify：基线里的标准状态变了会报出来", revived.state === "changed" && revived.detail[0].includes("GB 11291-1997 工业机器人 安全规范 的状态从「废止」变成「现行」"), JSON.stringify(revived));
  const brandNew = verifyCore.checkOpenstd(withOld.replace("GB 11291-1997", "GB 11291.3-2027"), expect, known);
  check("verify：基线之外的标准号才算真正新出现", brandNew.state === "changed" && brandNew.detail.some((text) => text.includes("新出现 GB 11291.3-2027")), JSON.stringify(brandNew));
  const arxiv = verifyCore.checkArxiv("<html><title>[2410.24164] π0: A Vision-Language-Action Flow Model</title><body>Submission history <a>[v1]</a> Thu, 31 Oct 2024 <a>[v2]</a> Mon, 3 Feb 2025</body></html>", ["Vision-Language-Action Flow Model"]);
  check("verify：arXiv 题名对上且报出最新版本", arxiv.state === "ok" && arxiv.detail.some((text) => text.includes("v2")), JSON.stringify(arxiv));
  check("verify：arXiv 题名对不上时报缺失", verifyCore.checkArxiv("<html><title>[1] Other</title></html>", ["Vision-Language-Action Flow Model"]).state === "missing");
  check("verify：release 标签变化时报出来", verifyCore.checkRelease({ tag_name: "v0.8.0", published_at: "2027-02-01T00:00:00Z" }, "v0.7.1").state === "changed" && verifyCore.checkRelease({ tag_name: "v0.7.1" }, "v0.7.1").state === "ok");
  const gbk = verifyCore.decodeBody(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]), "text/html; charset=gb2312");
  check("verify：按 GBK 解码响应", gbk === "你好", gbk);
  const list = run("verify.mjs", ["--list"]).out;
  check("verify：--list 列出来源清单", list.includes("unitree-g1") && list.includes("std-embodied-data") && list.includes("arxiv.org/abs/2410.24164") && /共 \d+ 条来源/.test(list), list.slice(0, 200));
  const offline = run("verify.mjs", ["--offline", "--only", "unitree-g1,iso-10218-2025"]).out;
  check("verify：--offline 列出来源且不联网", offline.includes("需人工核对") && offline.includes("宇树 G1 产品页"), offline);
  check("verify：请求间隔太短时报错", run("verify.mjs", ["--gap", "100"]).code === 1);
  check("verify：来源 id 不认识时报错", run("verify.mjs", ["--only", "warp"]).code === 1 && run("verify.mjs", ["--only", "warp"]).out.includes("来源清单里没有"));
  const sources = JSON.parse(readFileSync(join(data, "sources.json"), "utf8"));
  const ids = sources.sources.map((source) => source.id);
  const standards = JSON.parse(readFileSync(join(data, "standards.json"), "utf8"));
  check("verify：来源 id 不重复", new Set(ids).size === ids.length);
  check("verify：每条来源都有标题和核对时读到的内容", sources.sources.every((source) => source.title && source.facts && source.type));
  check("verify：待抓取的来源都有期望内容", sources.sources.filter((source) => source.type !== "manual").every((source) => (source.expect ?? []).length > 0 || source.expectTag));
  check("verify：国标清单每组都有期望的标准", standards.groups.every((group) => group.keyword && group.expect.length > 0));
  const knownData = JSON.parse(readFileSync(join(data, "standards-known.json"), "utf8"));
  const notInBaseline = standards.groups.flatMap((group) => group.expect.filter((row) => knownData.groups[group.id]?.[row.no] !== row.status).map((row) => `${group.id}/${row.no}`));
  check("数据：国标基线覆盖全部检索组，期望的标准都在基线里且状态一致", standards.groups.every((group) => knownData.groups[group.id]) && !notInBaseline.length, notInBaseline.join("、"));
  const openstd = verifyCore.openstdSourcesOf(standards.groups, knownData.groups);
  check("verify：每条国标来源都带上了自己那一组的基线（键名对得上）", openstd.length === standards.groups.length && openstd.every((source) => source.id === `std-${source.group}` && Object.keys(source.known).length > 0 && source.known["nonexistent"] === undefined) && openstd.find((source) => source.group === "industrial-robot-safety")?.known["GB 11291-1997"] === "废止", JSON.stringify(openstd.find((source) => source.group === "industrial-robot-safety")));
  check("verify：没有基线时来源的基线是空对象而不是报错", Object.keys(verifyCore.openstdSourcesOf(standards.groups, {})[0].known).length === 0 && Object.keys(verifyCore.openstdSourcesOf(standards.groups)[0].known).length === 0);
  check("verify：刷新基线不能在离线模式下用", run("verify.mjs", ["--offline", "--refresh-baseline"]).code === 1);
  const products = JSON.parse(readFileSync(join(data, "seed-products.json"), "utf8")).products;
  check("数据：已核条目引用的来源都在清单里且不是人工核对项", products.filter((product) => product.evidence === "verified").every((product) => ids.includes(product.sourceId) && sources.sources.find((source) => source.id === product.sourceId).type !== "manual"), products.filter((product) => product.evidence === "verified" && !ids.includes(product.sourceId)).map((product) => product.id).join("、"));
  check("数据：已核条目都有核验日期", products.filter((product) => product.evidence === "verified").every((product) => product.verified === sources.snapshotDate));
}

// ---------- build-docx ----------
{
  const source = join(work, "plan.md");
  writeFileSync(source, [
    "# 料箱拣选方案",
    "",
    "**项目：** 具身智能全链路设计",
    "",
    "## 一、结论",
    "",
    "单臂负载按 **3 kg** 设计，时延用 `calc.mjs latency` 估算。",
    "",
    "- 第一条",
    "- 第二条",
    "",
    "| 指标 | 数值 |",
    "|---|---|",
    "| 成功率 | 87% |",
    "",
    "> 引用：参数来自厂商官网",
    "",
    "来源：宇树官网，核对于 2026-12-13。",
    "",
  ].join("\n"));
  const out = join(work, "plan.docx");
  const built = run("build-docx.mjs", [source, out]);
  check("docx：生成文件", built.code === 0 && existsSync(out), built.out);
  const entries = readZipEntries(readFileSync(out));
  check("docx：包含必要的部件", ["[Content_Types].xml", "word/document.xml", "word/styles.xml", "word/footer1.xml", "word/header1.xml", "docProps/core.xml"].every((name) => entries.has(name)), [...entries.keys()].join("、"));
  const broken = [...entries].filter(([name, xml]) => name.endsWith(".xml") || name.endsWith(".rels")).map(([name, xml]) => (wellFormed(xml.toString("utf8")) ? `${name}：${wellFormed(xml.toString("utf8"))}` : "")).filter(Boolean);
  check("docx：每个 XML 部件都闭合", !broken.length, broken.join("；"));
  const document = entries.get("word/document.xml").toString("utf8");
  check("docx：标题、粗体、等宽和表格都进了正文", document.includes("料箱拣选方案") && document.includes("<w:b/>") && document.includes("Consolas") && document.includes("<w:tbl>") && document.includes("87%"), "");
  check("docx：作者写成插件名", entries.get("docProps/core.xml").toString("utf8").includes("<dc:creator>embodied-ai-expert</dc:creator>"));
  check("docx：输出文件已存在时拒绝覆盖", run("build-docx.mjs", [source, out]).code === 1);
  const noSource = join(work, "nosource.md");
  writeFileSync(noSource, "# 选型方案\n\n正文里没有任何出处说明。\n");
  const tip = run("build-docx.mjs", [noSource, join(work, "nosource.docx")]).out;
  check("docx：没有出处说明时给出提醒", tip.includes("写明出处和核验日期") && !tip.includes("社保费率"), tip);
}

// ---------- 分布函数 ----------
{
  near(stats.normalQuantile(0.975), 1.959964, 1e-5, "stats：正态分位数 0.975");
  near(stats.normalQuantile(0.8), 0.841621, 1e-5, "stats：正态分位数 0.8");
  near(stats.normalQuantile(0.005), -2.575829, 1e-5, "stats：正态分位数 0.005");
  near(stats.normalCdf(1.96), 0.9750021, 1e-6, "stats：正态分布函数 1.96");
  near(stats.chiSqQuantile(0.975, 8), 17.5345, 0.02, "stats：卡方分位数 0.975、自由度 8");
  near(stats.chiSqQuantile(0.025, 8), 2.1797, 0.05, "stats：卡方分位数 0.025、自由度 8");
  const w = stats.wilson(0, 10, 0.95);
  check("stats：10 次全失败时区间下限为 0", w.low === 0 && w.high > 0.25, JSON.stringify(w));
}

// ---------- 示例文件与文档一致性 ----------
{
  const examples = join(skill, "references", "examples");
  const battery = calcJson("battery", ["--in", join(examples, "battery-example.json")]);
  check("示例：battery-example 能算", battery?.avgPower === 203 && battery?.runtimeH > 3.19 && battery?.runtimeH < 3.2 && battery?.batterySets === 3, JSON.stringify(battery));
  const dataExample = calcJson("data", ["--in", join(examples, "data-budget-example.json")]);
  check("示例：data-budget-example 能算，12 周拿 2000 小时要 10 个工位", dataExample?.stations === 10 && dataExample?.cost === (2000 / 0.7) * 150, JSON.stringify(dataExample));
  const bom = calcJson("bom", ["--in", join(examples, "bom-example.json")]);
  check("示例：bom-example 能算", bom?.unitBom === 89000 && bom?.top?.[0]?.name === "关节执行器" && bom?.priceRange?.[0] > bom?.priceRange?.[1] * 0.4, JSON.stringify(bom));
  check("示例：coverage-card-example 通过覆盖检查", run("chain.mjs", ["cover", join(examples, "coverage-card-example.json")]).code === 0);

  const references = join(skill, "references");
  const docs = [join(skill, "SKILL.md"), ...readdirSync(references).map((name) => join(references, name)).filter((path) => path.endsWith(".md"))];
  const broken = [];
  for (const doc of docs) {
    const text = readFileSync(doc, "utf8");
    for (const m of text.matchAll(/references\/([A-Za-z0-9./-]+\.(?:md|json))/g)) if (!existsSync(join(references, m[1]))) broken.push(`${basename(doc)} → references/${m[1]}`);
    for (const m of text.matchAll(/(?<![A-Za-z/])(examples|data)\/([A-Za-z0-9-]+\.json)/g)) {
      if (m[1] === "examples" && !existsSync(join(references, "examples", m[2]))) broken.push(`${basename(doc)} → examples/${m[2]}`);
      if (m[1] === "data" && !existsSync(join(data, m[2]))) broken.push(`${basename(doc)} → data/${m[2]}`);
    }
    for (const m of text.matchAll(/`(stage-\d\d-[a-z]+\.md)`/g)) if (!existsSync(join(references, m[1]))) broken.push(`${basename(doc)} → ${m[1]}`);
    for (const m of text.matchAll(/`([a-z-]+-example\.json)`/g)) if (!existsSync(join(examples, m[1]))) broken.push(`${basename(doc)} → ${m[1]}`);
  }
  check("文档里引用的参考文件、数据文件和示例都存在", !broken.length, [...new Set(broken)].join("；"));
  const allDocs = docs.map((path) => readFileSync(path, "utf8")).join("\n");
  const scriptNames = readdirSync(scripts).filter((name) => name.endsWith(".mjs"));
  check("每个脚本都在主流程或脚本指南里提到", scriptNames.every((name) => allDocs.includes(name)), scriptNames.filter((name) => !allDocs.includes(name)).join("、"));
  check("数据里登记的形态都被文档或产品用到", JSON.parse(readFileSync(join(data, "taxonomy.json"), "utf8")).forms.every((form) => allDocs.includes(form.id) || JSON.parse(readFileSync(join(data, "seed-products.json"), "utf8")).products.some((product) => product.form === form.id)));
  check("文档里没有遗留的待办标记", !/TO" + "DO|FIX" + "ME/.test(allDocs));
  const english = docs.map((path) => [path, readFileSync(path, "utf8")]).filter(([, text]) => /[A-Za-z] (reachable|expectation|guidance) /.test(text)).map(([path]) => basename(path));
  check("文档里没有夹生的英文占位词", !english.length, english.join("、"));
}

// ---------- 收尾：没有写到测试工作区以外 ----------
{
  check("测试没有在真实工作区里留下产物", !realDir || realExisted || !existsSync(realDir), realDir);
  check("测试没有在当前目录留下产物", !existsSync(join(process.cwd(), "embodied-ai")) || realDir === join(process.cwd(), "embodied-ai"), process.cwd());
}

rmSync(work, { recursive: true, force: true });
console.log(`自测：${passed} 项通过，${failures.length} 项失败`);
for (const failure of failures) console.log(`  - ${failure}`);
process.exit(failures.length ? 1 : 0);
