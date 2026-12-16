// 十六个计算的数学正确性：期望值全部按公式手算，容差只留给浮点。
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { costCalcs, designCalcs, evalCalcs, opsCalcs, bizCalcs } from "../skills/agent-dev-expert/scripts/lib/calc-agent.mjs";

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "agent-dev-expert");
const ALL = { ...costCalcs, ...designCalcs, ...evalCalcs, ...opsCalcs, ...bizCalcs };

/** 按规格补默认值，模拟 resolveInputs 的结果 */
function fill(name, overrides = {}) {
  const schema = ALL[name].schema;
  const input = {};
  for (const [key, def] of Object.entries(schema)) {
    if (def.default !== undefined) input[key] = def.default;
  }
  return { ...input, ...overrides };
}
const run = (name, overrides) => ALL[name].run(fill(name, overrides));
const near = (actual, expected, eps = 1e-9, label = "") => assert.ok(Math.abs(actual - expected) <= eps, `${label} 期望 ${expected}，得到 ${actual}`);

test("十六个子命令都在", () => {
  assert.equal(Object.keys(ALL).length, 16);
});

// ---------- 成本 ----------
test("cost：缓存份额折算与月成本", () => {
  const r = run("cost", { inTokens: 3000, outTokens: 800, inPrice: 3, outPrice: 15, cachedShare: 0.5, cachedRatio: 0.1, rpd: 1000, days: 30 });
  near(r.json.perRequest, 0.01695, 1e-12, "perRequest");
  near(r.json.perRequestNoCache, 0.021, 1e-12, "perRequestNoCache");
  near(r.json.monthly, 508.5, 1e-9, "monthly");
  near(r.json.cacheSavingMonthly, 121.5, 1e-9, "saving");
});
test("cost：无缓存份额时两条线相等", () => {
  const r = run("cost", { cachedShare: 0 });
  near(r.json.perRequest, r.json.perRequestNoCache, 1e-12);
  near(r.json.cacheSavingMonthly, 0, 1e-12);
});
test("cache：命中与折扣的月节省", () => {
  const r = run("cache", { inTokens: 3000, inPrice: 3, hitRate: 0.6, discountRatio: 0.1, rpd: 1000, days: 30 });
  near(r.json.savedPerRequest, 0.00486, 1e-12);
  near(r.json.monthly, 145.8, 1e-9);
});
test("batch：月成本 × 份额 × 折扣", () => {
  const r = run("batch", { monthlyCost: 600, share: 0.3, discount: 0.5 });
  near(r.json.saving, 90, 1e-9);
});
test("route：direct 与 retry 两种升级方式", () => {
  const direct = run("route", { cheapCost: 0.02, premiumCost: 0.15, escalateRate: 0.2, retry: "direct" });
  near(direct.json.blended, 0.046, 1e-12, "direct blended");
  near(direct.json.saving, 0.104, 1e-12);
  const retry = run("route", { cheapCost: 0.02, premiumCost: 0.15, escalateRate: 0.2, retry: "retry" });
  near(retry.json.blended, 0.05, 1e-12, "retry blended");
});
test("route：便宜模型比旗舰贵时拒绝", () => {
  const r = run("route", { cheapCost: 0.2, premiumCost: 0.15 });
  assert.equal(r.rows.length, 0);
  assert.match(r.verdicts[0], /没有意义/);
});

