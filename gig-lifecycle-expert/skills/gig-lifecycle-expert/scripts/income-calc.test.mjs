import { test } from "node:test";
import assert from "node:assert/strict";
import { compute, vehicleCost, runVehicle, serviceYears, severance, injury } from "./income-calc.mjs";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const day = (y, m, d) => new Date(Date.UTC(y, m - 1, d));

test("外卖计件：流水、成本、净收入、时薪、回本", () => {
  const r = compute({ days: 26, hours: 10, idle: 0.2, ordersPerHour: 2.5, unitPrice: 5.5, incentive: 300, deduct: 200, battery: 300, energyPerDay: 6, other: 100, social: 1500, setup: 2000 });
  close(r.totalHours, 260);
  close(r.effHours, 208);
  close(r.orders, 520);
  close(r.gross, 520 * 5.5 + 300);
  close(r.costTotal, 200 + 300 + 156 + 100);
  close(r.net, 3160 - 756);
  close(r.takeHome, r.net - 1500);
  close(r.hourlyNet, r.net / 260);
  close(r.hourlyTakeHome, r.takeHome / 260);
  close(r.paybackMonths, 2000 / r.net);
  assert.equal(r.breakeven, null);
});

test("网约车：抽成、租金、能源、保险按月摊、折旧", () => {
  const r = compute({ days: 26, hours: 10, hourlyRate: 32, commission: 20, rent: 4500, kmPerDay: 260, energyPerKm: 0.12, insuranceYear: 15000, maintenance: 300, vehiclePrice: 120000, residual: 40000, lifeMonths: 48 });
  close(r.gross, 260 * 32);
  close(r.costs["平台抽成或信息服务费"], 8320 * 0.2);
  close(r.costs.能源, 26 * 260 * 0.12);
  close(r.costs["保险（按月摊）"], 1250);
  close(r.costs.车辆折旧, 80000 / 48);
  close(r.net, 8320 - 1664 - 4500 - 811.2 - 1250 - 300 - 80000 / 48);
});

test("底薪和奖励不参与抽成", () => {
  const r = compute({ base: 2000, incentive: 500, hourlyRate: 20, commission: 10 });
  close(r.costs["平台抽成或信息服务费"], 5200 * 0.1);
  close(r.gross, 2000 + 500 + 5200);
});

test("保本线：亏损时给出要补的在线时长和单价", () => {
  const r = compute({ days: 26, hours: 4, ordersPerHour: 2, unitPrice: 5, rent: 3000 });
  close(r.net, 26 * 4 * 10 - 3000);
  assert.ok(r.net < 0);
  // 每小时贡献 10 元，缺口 1960 元，每天还要补 1960 / 10 / 26 小时，加上原有的 4 小时。
  close(r.breakeven.hoursPerDay, 4 + 1960 / 10 / 26);
  // 208 单，每单要再挣 1960 / 208 元。
  close(r.breakeven.unitPrice, 5 + 1960 / 208);
});

test("收入为零时保本无解", () => {
  const r = compute({ days: 26, hours: 10, rent: 1000 });
  assert.equal(r.net, -1000);
  assert.equal(r.breakeven, null);
  close(r.hourlyNet, -1000 / 260);
});

test("零在线时长不除零", () => {
  const r = compute({ days: 26, hours: 0, rent: 100 });
  assert.equal(r.hourlyNet, null);
  close(r.dailyNet, -100 / 26);
});

test("默认值被记录，未传的成本按 0", () => {
  const r = compute({ days: 20, hours: 8, ordersPerHour: 2, unitPrice: 6 });
  assert.ok(!r.defaultsUsed.includes("days"));
  assert.ok(r.defaultsUsed.includes("rent"));
  assert.equal(r.costs.车辆租金, 0);
});

test("命令行写法与 JSON 写法等价", () => {
  const a = compute({ days: "26", "orders-per-hour": "2.5", unitPrice: "5.5" });
  const b = compute({ days: 26, ordersPerHour: 2.5, unitPrice: 5.5 });
  close(a.net, b.net);
});

test("参数校验", () => {
  assert.throws(() => compute({ ordersPerHour: 2 }), /unit-price/);
  assert.throws(() => compute({ unitPrice: 5 }), /orders-per-hour/);
  assert.throws(() => compute({ days: 40 }), /出勤天数/);
  assert.throws(() => compute({ commission: 150 }), /抽成/);
  assert.throws(() => compute({ rent: true }), /车辆租金/);
});

