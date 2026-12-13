// pay-calc.mjs 的测试：node --test pay-calc.test.mjs
// 每个期望值都是手算出来的，不是从脚本输出抄回来的。

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  annualLeaveDays,
  monthsOfService,
  splitYears,
  withholding,
  overtimeAmount,
  calcConvert,
  calcOvertime,
  calcPayslip,
  calcLeave,
  calcSeverance,
  calcCost,
  calcBands,
} from "./pay-calc.mjs";

const near = (actual, expected, eps = 0.005) => assert.ok(Math.abs(actual - expected) < eps, `得到 ${actual}，应为 ${expected}`);
const d = (s) => {
  const [y, m, day] = s.split("-").map(Number);
  return new Date(y, m - 1, day);
};

test("工龄折算：满六个月算一年，不满六个月算半年", () => {
  assert.equal(monthsOfService(d("2026-01-01"), d("2026-07-01")), 1);
  assert.equal(monthsOfService(d("2026-01-01"), d("2026-06-30")), 0.5);
  assert.equal(monthsOfService(d("2026-01-01"), d("2026-01-15")), 0.5);
  assert.equal(monthsOfService(d("2018-05-01"), d("2026-12-31")), 9);
  assert.deepEqual(splitYears(d("2018-05-01"), d("2026-12-31")), { years: 8, months: 7, days: 30 });
});

test("年休假天数按累计工龄分档", () => {
  assert.equal(annualLeaveDays(0), 0);
  assert.equal(annualLeaveDays(1), 5);
  assert.equal(annualLeaveDays(9), 5);
  assert.equal(annualLeaveDays(10), 10);
  assert.equal(annualLeaveDays(19), 10);
  assert.equal(annualLeaveDays(20), 15);
});

test("工资折算：日工资 ÷21.75，小时工资再 ÷8", () => {
  const { result, lines } = calcConvert({ wage: "5000" });
  near(result.daily, 229.89);
  near(result.hourly, 28.74);
  assert.equal(result.payDays, 21.75);
  assert.match(lines.join("\n"), /21\.75/);
  assert.equal(calcConvert({ wage: "5000", "min-wage": "2740" }).result.meetsMinimum, true);
  const low = calcConvert({ wage: "2600", "min-wage": "2740" }).result;
  assert.equal(low.meetsMinimum, false);
  assert.equal(low.gap, 140);
});

test("加班费：标准工时制 150%/200%/300%", () => {
  const ot = overtimeAmount(5000, { weekday: 20, rest: 8, holiday: 8 }, "standard");
  near(ot.weekdayPay, 862.07);
  near(ot.restPay, 459.77);
  near(ot.holidayPay, 689.66);
  near(ot.total, 2011.5);
  const { result } = calcOvertime({ wage: "5000", weekday: "20", rest: "8", holiday: "8" });
  near(result.grossWithOvertime, 7011.5);
  assert.equal(result.withinCap, true);
});

test("加班费：综合计算工时制休息日按 150%", () => {
  const ot = overtimeAmount(5000, { weekday: 20, rest: 8, holiday: 8 }, "comprehensive");
  near(ot.restPay, 344.83);
  near(ot.total, 1896.56); // 862.07 ＋ 344.83 ＋ 689.66
  assert.equal(calcOvertime({ wage: "5000", weekday: "20", rest: "20", holiday: "8", scheme: "comprehensive" }).result.withinCap, false);
});

test("个税累计预扣：低收入全年为 0", () => {
  const rows = withholding(12, -2125);
  assert.ok(rows.every((r) => r.tax === 0));
});

test("个税累计预扣：跨档后每月预扣额上升", () => {
  const rows = withholding(12, 9300);
  assert.equal(rows[0].tax, 129);
  assert.equal(rows[1].tax, 129);
  assert.equal(rows[7].tax, 129);
  assert.equal(rows[8].tax, 318);
  assert.equal(rows[9].tax, 430);
  assert.equal(rows[11].tax, 430);
  assert.equal(rows[11].cumulativeTax, 2640);
});

test("工资条：各项相加，扣社保公积金和个税", () => {
  const { result } = calcPayslip({ items: "基本工资=3500,岗位津贴=800,绩效=700", social: "525", fund: "600", extra: "1000" });
  assert.equal(result.base, 5000);
  assert.equal(result.gross, 5000);
  assert.equal(result.firstMonth.tax, 0);
  assert.equal(result.firstMonth.takeHome, 3875);
  assert.equal(result.annualTakeHome, 46500);
  const high = calcPayslip({ items: "工资=12000", social: "1260", fund: "1440" }).result;
  assert.equal(high.firstMonth.takeHome, 9171);
  assert.equal(high.lastMonth.takeHome, 8870);
  assert.equal(high.annualTax, 2640);
  assert.equal(high.annualTakeHome, 108960);
});