// ---------- 设计 ----------
test("context：峰值与余量", () => {
  const r = run("context", { window: 128000, system: 2000, tools: 3000, retrieved: 4000, history: 6000, maxOutput: 4000, rounds: 8 });
  near(r.json.base, 5000);
  near(r.json.perRound, 4750);
  near(r.json.peak, 47000);
  near(r.json.headroom, 81000);
  near(r.json.usageRatio, 47000 / 128000);
});
test("context：溢出时报必须压缩", () => {
  const r = run("context", { window: 20000, system: 5000, tools: 5000, retrieved: 8000, history: 20000, maxOutput: 4000, rounds: 4 });
  assert.match(r.verdicts[0], /压缩/);
});
test("latency：串行调用与工具往返", () => {
  const r = run("latency", { stages: 3, ttftMs: 800, decodeTps: 60, outTokens: 500, toolRoundtrips: 2, toolMs: 500, targetMs: 10000 });
  near(r.json.modelMs, 800 + (500 / 60) * 1000, 1e-6, "modelMs");
  near(r.json.first, 1300, 1e-9, "first");
  near(r.json.total, 3 * (800 + 25000 / 3) + 1000, 1e-6, "total");
  assert.ok(r.json.overTargetMs > 0);
});
test("rag：切块数与检索成本", () => {
  const r = run("rag", { docTokens: 1000000, chunkTokens: 500, overlap: 0.1, topK: 5, rpd: 1000, inPrice: 3, days: 30 });
  assert.equal(r.json.chunks, 2223);
  near(r.json.contextPerQuery, 2500);
  near(r.json.perRequest, 0.0075, 1e-12);
  near(r.json.monthly, 225, 1e-9);
});
test("reliability：复合成功率与达标反推", () => {
  const r = run("reliability", { steps: 5, success: 0.95, retries: 0, target: 0.9 });
  near(r.json.pEff, 0.95);
  near(r.json.overall, 0.95 ** 5, 1e-12);
  near(r.json.requiredPerStep, 0.9 ** (1 / 5), 1e-12);
  const rowWithRetry = r.rows.find((row) => row[0].includes("靠重试达标所需重试次数"));
  assert.ok(rowWithRetry, "缺重试次数行");
  assert.match(rowWithRetry[1], /^1 次$/);
});
test("reliability：重试提高有效成功率", () => {
  const r = run("reliability", { steps: 5, success: 0.95, retries: 1, target: 0.9 });
  near(r.json.pEff, 1 - 0.0025, 1e-12);
  near(r.json.overall, (1 - 0.0025) ** 5, 1e-12);
  assert.ok(r.json.overall > 0.9);
  const effRow = r.rows.find((row) => row[0] === "每步有效成功率");
  assert.match(effRow[2], /最多 2 次尝试/, `重试次数显示串接错误：${effRow[2]}`);
});
test("reliability：不达标时给出明确结论", () => {
  const r = run("reliability", { steps: 10, success: 0.7, retries: 0, target: 0.9 });
  assert.match(r.verdicts[0], /达不到/);
});