test("车辆方案：租车、自有、以租代购", () => {
  close(vehicleCost({ type: "rent", monthly: 4500, maintenance: 100 }, 12), 54000 + 1200);
  const own = vehicleCost({ type: "own", price: 120000, residualRate: 0.35, lifeMonths: 96 }, 12);
  close(own, 120000 - 120000 * (1 - (0.65 * 12) / 96));
  const hire = { type: "hire", price: 120000, residualRate: 0.35, lifeMonths: 96, down: 20000, monthly: 3800, term: 36, transferFee: 5000, penaltyRate: 0.1 };
  close(vehicleCost(hire, 12), 20000 + 3800 * 12 + 0.1 * 3800 * 24);
  close(vehicleCost(hire, 36), 20000 + 3800 * 36 + 5000 - 120000 * (1 - (0.65 * 36) / 96));
  // 超过折旧年限后残值不再下降。
  close(vehicleCost(hire, 120), 20000 + 3800 * 36 + 5000 - 120000 * 0.35);
  const plan = runVehicle({ months: [12], options: [{ name: "租车", type: "rent", monthly: 4500 }, { name: "自有", type: "own", price: 120000 }, { name: "以租代购", ...hire, name: "以租代购" }] });
  assert.equal(plan[0].rows.length, 3);
  close(plan[0].rows[0].monthly, 4500);
  assert.throws(() => runVehicle({ options: [{ name: "缺项", type: "hire", price: 100000 }] }), /monthly/);
  assert.throws(() => runVehicle({ options: [{ name: "类型错", type: "loan" }] }), /type/);
});

test("经济补偿年限折算", () => {
  assert.equal(serviceYears(day(2024, 3, 1), day(2025, 3, 1)).n, 1);
  assert.equal(serviceYears(day(2024, 3, 1), day(2025, 2, 28)).n, 1);
  assert.equal(serviceYears(day(2024, 3, 1), day(2024, 9, 1)).n, 1);
  assert.equal(serviceYears(day(2024, 3, 1), day(2024, 8, 31)).n, 0.5);
  assert.equal(serviceYears(day(2024, 3, 1), day(2024, 3, 1)).n, 0);
  const s = serviceYears(day(2020, 1, 15), day(2026, 12, 13));
  assert.equal(s.years, 6);
  assert.equal(s.months, 10);
  assert.equal(s.n, 7);
});

test("经济补偿金额与三倍封顶", () => {
  const a = severance({ start: "2020-01-15", end: "2026-12-13", wage: 6000 });
  assert.equal(a.n, 7);
  assert.equal(a.amount, 42000);
  assert.equal(a.capped, false);
  const b = severance({ start: "2008-01-01", end: "2026-12-13", wage: 30000, avgWage: 8000 });
  assert.equal(b.base, 24000);
  assert.equal(b.capped, true);
  assert.equal(b.n, 12);
  assert.equal(b.amount, 288000);
  const c = severance({ start: "2024-01-01", end: "2026-12-31", wage: 5000, type: "2N" });
  assert.equal(c.n, 3);
  assert.equal(c.amount, 30000);
  assert.throws(() => severance({ start: "2026-01-01", end: "2025-01-01", wage: 5000 }), /早于/);
});

test("工伤待遇：七级和四级", () => {
  const r = injury({ grade: 7, wage: 6000, careMonths: 3 });
  assert.equal(r.scheme, "工伤保险");
  assert.equal(r.lumpMonths, 13);
  assert.equal(r.lump, 78000);
  assert.equal(r.carePay, 18000);
  assert.equal(r.monthlyAllowance, undefined);
  const q = injury({ grade: 4, wage: 5000 });
  assert.equal(q.lump, 105000);
  close(q.monthlyAllowance, 3750);
});

test("职业伤害保障口径", () => {
  const r = injury({ grade: 6, gig: true, base: 4500, careMonths: 2, living: 1500 });
  assert.equal(r.scheme, "职业伤害保障");
  assert.equal(r.lump, 72000);
  assert.equal(r.oneTimeAllowance5to6, 112500);
  assert.equal(r.livingAllowance, 3000);
  assert.throws(() => injury({ grade: 6, gig: true }), /base/);
  assert.throws(() => injury({ grade: 11, wage: 5000 }), /伤残等级/);
});