test("工资条：加班费计入应发", () => {
  const { result } = calcPayslip({ items: "基本工资=5000", holiday: "8" });
  near(result.overtime.total, 689.66);
  near(result.gross, 5689.66);
});

test("年休假：按开始工作时间算整年", () => {
  const { result } = calcLeave({ since: "2010-06", "as-of": "2026-12-13" });
  assert.equal(result.fullYears, 16);
  assert.equal(result.annualDays, 10);
  assert.equal(calcLeave({ "service-years": "20" }).result.annualDays, 15);
  assert.equal(calcLeave({ "service-years": "0.5" }).result.annualDays, 0);
});

test("年休假：入职和离职当年折算，不足一整天舍去", () => {
  const joined = calcLeave({ "service-years": "12", joined: "2026-03-16", "as-of": "2026-12-13" }).result;
  assert.equal(joined.remainingCalendarDays, 291);
  assert.equal(joined.proratedDays, 7); // 291 ÷ 365 × 10 ＝ 7.97
  const left = calcLeave({ "service-years": "12", left: "2026-12-31", joined: "2026-03-16", used: "3", wage: "5000" }).result;
  assert.equal(left.elapsedCalendarDays, 291);
  assert.equal(left.unsettledDays, 4); // 7.97 − 3
  near(left.additionalAt200, 1839.08); // 5000 ÷ 21.75 × 200% × 4
  assert.equal(calcLeave({ "service-years": "12", joined: "2026-03-16", left: "2026-03-31", used: "0" }).result.unsettledDays, 0); // 0.44 天
});

test("年休假：年中离职折算", () => {
  const { result } = calcLeave({ "service-years": "12", left: "2026-07-01", used: "2", "as-of": "2026-12-13" });
  assert.equal(result.elapsedCalendarDays, 182);
  assert.equal(result.unsettledDays, 2); // 182 ÷ 365 × 10 − 2 ＝ 2.99
});

test("经济补偿：每满一年一个月，七个月按一年", () => {
  const { result } = calcSeverance({ start: "2018-05-01", end: "2026-12-31", wage: "6000", type: "N" });
  assert.equal(result.pre2008Months, 0);
  assert.equal(result.post2008Months, 9);
  assert.equal(result.total, 54000);
});

test("经济补偿：2008 年前后分段", () => {
  const { result } = calcSeverance({ start: "2005-03-01", end: "2026-12-31", wage: "6000", type: "N" });
  assert.equal(result.pre2008Months, 3);
  assert.equal(result.post2008Months, 19);
  assert.equal(result.total, 132000);
});

test("经济补偿：高收入者的 3 倍封顶只管 2008 年以后", () => {
  const { result } = calcSeverance({ start: "2005-03-01", end: "2026-12-31", wage: "50000", type: "N", cap: "36000" });
  assert.equal(result.capped, true);
  assert.equal(result.post2008Months, 12);
  assert.equal(result.main, 3 * 50000 + 12 * 36000);
});

test("经济补偿：N+1、2N、0", () => {
  const base = { start: "2018-05-01", end: "2026-12-31", wage: "6000" };
  assert.equal(calcSeverance({ ...base, type: "N+1" }).result.total, 60000);
  assert.equal(calcSeverance({ ...base, type: "N+1", "last-wage": "5500" }).result.noticePay, 5500);
  assert.equal(calcSeverance({ ...base, type: "2N" }).result.total, 108000);
  assert.equal(calcSeverance({ ...base, type: "0" }).result.total, 0);
  assert.equal(calcSeverance({ start: "2026-02-01", end: "2026-05-20", wage: "3000", type: "N" }).result.total, 1500);
});

test("经济补偿：低于最低工资按最低工资算", () => {
  const { result, notes } = calcSeverance({ start: "2025-01-01", end: "2026-12-31", wage: "2000", type: "N", "min-wage": "2500" });
  assert.equal(result.base, 2500);
  assert.match(notes.join("\n"), /最低工资/);
});

test("用工成本：单位缴费和个人扣缴分开", () => {
  const { result } = calcCost({ wage: "5000", headcount: "20", months: "12" });
  near(result.employerTotalRate, 29.9);
  near(result.employerSocialPerHeadMonth, 1495);
  near(result.employeePerHeadMonth, 775);
  near(result.employerPerHeadMonth, 6495);
  near(result.employerTotal, 1558800);
  near(calcCost({ wage: "5000", fund: "0", commercial: "600" }).result.employerSocialPerHeadMonth, 1245 + 50);
});

test("薪酬带宽：几何级差，上下各一半带宽", () => {
  const { result } = calcBands({ levels: "5", base: "4000", step: "15", width: "40" });
  assert.deepEqual(
    result.rows.map((r) => [r.min, r.mid, r.max]),
    [
      [3200, 4000, 4800],
      [3680, 4600, 5520],
      [4232, 5290, 6348],
      [4867, 6084, 7300],
      [5597, 6996, 8395],
    ]
  );
});