// ---------- 评测 ----------
test("eval-sample ci：50% 方差、半宽 5% → 385 条", () => {
  const r = run("eval-sample", { mode: "ci", planP: 0.5, halfWidth: 0.05, alpha: 0.05 });
  assert.equal(r.json.n, 385);
});
test("eval-sample ci：半宽减半样本约翻四倍", () => {
  const wide = run("eval-sample", { mode: "ci", planP: 0.5, halfWidth: 0.05 }).json.n;
  const tight = run("eval-sample", { mode: "ci", planP: 0.5, halfWidth: 0.025 }).json.n;
  assert.ok(tight > wide * 3.5 && tight < wide * 4.5, `n(w)=${wide} n(w/2)=${tight}`);
});
test("eval-sample detect：检出 3 个点回归需要上千条", () => {
  const r = run("eval-sample", { mode: "detect", baseline: 0.9, drop: 0.03, alpha: 0.05, power: 0.8 });
  assert.ok(r.json.nPerVersion >= 1600 && r.json.nPerVersion <= 2000, `n=${r.json.nPerVersion}`);
  assert.equal(r.json.total, r.json.nPerVersion * 2);
});
test("ab：样本量随差异缩小平方增长", () => {
  const big = run("ab", { p1: 0.1, p2: 0.12, alpha: 0.05, power: 0.8 }).json.nPerArm;
  const small = run("ab", { p1: 0.1, p2: 0.105, alpha: 0.05, power: 0.8 }).json.nPerArm;
  assert.ok(big >= 3500 && big <= 4300, `big=${big}`);
  assert.ok(small > big * 3, `小差异应至少 3 倍以上：${small} vs ${big}`);
});
test("ab：给日流量时给出天数", () => {
  const r = run("ab", { p1: 0.1, p2: 0.12, daily: 1000 });
  assert.ok(r.json.days > 0 && Number.isFinite(r.json.days));
});
test("hitl：抽检 200 条 4 错，Wilson 区间与达标判定", () => {
  const r = run("hitl", { reviewed: 200, errors: 4, target: 0.02, conf: 0.95 });
  near(r.json.observed, 0.02, 1e-12);
  assert.ok(r.json.low > 0.005 && r.json.low < 0.012, `low=${r.json.low}`);
  assert.ok(r.json.high > 0.045 && r.json.high < 0.055, `high=${r.json.high}`);
  assert.equal(r.json.pass, false);
});
test("hitl：零失败路径给出 3/目标 条样本", () => {
  const r = run("hitl", { reviewed: 0, errors: 0, target: 0.02, conf: 0.95 });
  assert.equal(r.json.n, 149); // ln(0.05)/ln(0.98) = 148.28 → 149
});
test("hitl：错误多于抽检时拒绝", () => {
  const r = run("hitl", { reviewed: 10, errors: 11 });
  assert.equal(r.rows.length, 0);
});

// ---------- 运行 ----------
test("capacity：M/M/1 闭式解（ρ=0.8, Wq=1.6s）", () => {
  const r = run("capacity", { rps: 2, serviceSec: 0.4, servers: 1, targetWaitSec: 5 });
  near(r.json.rho, 0.8, 1e-12);
  near(r.json.pw, 0.8, 1e-12, "pw(M/M/1)=ρ");
  near(r.json.wqSec, 1.6, 1e-9, "wq");
  near(r.json.totalSec, 2.0, 1e-9);
  near(r.json.queueDepth, 3.2, 1e-9);
});
test("capacity：加并发槽等待单调下降", () => {
  const c1 = run("capacity", { rps: 2, serviceSec: 0.4, servers: 1 }).json.wqSec;
  const c3 = run("capacity", { rps: 2, serviceSec: 0.4, servers: 3 }).json.wqSec;
  assert.ok(c3 < c1, `c3=${c3} 应小于 c1=${c1}`);
  assert.ok(c3 > 0);
});
test("capacity：ρ≥1 判定排队发散", () => {
  const r = run("capacity", { rps: 3, serviceSec: 0.4, servers: 1 });
  assert.ok(!Number.isFinite(r.json.pw));
  assert.match(r.verdicts[0], /发散/);
});
test("quota：TPM 是瓶颈", () => {
  const r = run("quota", { rpmLimit: 500, tpmLimit: 30000, avgTokens: 5000, neededRps: 0.05 });
  near(r.json.capRps, 0.1, 1e-12);
  assert.equal(r.json.bottleneck, "TPM");
  near(r.json.headroom, 0.05, 1e-12);
});
test("quota：需求超限时给瓶颈与建议", () => {
  const r = run("quota", { rpmLimit: 500, tpmLimit: 30000, avgTokens: 5000, neededRps: 0.5 });
  assert.match(r.verdicts[0], /不够/);
});
test("sandbox：会话成本与月成本", () => {
  const r = run("sandbox", { sessionsDay: 200, sessionSec: 60, vmHourly: 0.05, vcpus: 2, overhead: 1.3, days: 30 });
  near(r.json.perSession, 0.05 * 2 * (60 / 3600) * 1.3, 1e-12);
  near(r.json.monthly, 0.05 * 2 * (60 / 3600) * 1.3 * 200 * 30, 1e-9);
});
test("trace：日增、滚动存储与月费", () => {
  const r = run("trace", { sessionsDay: 10000, spansPerSession: 40, spanKb: 3, retentionDays: 30, pricePerGbMonth: 0.1, days: 30 });
  near(r.json.gbPerDay, 1.2, 1e-12);
  near(r.json.storedGb, 36, 1e-9);
  near(r.json.monthly, 3.6, 1e-9);
  near(r.json.ingestGb, 36, 1e-9);
});

// ---------- 商业化 ----------
test("roi：人工对照与回本月数", () => {
  const r = run("roi", { tasksMonth: 5000, minutesPerTask: 6, hourlyCost: 40, automateRate: 0.7, agentCostPerTask: 0.1, buildCost: 50000, monthlyMaint: 1500 });
  near(r.json.humanPerTask, 4, 1e-12);
  near(r.json.savingPerTask, 3.9, 1e-12);
  near(r.json.grossMonthly, 13650, 1e-9);
  near(r.json.netMonthly, 12150, 1e-9);
  near(r.json.paybackMonths, 50000 / 12150, 1e-9);
});
test("roi：agent 成本高于人工时不赚钱", () => {
  const r = run("roi", { tasksMonth: 5000, minutesPerTask: 1, hourlyCost: 40, automateRate: 0.7, agentCostPerTask: 5 });
  assert.equal(r.rows.length, 2);
  assert.match(r.verdicts[0], /不赚钱/);
});
test("roi：净节省为负时不给回本", () => {
  const r = run("roi", { tasksMonth: 100, minutesPerTask: 6, hourlyCost: 40, automateRate: 0.1, agentCostPerTask: 0.1, buildCost: 50000, monthlyMaint: 50000 });
  assert.equal(r.json.paybackMonths, null);
});

// ---------- 统计函数（ Wilson 区间的已知值） ----------
test("stats：Wilson(4/200, 95%) 的已知区间", async () => {
  const { wilson } = await import("../skills/agent-dev-expert/scripts/lib/stats.mjs");
  const w = wilson(4, 200, 0.95);
  near(w.low, 0.0078, 0.0004, "low");
  near(w.high, 0.0503, 0.0004, "high");
  near(w.half, 0.0212, 0.0004, "half");
});
test("stats：Erlang C 在 c→∞ 时趋于 0、在 ρ→1 时趋于 1", async () => {
  const { erlangC } = await import("../skills/agent-dev-expert/scripts/lib/stats.mjs");
  const light = erlangC(1, 1, 20);
  assert.ok(light.pw < 1e-9, `轻负载 pw=${light.pw}`);
  const heavy = erlangC(9.9, 10, 1);
  assert.ok(heavy.pw > 0.98, `重负载 pw=${heavy.pw}`);
});

// ---------- 输出形状 ----------
test("每个计算都有 rows、verdicts、notes、json", () => {
  for (const [name, def] of Object.entries(ALL)) {
    const filled = Object.fromEntries(Object.entries(def.schema).filter(([, s]) => s.default !== undefined).map(([k, s]) => [k, s.default]));
    if (name === "cache") filled.hitRate = 0.5;
    if (name === "capacity") { filled.rps = 1; filled.serviceSec = 1; filled.servers = 2; }
    if (name === "batch") filled.monthlyCost = 100;
    if (name === "route") { filled.cheapCost = 0.01; filled.premiumCost = 0.05; }
    if (name === "ab") { filled.p1 = 0.1; filled.p2 = 0.11; }
    if (name === "roi") { filled.tasksMonth = 1000; filled.minutesPerTask = 2; filled.hourlyCost = 30; }
    if (name === "reliability") filled.steps = 3;
    const r = def.run(filled);
    assert.ok(r.rows.length >= 1, `${name} 没有结果行`);
    assert.ok(r.verdicts.length >= 1, `${name} 没有结论`);
    assert.ok(r.notes.length >= 1, `${name} 没有口径说明`);
    assert.ok(r.json && typeof r.json === "object");
  }
});
