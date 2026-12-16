// 工具层测试：用手造的数据源响应检查取数、字段映射与各工具的拼装，不联网。
// 假数据源找不到对应的响应会直接报错，测试不会悄悄放过一个没见过的地址。
import test from "node:test";
import assert from "node:assert/strict";
import { toolNamed, toolsList } from "../mcp/lib/tools/index.mjs";
import { hkAvailableDate } from "../mcp/lib/tools/valuation.mjs";
import { fxConverter, usdPairSecid } from "../mcp/lib/fx.mjs";
import { quote as emQuote } from "../mcp/lib/em.mjs";
import { ToolError } from "../mcp/lib/errors.mjs";
import { addDays, todayUtc } from "../mcp/lib/format.mjs";

const E8 = 1e8;
const ago = (days) => addDays(todayUtc(), -days);
const ahead = (days) => addDays(todayUtc(), days);
const stamp = (date) => `${date} 00:00:00`;

/** 按地址路由的假数据源：匹配项可以是地址片段，也可以是收到解码后地址的判断函数。 */
function fakeHttp(routes) {
  const calls = [];
  const hitFor = (url) => {
    const decoded = decodeURIComponent(url);
    return routes.find(([match]) => (typeof match === "function" ? match(decoded) : decoded.includes(match)));
  };
  const respond = async (url) => {
    calls.push(url);
    const hit = hitFor(url);
    if (!hit) throw new ToolError(`没有为这个地址准备响应：${url.slice(0, 140)}`);
    const value = typeof hit[1] === "function" ? hit[1](decodeURIComponent(url)) : hit[1];
    return { json: value, status: 200, bytes: Buffer.from(String(typeof value === "string" ? value : JSON.stringify(value))) };
  };
  return {
    calls,
    // 新闻搜索走的是取原始字节的接口，返回一段 JSONP 文本
    get: respond,
    json: async (url) => {
      const response = await respond(url);
      if (typeof response.json === "string") throw new ToolError("数据源返回了无法解析的内容");
      return response;
    },
  };
}

const ctxFor = (http, extra = {}) => ({ http, secContact: "analyst@example.com", signal: new AbortController().signal, ...extra });
const run = (name, http, args, extra) => toolNamed(name).run(ctxFor(http, extra), args);
const param = (url, key) => new URL(url).searchParams.get(key);

const rawQuote = (extra = {}) => ({
  rc: 0,
  data: {
    f43: 154200, f44: 155000, f45: 151060, f46: 153868, f47: 49685, f48: 7631113358, f57: "600519", f58: "贵州茅台", f59: 2, f60: 152552,
    f86: 1796976706, f84: 1250081601, f85: 1250081601, f116: 1927625828742, f117: 1927625828742, f55: 51.5706, f92: 216.9496,
    f162: 2243, f163: 2342, f164: 2346, f167: 806, f168: 40, f170: 108, f171: 258, f173: 24.47, f174: 155000, f175: 115101,
    f127: "白酒Ⅱ", f198: "BK1277", ...extra,
  },
});
const hkQuote = () => rawQuote({ f57: "00700", f58: "腾讯控股", f59: 3, f43: 347200, f60: 349400, f163: 0, f164: 0, f167: 0, f116: 3156241785860, f198: "", f127: "软件服务" });
const SUGGEST = (rows) => ({ QuotationCodeTable: { Data: rows, Status: 0, TotalCount: rows.length } });
const aStock = { Code: "600519", Name: "贵州茅台", PinYin: "GZMT", Classify: "AStock", MktNum: "1", QuoteID: "1.600519", SecurityTypeName: "沪A" };
const usStock = { Code: "AAPL", Name: "苹果", PinYin: "PG", Classify: "UsStock", MktNum: "105", QuoteID: "105.AAPL", SecurityTypeName: "美股" };
const hkStock = { Code: "00700", Name: "腾讯控股", PinYin: "TENGXUNKONGGU", Classify: "HK", MktNum: "116", QuoteID: "116.00700", SecurityTypeName: "港股" };
const fund = { Code: "009988", Name: "信澳蓝筹精选股票A", Classify: "OTCFUND", MktNum: "150", QuoteID: "150.009988", SecurityTypeName: "基金" };
const noQuote = (secid) => [`/stock/get?secid=${secid}`, { rc: 0, data: null }];

// 日线：到昨天为止每天一根，收盘价由 price(i) 给出
function dailyBars(count, price = (i) => 100 + i) {
  return Array.from({ length: count }, (_, i) => {
    const close = price(i);
    return `${addDays(ago(1), -(count - 1 - i))},${close - 0.5},${close},${close + 1},${close - 1},${10000 + i},${(close * 10000).toFixed(2)},1.2,0.5,${close / 200},0.4`;
  });
}
const klineOf = (lines, name = "测试") => ({ rc: 0, data: { code: "x", market: 1, name, decimal: 2, dktotal: lines.length, preKPrice: 1, klines: lines } });
const isKline = (secid, fqt) => (url) => url.includes("/stock/kline/get?") && url.includes(`secid=${secid}`) && url.includes(`fqt=${fqt}`);
// 汇率行情：价格放大一万倍
const fxQuote = (secid, price) => [`/stock/get?secid=${secid}`, rawQuote({ f57: secid.split(".")[1], f58: secid, f59: 4, f43: price })];
// 汇率日线：几根收盘价固定的日线，最后一根是昨天
const fxBars = (closes) => closes.map((close, index) => `${addDays(ago(1), -(closes.length - 1 - index))},${close - 0.01},${close},${close + 0.01},${close - 0.01},0,0,0,0,0,0`);

test("注册表里的十五个工具都有说明和入参结构，名字不重复", () => {
  const tools = toolsList();
  assert.equal(tools.length, 15);
  assert.equal(new Set(tools.map((tool) => tool.name)).size, 15);
  for (const tool of tools) {
    assert.match(tool.name, /^stock_[a-z_]+$/);
    assert.ok(tool.description.length > 40, tool.name);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(typeof toolNamed(tool.name).run, "function");
  }
  assert.equal(toolNamed("stock_nope"), null);
});

test("行情快照：放大过的整数还原成价格与比率，估值字段取对", async () => {
  const http = fakeHttp([["/stock/get?secid=1.600519", rawQuote()]]);
  const { quotes } = await run("stock_quote", http, { symbols: ["600519"] });
  assert.equal(quotes.length, 1);
  const [quote] = quotes;
  assert.equal(quote.price, 1542);
  assert.equal(quote.prevClose, 1525.52);
  assert.equal(quote.changePct, 1.08);
  assert.equal(quote.peTtm, 23.46);
  assert.equal(quote.peStatic, 23.42);
  // 市净率不用行情里的 8.06（它按旧一期的净资产算），用现价 1542 除以最新每股净资产 216.95
  assert.equal(quote.pb, 7.11);
  assert.equal(quote.bps, 216.95);
  // 行情里的每股收益和净资产收益率不是最新的（这里的 51.57 停在一年前），不给
  assert.equal(quote.eps, undefined);
  assert.equal(quote.roeYtd, undefined);
  assert.equal(quote.volumeShares, 4968500);
  assert.equal(quote.marketCap, 19276.26);
  assert.equal(quote.totalShares, 12.5);
  assert.deepEqual(quote.limit, { board: "主板", limitPct: 10, limitUp: 1678.07, limitDown: 1372.97 });
  assert.equal(quote.quoteTime, "2026-12-11 16:11");
  assert.equal(quote.kind, "stock");
  assert.equal(quote.market, "CN");
  // 代码直接写成 secid，不需要走搜索
  assert.ok(http.calls.every((url) => !url.includes("searchapi")));
  // 没有每股净资产时退回行情里的市净率；港股美股不这样折算（它们的对应字段不是市净率，本来也不给）
  const fallback = fakeHttp([
    ["/stock/get?secid=1.600519", rawQuote({ f92: 0 })],
    ["/stock/get?secid=116.00700", hkQuote()],
  ]);
  assert.equal((await emQuote(fallback, "1.600519")).pb, 8.06);
  assert.equal((await emQuote(fallback, "116.00700")).pb, 0);
});

test("行情快照：超过七天没更新的行情给出提示；港股美股不给估值字段；指数不给涨跌停", async () => {
  const stale = fakeHttp([["/stock/get?secid=1.600519", rawQuote({ f86: Math.floor(Date.parse(`${ago(20)}T00:00:00Z`) / 1000) })]]);
  const result = await run("stock_quote", stale, { symbol: "600519" });
  assert.equal(result.quotes[0].daysSinceQuote, 20);
  assert.match(result.warning, /超过 7 天没有更新/);

  const hk = fakeHttp([["searchapi", SUGGEST([hkStock])], ["/stock/get?secid=116.00700", hkQuote()]]);
  const tencent = (await run("stock_quote", hk, { symbols: ["腾讯控股"] })).quotes[0];
  assert.equal(tencent.price, 347.2);
  assert.equal(tencent.peTtm, null);
  assert.equal(tencent.pb, null);
  assert.equal(tencent.limit, null);
  assert.equal(tencent.market, "HK");
  assert.equal(tencent.industry, "软件服务");

  const index = fakeHttp([
    ["searchapi", SUGGEST([{ Code: "000300", Name: "沪深300", Classify: "Index", MktNum: "1", QuoteID: "1.000300", SecurityTypeName: "指数" }])],
    ["/stock/get?secid=1.000300", rawQuote({ f57: "000300", f58: "沪深300", f43: 398975, f163: 8, f164: 189 })],
  ]);
  const CSI = (await run("stock_quote", index, { symbols: ["沪深300"] })).quotes[0];
  assert.equal(CSI.kind, "index");
  assert.equal(CSI.price, 3989.75);
  assert.equal(CSI.peTtm, null);
  assert.equal(CSI.limit, null);
});

test("行情快照与搜索会拦下的输入", async () => {
  const http = fakeHttp([noQuote("0.009988"), ["searchapi", SUGGEST([fund])]]);
  await assert.rejects(run("stock_quote", http, { symbols: [] }), /至少一个/);
  await assert.rejects(run("stock_quote", http, { symbols: Array.from({ length: 11 }, () => "600519") }), /最多查 10 只/);
  await assert.rejects(run("stock_quote", http, { symbols: ["009988"] }), /没有找到可分析/);
  await assert.rejects(run("stock_search", http, { query: "  " }), /给出要查找/);
  await assert.rejects(run("stock_search", http, { query: "009988" }), /没有找到/);
});

test("搜索：按类型过滤并标出市场", async () => {
  const http = fakeHttp([["searchapi", SUGGEST([aStock, usStock, fund])]]);
  const { items } = await run("stock_search", http, { query: "茅台" });
  assert.deepEqual(
    items.map((item) => [item.secid, item.kind, item.market]),
    [
      ["1.600519", "stock", "CN"],
      ["105.AAPL", "stock", "US"],
    ],
  );
  assert.equal((await run("stock_search", http, { query: "茅台", limit: 1 })).items.length, 1);
});

test("价格历史：收益用复权价，高低点用不复权价，基准取沪深三百", async () => {
  const bars = dailyBars(320);
  const routes = [
    ["/stock/get?secid=1.600519", rawQuote()],
    [isKline("1.600519", 0), klineOf(bars)],
    [isKline("1.600519", 2), klineOf(bars)],
    [isKline("1.000300", 2), klineOf(dailyBars(320, () => 4000), "沪深300")],
  ];
  const http = fakeHttp(routes);
  const result = await run("stock_history", http, { symbol: "600519", years: 3 });
  assert.equal(result.last.close, 419);
  assert.equal(result.bars, 320);
  assert.equal(result.returns["1y"].from, addDays(ago(1), -250));
  assert.equal(result.returns["1y"].totalPct, 147.93);
  assert.equal(result.high52w.high, 420);
  assert.equal(result.high52w.highDate, ago(1));
  // 三百二十根里最后二百五十根的收盘价从 170 到 419，均值 294.5
  assert.equal(result.movingAverages.ma250.value, 294.5);
  assert.equal(result.movingAverages.ma250.diffPct, 42.28);
  assert.equal(result.relative.benchmark, "沪深300");
  assert.equal(result.relative.benchReturns["1y"], 0);
  assert.equal(result.relative.excessReturns["1y"], 147.93);
  // 基准纹丝不动时贝塔没有定义
  assert.equal(result.relative.beta, null);
  assert.deepEqual(result.swings.resistance, []);
  assert.equal(result.rows, undefined);
  assert.ok(http.calls.every((url) => !url.includes("searchapi")));
  const withRows = await run("stock_history", fakeHttp(routes.slice(0, 3)), { symbol: "600519", benchmark: false, rows: 5 });
  assert.equal(withRows.rows.length, 5);
  assert.equal(withRows.relative, null);
  await assert.rejects(run("stock_history", fakeHttp([["/stock/get?secid=1.600519", rawQuote()], [isKline("1.600519", 0), klineOf([])], [isKline("1.600519", 2), klineOf([])]]), { symbol: "600519" }), /没有取到 .* 的历史行情/);
  await assert.rejects(run("stock_history", fakeHttp([]), { symbol: "" }), /需要股票代码或名称/);
});

// ---------- A 股财务 ----------
const CUM = [
  ["2026-09-30", 330, 33, 2.64],
  ["2026-06-30", 205, 20.5, 1.64],
  ["2026-03-31", 105, 10.5, 0.84],
  ["2025-12-31", 460, 46, 3.68],
  ["2025-09-30", 330, 33, 2.64],
  ["2025-06-30", 210, 21, 1.68],
  ["2025-03-31", 100, 10, 0.8],
  ["2024-12-31", 400, 40, 3.2],
  ["2024-09-30", 290, 29, 2.32],
  ["2024-06-30", 190, 19, 1.52],
  ["2024-03-31", 90, 9, 0.72],
];
const cumOf = (date) => CUM.find(([day]) => day === date) ?? [date, 350, 35, 2.8];
const mainRow = ([REPORT_DATE, revenue, profit, eps], orgType = "通用") => ({
  REPORT_DATE: stamp(REPORT_DATE), REPORT_TYPE: "报告期", NOTICE_DATE: stamp(REPORT_DATE), ORG_TYPE: orgType, EPSJB: eps, BPS: 18,
  TOTALOPERATEREVE: revenue * E8, MLR: revenue * 0.6 * E8, PARENTNETPROFIT: profit * E8, KCFJCXSYJLR: profit * 0.97 * E8,
  TOTALOPERATEREVETZ: null, PARENTNETPROFITTZ: null, KCFJCXSYJLRTZ: null, ROEJQ: REPORT_DATE.endsWith("12-31") ? 20 : 12, ROIC: 18,
  XSMLL: 60, XSJLL: 10, ZCFZL: 30, JYXJLYYSR: 0.8,
});
const statementRow = (kind, date, orgType) => {
  const [, revenue, profit] = cumOf(date);
  const annual = date.endsWith("12-31");
  const recent = { "2026-09-30": 300, "2025-09-30": 280 }[date];
  const base = { REPORT_DATE: stamp(date), ORG_TYPE: orgType, REPORT_TYPE: "报告期" };
  if (orgType === "银行") {
    return kind === "zcfzb"
      ? { ...base, TOTAL_ASSETS: 578234 * E8, TOTAL_LIABILITIES: 534232 * E8, TOTAL_PARENT_EQUITY: 43707 * E8, GOODWILL: null }
      : kind === "lrb"
        ? { ...base, PARENT_NETPROFIT: profit * E8, DEDUCT_PARENT_NETPROFIT: profit * E8, TOTAL_OPERATE_INCOME: revenue * E8 }
        : { ...base, NETCASH_OPERATE: 18859 * E8, CONSTRUCT_LONG_ASSET: 415 * E8 };
  }
  if (kind === "zcfzb") return { ...base, TOTAL_ASSETS: 5000 * E8, TOTAL_LIABILITIES: 1500 * E8, TOTAL_PARENT_EQUITY: 3500 * E8, MONETARYFUNDS: 800 * E8, SHORT_LOAN: 100 * E8, GOODWILL: null, INVENTORY: 900 * E8, INVENTORY_YOY: 8, ACCOUNTS_RECE: 60 * E8, ACCOUNTS_RECE_YOY: 9, CONTRACT_LIAB: 40 * E8, CONTRACT_LIAB_YOY: 5, TOTAL_CURRENT_ASSETS: 3000 * E8, TOTAL_CURRENT_LIAB: 1200 * E8 };
  if (kind === "lrb") return { ...base, PARENT_NETPROFIT: profit * E8, DEDUCT_PARENT_NETPROFIT: profit * 0.97 * E8, TOTAL_OPERATE_INCOME: revenue * E8, TOTAL_OPERATE_INCOME_YOY: 12, OPERATE_PROFIT: revenue * 0.2 * E8, FE_INTEREST_EXPENSE: 2 * E8 };
  return { ...base, NETCASH_OPERATE: (recent ?? (annual ? profit * 0.9 : profit * 0.5)) * E8, CONSTRUCT_LONG_ASSET: 2 * E8, ASSIGN_DIVIDEND_PORFIT: 30 * E8 };
};
// 只认匹配的公司类型，其余类型像真实接口一样返回空壳；行按请求里的顺序返回，不替代码排序
const statementRoute = (worksFor) => (url) => {
  const type = param(url, "companyType");
  const kind = /\/(\w+)AjaxNew/.exec(url)[1];
  if (!worksFor.includes(type)) return { $types: { "System.Object, mscorlib": "1" }, $type: "1" };
  // 真实接口把报表行放在 data 里，顺序按请求的顺序，不替代码排序
  return { data: param(url, "dates").split(",").map((date) => statementRow(kind, date, worksFor[0] === "3" ? "银行" : "通用")) };
};
const SURVEY = { jbzl: [{ ORG_NAME: "贵州茅台酒股份有限公司", EM2016: "食品饮料-饮料-白酒", LISTING_DATE: "2001-08-27 00:00:00", EMP_NUM: 34992, ORG_PROFILE: "公司主营茅台酒。", BUSINESS_SCOPE: "茅台酒及系列酒的生产与销售", CHAIRMAN: "某人" }], fxxg: [] };
const BUSINESS = { zygcfx: [{ REPORT_DATE: "2026-06-30 00:00:00", MAINOP_TYPE: "2", ITEM_NAME: "茅台酒", MAIN_BUSINESS_INCOME: 1000 * E8, MBI_RATIO: 0.86, GROSS_RPOFIT_RATIO: 0.94 }], jyps: [{ REPORT_DATE: "2026-06-30 00:00:00", BUSINESS_REVIEW: "上半年经营平稳。" }] };
const cnFinancialRoutes = (orgType = "通用", worksFor = ["4"]) => [
  ["/stock/get?secid=", rawQuote()],
  ["RPT_F10_FINANCE_MAINFINADATA", { success: true, message: "ok", result: { pages: 1, count: CUM.length, data: CUM.map((row) => mainRow(row, orgType)) } }],
  ["AjaxNew", statementRoute(worksFor)],
  ["CompanySurvey/PageAjax", SURVEY],
  ["BusinessAnalysis/PageAjax", BUSINESS],
];
const statementTypes = (http) => http.calls.filter((url) => url.includes("AjaxNew")).map((url) => param(url, "companyType"));

test("A 股财务：年度、单季、滚动值、资产负债与红旗都由累计值推出来", async () => {
  const http = fakeHttp(cnFinancialRoutes());
  const result = await run("stock_financials", http, { symbol: "600519" });
  assert.equal(result.isFinancial, false);
  assert.equal(result.latestReportDate, "2026-09-30");
  assert.deepEqual(
    result.annual.slice(0, 2).map((row) => [row.period, row.revenue, row.revenueYoY, row.netProfit, row.netProfitYoY, row.roe]),
    [
      ["2025", 460, 15, 46, 15, 20],
      ["2024", 400, null, 40, null, 20],
    ],
  );
  assert.deepEqual([result.annual[0].ocf, result.annual[0].capex, result.annual[0].fcf, result.annual[0].ocfToProfit], [41.4, 2, 39.4, 0.9]);
  assert.deepEqual(
    result.quarters.slice(0, 4).map((row) => [row.period, row.revenue, row.revenueYoY, row.netProfit]),
    [
      ["2026Q3", 125, 4.17, 12.5],
      ["2026Q2", 100, -9.09, 10],
      ["2026Q1", 105, 5, 10.5],
      ["2025Q4", 130, 18.18, 13],
    ],
  );
  assert.deepEqual(result.ttm, { end: "2026-09-30", revenue: 460, revenueYoY: 4.55, netProfit: 46, netProfitYoY: 4.55, deductProfit: 44.62, eps: 3.68, ocf: 61.4, capex: 2, fcf: 59.4, ocfToProfit: 1.33 });
  assert.equal(result.balance.liquidAssets, 800);
  assert.equal(result.balance.interestBearingDebt, 100);
  assert.equal(result.balance.netCash, 700);
  assert.equal(result.balance.debtRatio, 30);
  assert.equal(result.balance.currentRatio, 2.5);
  assert.equal(result.balance.quickRatio, 1.75);
  assert.equal(result.quality.metrics.ocfToProfit, 0.9);
  assert.equal(result.quality.checks, 8);
  assert.deepEqual(result.quality.flags, []);
  assert.equal(result.company.industry, "食品饮料-饮料-白酒");
  assert.equal(result.company.reviewExcerpt, "上半年经营平稳。");
  assert.deepEqual(result.company.segments, [{ name: "茅台酒", type: "按产品", income: 1000, sharePct: 86, grossMargin: 94, reportDate: "2026-06-30" }]);
  // 通用公司按公司类型 4 取报表，一次就取全，不再试别的类型；只有两个年报期末，不需要第二批
  assert.deepEqual([...new Set(statementTypes(http))], ["4"]);
  assert.equal(statementTypes(http).length, 3);
  assert.equal(result._raw, undefined);
  const brief = await run("stock_financials", fakeHttp(cnFinancialRoutes()), { symbol: "600519", brief: true });
  assert.equal(brief.annual.length, 2);
  assert.equal(brief.quarters.length, 6);
  assert.equal(brief.company.segments, undefined);
  assert.equal(brief.company.reviewExcerpt, "上半年经营平稳。");
  assert.ok(brief.notes.some((note) => /精简版/.test(note)));
});

test("A 股财务：银行按公司类型 3 取报表，监管指标取比率字段而不是余额字段，不给现金流指标", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=", rawQuote()],
    ["AjaxNew", statementRoute(["3"])],
    ["CompanySurvey/PageAjax", SURVEY],
    ["BusinessAnalysis/PageAjax", { zygcfx: [], jyps: [] }],
    ["RPT_F10_FINANCE_MAINFINADATA", { success: true, result: { pages: 1, data: [{ ...mainRow(CUM[3], "银行"), NET_INTEREST_MARGIN: 1.29, NONPERLOAN: 1.29, NON_PERFORMING_LOAN: 416776000000, BLDKBBL: 211.64, HXYJBCZL: 13.07, NEWCAPITALADER: 18.5, LTDRR: 0.8196, TOTALDEPOSITS: 39327412000000, ZCFZL: 92.39 }] } }],
  ]);
  const result = await run("stock_financials", http, { symbol: "601398" });
  assert.equal(result.isFinancial, true);
  assert.equal(result.orgType, "银行");
  assert.deepEqual(result.financialMetrics, { 净息差: 1.29, 不良贷款率: 1.29, 拨备覆盖率: 211.64, 核心一级资本充足率: 13.07, 资本充足率: 18.5, 贷存比: 81.96, 存款总额: 393274.12 });
  assert.equal(result.ttm.ocf, undefined);
  assert.equal(result.annual[0].ocf, undefined);
  assert.equal(result.balance.netCash, undefined);
  assert.equal(result.quality.checks, 0);
  assert.deepEqual([...new Set(statementTypes(http))], ["3"]);
});

test("A 股财务：类型对不上时换一种再试；取不到时报错而不是返回空表", async () => {
  const mismatch = fakeHttp(cnFinancialRoutes("通用", ["1"]));
  const result = await run("stock_financials", mismatch, { symbol: "600519" });
  // 指标表说是通用公司：先按 4 取不到，再依次试 3、1，到 1 才取到
  assert.deepEqual([...new Set(statementTypes(mismatch))], ["4", "3", "1"]);
  assert.ok(result.annual.length > 0);
  assert.equal(result.annual[0].ocf, 41.4);
  await assert.rejects(run("stock_financials", fakeHttp([["/stock/get?secid=", rawQuote()], ["RPT_F10_FINANCE_MAINFINADATA", { success: true, result: { data: [] } }]]), { symbol: "600519" }), /没有取到 .* 的财务指标/);
});

// ---------- 估值 ----------
const valueRows = () =>
  Array.from({ length: 300 }, (_, i) => ({ TRADE_DATE: stamp(addDays(ago(1), -(299 - i))), CLOSE_PRICE: 1542, PE_TTM: Number((10 + i * 0.1).toFixed(1)), PB_MRQ: Number((1 + i * 0.01).toFixed(2)), PS_TTM: 2, PCF_OCF_TTM: 8 }));

test("估值分位：A 股用数据源的每日估值，按现价换算分位价格", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=1.600519", rawQuote()],
    ["RPT_VALUEANALYSIS_DET", { success: true, message: "ok", result: { pages: 1, count: 300, data: [...valueRows()].reverse() } }],
  ]);
  const result = await run("stock_valuation", http, { symbol: "600519" });
  assert.equal(result.method, "source");
  assert.equal(result.price, 1542);
  assert.equal(result.peTtm.current, 39.9);
  assert.equal(result.peTtm.atPrice, 39.9);
  assert.equal(result.peTtm.date, ago(1));
  assert.equal(result.peTtm.windows["3y"].from, addDays(ago(1), -299));
  assert.equal(result.peTtm.windows["3y"].percentile, 99.7);
  assert.equal(result.peTtm.windows["3y"].median, 24.95);
  assert.equal(result.peTtm.priceAt["3y"].p50, 966.17);
  assert.equal(result.pb.windows["3y"].percentile, 99.7);
  assert.equal(result.ps.current, 2);
  assert.equal(result.pcfOcf.current, 8);
  // 行情是盘中价时，当前估值按价格比例换算
  const intraday = await run("stock_valuation", fakeHttp([["/stock/get?secid=1.600519", rawQuote({ f43: 100000 })], ["RPT_VALUEANALYSIS_DET", { success: true, result: { data: valueRows() } }]]), { symbol: "600519" });
  assert.equal(intraday.peTtm.atPrice, 25.88);
  assert.equal(intraday.peTtm.current, 39.9);
  await assert.rejects(run("stock_valuation", fakeHttp([["/stock/get?secid=1.600519", rawQuote()], ["RPT_VALUEANALYSIS_DET", { success: true, result: { data: valueRows().slice(0, 30) } }]]), { symbol: "600519" }), /估值历史不足/);
});

const HK_ROWS = [
  { REPORT_DATE: stamp("2026-09-30"), START_DATE: "2026-01-01 00:00:00", FISCAL_YEAR: "12-31", CURRENCY: "HKD", OPERATE_INCOME: 7000 * E8, OPERATE_INCOME_YOY: 10, OPERATE_INCOME_SQ: 7360 * E8, HOLDER_PROFIT: 1800 * E8, HOLDER_PROFIT_YOY: 8.3, HOLDER_PROFIT_SQ: 1662 * E8, GROSS_PROFIT_RATIO: 56.8, NET_PROFIT_RATIO: 30, ROE_YEARLY: 20, ROIC_YEARLY: 18, DEBT_ASSET_RATIO: 44.7, NETCASH_OPERATE: 2000 * E8, TOTAL_ASSETS: 23000 * E8, TOTAL_LIABILITIES: 10300 * E8, TOTAL_PARENT_EQUITY: 12100 * E8, ISSUED_COMMON_SHARES: 9090558139, DPS_HKD: 4.5, BPS: 133.28 },
  { REPORT_DATE: stamp("2025-12-31"), START_DATE: "2025-01-01 00:00:00", FISCAL_YEAR: "12-31", CURRENCY: "HKD", OPERATE_INCOME: 7500 * E8, OPERATE_INCOME_YOY: 6, HOLDER_PROFIT: 2400 * E8, HOLDER_PROFIT_YOY: 5, GROSS_PROFIT_RATIO: 57, NET_PROFIT_RATIO: 31, ROE_YEARLY: 21, ROIC_YEARLY: 19, DEBT_ASSET_RATIO: 43, NETCASH_OPERATE: 2100 * E8, TOTAL_PARENT_EQUITY: 11500 * E8, DPS_HKD: 4.2, BPS: 126 },
  { REPORT_DATE: stamp("2025-09-30"), START_DATE: "2025-01-01 00:00:00", FISCAL_YEAR: "12-31", CURRENCY: "HKD", OPERATE_INCOME: 6360 * E8, HOLDER_PROFIT: 1662 * E8, HOLDER_PROFIT_SQ: 1500 * E8, NETCASH_OPERATE: 1500 * E8, TOTAL_PARENT_EQUITY: 11300 * E8 },
  { REPORT_DATE: stamp("2024-12-31"), START_DATE: "2024-01-01 00:00:00", FISCAL_YEAR: "12-31", CURRENCY: "HKD", OPERATE_INCOME: 7070 * E8, HOLDER_PROFIT: 2280 * E8, NETCASH_OPERATE: 2000 * E8, TOTAL_PARENT_EQUITY: 10800 * E8 },
];

test("港股财务：按起止日期分年报与中期，滚动值用上一财年加本期减上年同期", async () => {
  const http = fakeHttp([["/stock/get?secid=116.00700", hkQuote()], ["RPT_HKF10_FN_MAININDICATOR", { success: true, result: { pages: 1, data: HK_ROWS } }]]);
  const result = await run("stock_financials", http, { symbol: "00700" });
  assert.equal(result.market, "HK");
  assert.equal(result.unit, "亿HKD");
  assert.equal(result.currency, "HKD");
  assert.deepEqual(
    result.annual.map((row) => [row.period, row.revenue, row.revenueYoY, row.netProfit, row.netProfitYoY, row.dps, row.ocf]),
    [
      ["FY2025", 7500, 6, 2400, 5, 4.2, 2100],
      ["FY2024", 7070, null, 2280, null, null, 2000],
    ],
  );
  // 2400 加 1800 减 1662
  assert.deepEqual([result.ttm.netProfit, result.ttm.revenue, result.ttm.method, result.ttm.ocf], [2538, 7140, "fy+ytd-prior", null]);
  assert.equal(result.interim.period, "FY2026 9M");
  assert.equal(result.interim.revenueYoY, 10);
  assert.equal(result.quality.metrics.ocfToProfit, 0.88);
  await assert.rejects(run("stock_financials", fakeHttp([["/stock/get?secid=116.00700", hkQuote()], ["RPT_HKF10_FN_MAININDICATOR", { success: false, message: "返回数据为空" }]]), { symbol: "00700" }), /没有取到/);
});

test("港股估值：用价格乘总股本除以已披露的滚动净利润与净资产，财报按月份延后生效", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=116.00700", hkQuote()],
    ["RPT_HKF10_FN_MAININDICATOR", { success: true, result: { data: HK_ROWS } }],
    [isKline("116.00700", 0), klineOf(dailyBars(300, () => 347.2))],
    [isKline("116.00700", 2), klineOf(dailyBars(300, () => 347.2))],
  ]);
  const result = await run("stock_valuation", http, { symbol: "00700" });
  assert.equal(result.method, "estimated");
  assert.equal(result.peTtm.windows["3y"].days, 300);
  assert.match(result.notes[1], /延后 46 到 91 天/);
  await assert.rejects(
    run("stock_valuation", fakeHttp([["/stock/get?secid=116.00700", hkQuote()], ["RPT_HKF10_FN_MAININDICATOR", { success: true, result: { data: HK_ROWS } }], [isKline("116.00700", 0), klineOf([])], [isKline("116.00700", 2), klineOf([])]]), { symbol: "00700" }),
    /没有取到 .* 的历史行情/,
  );
});

test("港股估值：最新一期披露后的市盈率等于价格乘股本除以滚动净利润", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=116.00700", hkQuote()],
    // 四期财报整体往前挪，可用日期都落在价格窗口之前，整段窗口用的都是最新一期的滚动值
    ["RPT_HKF10_FN_MAININDICATOR", { success: true, result: { data: [
      { ...HK_ROWS[0], START_DATE: stamp(ago(700)), REPORT_DATE: stamp(ago(430)) },
      { ...HK_ROWS[1], START_DATE: stamp(ago(1131)), REPORT_DATE: stamp(ago(766)) },
      { ...HK_ROWS[2], START_DATE: stamp(ago(1066)), REPORT_DATE: stamp(ago(796)) },
      { ...HK_ROWS[3], START_DATE: stamp(ago(1497)), REPORT_DATE: stamp(ago(1132)) },
    ] } }],
    [isKline("116.00700", 0), klineOf(dailyBars(300, () => 347.2))],
    [isKline("116.00700", 2), klineOf(dailyBars(300, () => 347.2))],
  ]);
  const result = await run("stock_valuation", http, { symbol: "00700" });
  // 347.2 乘 90.91 亿股除以 2538 亿
  assert.equal(result.peTtm.current, 12.44);
  assert.equal(result.pb.current, 2.61);
  // 整段窗口是同一个值，没有比它更低的观察值，分位是零
  assert.equal(result.peTtm.windows["3y"].percentile, 0);
});

test("港股估值：报表币种不是港元时按当日汇率折算，取不到汇率就说明原因", async () => {
  const routes = (fxRoutes) => [
    ["/stock/get?secid=116.09988", rawQuote({ f57: "09988", f59: 3, f43: 80000, f198: "" })],
    ["RPT_HKF10_FN_MAININDICATOR", { success: true, result: { data: HK_ROWS.map((row) => ({ ...row, CURRENCY: "CNY" })) } }],
    [isKline("116.09988", 0), klineOf(dailyBars(300, () => 80))],
    [isKline("116.09988", 2), klineOf(dailyBars(300, () => 80))],
    ...fxRoutes,
  ];
  // 一美元换 8 元人民币、7.2 港元，所以一元人民币是 0.9 港元
  const hkd = [fxQuote("119.USDHKD", 72000)];
  const converted = await run("stock_valuation", fakeHttp(routes([fxQuote("133.USDCNH", 80000), ...hkd])), { symbol: "09988" });
  // 80 乘 90.9 亿股是 7272 亿港元；净利润 2538 亿人民币折成 2284.2 亿港元
  assert.equal(converted.peTtm.current, 3.18);
  assert.match(converted.notes[1], /报表币种是 CNY，按当日汇率折成港元/);
  await assert.rejects(run("stock_valuation", fakeHttp(routes(hkd)), { symbol: "09988" }), /报表币种是 CNY，取不到对港元的汇率/);
  await assert.rejects(run("stock_valuation", fakeHttp(routes([fxQuote("133.USDCNH", 80000)])), { symbol: "09988" }), /取不到对港元的汇率/);
  // 有日线时逐日折算：人民币当前报价同样是 7.2，但日线里前一百五十天是 8（一元人民币值 0.9 港元），那些日子的市盈率比只用当前汇率时高
  const flat = await run("stock_valuation", fakeHttp(routes([fxQuote("133.USDCNH", 72000), ...hkd])), { symbol: "09988" });
  const daily = await run(
    "stock_valuation",
    fakeHttp(routes([fxQuote("133.USDCNH", 72000), ...hkd, [isKline("133.USDCNH", 2), klineOf(dailyBars(300, (i) => (i < 150 ? 8 : 7.2)))]])),
    { symbol: "09988" },
  );
  // 最后一天两边都用 7.2 对 7.2，一元人民币就是一港元
  assert.equal(flat.peTtm.current, 2.87);
  assert.equal(daily.peTtm.current, 2.87);
  assert.ok(daily.peTtm.windows.all.mean > flat.peTtm.windows.all.mean);
  // 港元报表不需要任何汇率
  const local = fakeHttp([["/stock/get?secid=116.09988", rawQuote({ f57: "09988", f59: 3, f43: 80000, f198: "" })], ["RPT_HKF10_FN_MAININDICATOR", { success: true, result: { data: HK_ROWS } }], [isKline("116.09988", 0), klineOf(dailyBars(300, () => 80))], [isKline("116.09988", 2), klineOf(dailyBars(300, () => 80))]]);
  assert.equal((await run("stock_valuation", local, { symbol: "09988" })).peTtm.current, 2.87);
  assert.ok(!local.calls.some((url) => /USDCNH|USDHKD/.test(url)));
});

test("汇率换算：按币种代码取美元汇率，方向和取值日期都对，取不到报价返回空", async () => {
  const http = fakeHttp([
    fxQuote("119.USDJPY", 1500000),
    fxQuote("119.USDHKD", 78000),
    fxQuote("133.USDCNH", 60000),
    [isKline("119.USDJPY", 2), klineOf(fxBars([100, 125]))],
    [isKline("133.USDCNH", 2), klineOf(fxBars([6.5, 6.5]))],
    noQuote("119.USDTWD"),
  ]);
  const ctx = { http };
  // 日元对美元：前两天一美元换 100、125 日元，现在 150，所以一日元是 0.01、0.008、0.006667 美元；早于第一根日线时用第一根
  const jpy = await fxConverter(ctx, { from: "JPY", to: "USD" });
  assert.deepEqual([ago(5), ago(2), ago(1), todayUtc()].map((date) => Number(jpy(date).toFixed(6))), [0.01, 0.01, 0.008, 0.006667]);
  // 人民币折港元：港元没有日线，全程用当前报价 7.8；人民币前两天是 6.5，现在 6
  const cnyHkd = await fxConverter(ctx, { from: "CNY", to: "HKD" });
  assert.equal(cnyHkd(ago(5)).toFixed(4), "1.2000");
  assert.equal(cnyHkd(todayUtc()).toFixed(4), "1.3000");
  // 美元折日元是同一个报价反过来，不是相除
  const usdJpy = await fxConverter(ctx, { from: "USD", to: "JPY" });
  assert.equal(usdJpy(todayUtc()), 150);
  assert.equal((await fxConverter(ctx, { from: "USD", to: "USD" }))(todayUtc()), 1);
  assert.equal(await fxConverter(ctx, { from: "TWD", to: "USD" }), null);
  assert.deepEqual([usdPairSecid("CNY"), usdPairSecid("EUR"), usdPairSecid("usd"), usdPairSecid("")], ["133.USDCNH", "119.USDEUR", null, null]);
});

// ---------- 美股 ----------
const usFacts = () => ({
  entityName: "Apple Test",
  facts: {
    dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ end: "2024-10-18", val: 9e9, filed: "2024-11-01", form: "10-K" }] } } },
    "us-gaap": {
      NetIncomeLoss: { units: { USD: [{ start: "2023-10-01", end: "2024-09-28", val: 1000 * E8, filed: "2025-10-31", form: "10-K" }, { start: "2024-09-29", end: "2025-09-27", val: 1250 * E8, filed: "2025-10-31", form: "10-K" }] } },
      RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [{ start: "2024-09-29", end: "2025-09-27", val: 4000 * E8, filed: "2025-10-31", form: "10-K" }] } },
      Assets: { units: { USD: [{ end: "2025-09-27", val: 5600 * E8, filed: "2025-10-31", form: "10-K" }] } },
      StockholdersEquity: { units: { USD: [{ end: "2025-09-27", val: 1000 * E8, filed: "2025-10-31", form: "10-K" }] } },
    },
  },
});
// 行情现价 300 美元，总市值 2.7 万亿美元，正好是 90 亿股乘现价；数据源没有给估值
const usQuote = (extra = {}) => ["/stock/get?secid=105.AAPL", rawQuote({ f57: "AAPL", f58: "苹果", f59: 3, f43: 300000, f163: 0, f164: 0, f167: 0, f116: 2.7e12, f198: "", f127: "信息技术", ...extra })];
const usRoutes = (extra) => [
  ["searchapi", SUGGEST([usStock])],
  usQuote(extra),
  ["sec.gov/files/company_tickers.json", { 0: { cik_str: 320193, ticker: "AAPL", title: "Apple Test" } }],
  ["data.sec.gov/api/xbrl/companyfacts/", usFacts()],
];

test("美股财务：没填 SEC 联系邮箱时给出配置指引；填了才去取", async () => {
  await assert.rejects(run("stock_financials", fakeHttp(usRoutes()), { symbol: "AAPL" }, { secContact: "" }), /SEC 联系方式/);
  await assert.rejects(run("stock_financials", fakeHttp(usRoutes()), { symbol: "AAPL" }, { secContact: "https://example.com" }), /请填邮箱而不是网址/);
  const http = fakeHttp(usRoutes());
  const result = await run("stock_financials", http, { symbol: "AAPL" });
  assert.equal(result.market, "US");
  assert.equal(result.unit, "亿USD");
  assert.equal(result.name, "Apple Test");
  assert.deepEqual(
    result.annual.map((row) => [row.period, row.revenue, row.netProfit, row.ocf]),
    [
      ["2025-09-27", 4000, 1250, null],
      ["2024-09-28", null, 1000, null],
    ],
  );
  assert.equal(result.annual[0].netProfitYoY, 25);
  assert.equal(result.annual[0].roe, 125);
  assert.deepEqual([result.ttm.netProfit, result.ttm.method, result.ttm.netProfitYoY, result.ttm.revenueYoY], [1250, "fy", 25, null]);
  assert.equal(result.balance.parentEquity, 1000);
  assert.match(result.notes[2], /没有可用的季度数据/);
  assert.ok(http.calls.some((url) => url.includes("company_tickers.json")));
  await assert.rejects(run("stock_financials", fakeHttp([...usRoutes().slice(0, 2), ["company_tickers.json", { 0: { cik_str: 1, ticker: "MSFT" } }]]), { symbol: "AAPL" }), /代码表里没有 AAPL/);
  await assert.rejects(run("stock_financials", fakeHttp([...usRoutes().slice(0, 3), ["companyfacts/", {}]]), { symbol: "AAPL" }), /SEC 没有可用的年报数据/);
});

test("美股估值：按申报日生效的盈利与股本逐日估算，拆股按比例修正", async () => {
  const http = fakeHttp([...usRoutes(), [isKline("105.AAPL", 0), klineOf(dailyBars(300))], [isKline("105.AAPL", 2), klineOf(dailyBars(300))]]);
  const result = await run("stock_valuation", http, { symbol: "AAPL" });
  assert.equal(result.method, "estimated");
  assert.equal(result.peTtm.windows["3y"].percentile, 99.7);
  assert.match(result.notes[1], /期间没有拆股并股/);
  // 最后一根收盘 399 乘 90 亿股除以 1250 亿；行情是 300，按价格比例换到现价口径是 21.6
  assert.equal(result.peTtm.current, 28.73);
  assert.equal(result.peTtm.atPrice, 21.6);
  assert.equal(result.pb.current, 35.91);
  assert.equal(result.pb.atPrice, 27);
  // 数据源没给估值时 source 是空；给了且和估算差一成以上时提示对不上
  assert.deepEqual(result.source, { peTtm: null, pb: null });
  assert.ok(!result.notes.some((note) => /数据源给出/.test(note)));
  assert.ok(!result.notes.some((note) => /口径变过/.test(note)));
  const klines = () => [
    [isKline("105.AAPL", 0), klineOf(dailyBars(300))],
    [isKline("105.AAPL", 2), klineOf(dailyBars(300))],
  ];
  const off = await run("stock_valuation", fakeHttp([...usRoutes({ f164: 953 }), ...klines()]), { symbol: "AAPL" });
  assert.deepEqual(off.source, { peTtm: 9.53, pb: null });
  assert.match(off.notes.at(-1), /数据源给出的滚动市盈率是 9\.53，这里估算是 28\.73/);
  const same = await run("stock_valuation", fakeHttp([...usRoutes({ f164: 2873, f167: 3591 }), ...klines()]), { symbol: "AAPL" });
  assert.deepEqual(same.source, { peTtm: 28.73, pb: 35.91 });
  assert.ok(!same.notes.some((note) => /数据源给出/.test(note)));
  const splitHttp = fakeHttp([
    ...usRoutes(),
    [isKline("105.AAPL", 0), klineOf(dailyBars(300, (i) => (i < 200 ? 2 * (100 + i) : 100 + i)))],
    [isKline("105.AAPL", 2), klineOf(dailyBars(300))],
  ]);
  // 第二百天一拆二：不复权价从 598 跳到 300，之后股本要乘二才是真正的市值
  const split = await run("stock_valuation", splitHttp, { symbol: "AAPL" });
  assert.equal(split.peTtm.atPrice, 43.2);
  assert.match(split.notes[1], /识别到 1 次拆股或并股/);
  await assert.rejects(run("stock_valuation", fakeHttp([...usRoutes(), [isKline("105.AAPL", 0), klineOf([])], [isKline("105.AAPL", 2), klineOf([])]]), { symbol: "AAPL" }), /没有取到 .* 的历史行情/);
});

// 按 20-F 披露、一份存托凭证对应四股普通股的公司；报表币种由参数给出。withHistory 再带上一年度的申报，withQuarterly 再带上季报
const adrRoutes = (currency, fxRoutes = [], withHistory = false, withQuarterly = false) => [
  ["searchapi", SUGGEST([usStock])],
  // 现价 10 美元，总市值 400 亿美元，相当于 40 亿份存托凭证；数据源没有给估值
  ["/stock/get?secid=105.AAPL", rawQuote({ f57: "AAPL", f58: "苹果", f59: 2, f43: 1000, f163: 0, f164: 0, f167: 0, f116: 4e10, f198: "", f127: "信息技术" })],
  ["sec.gov/files/company_tickers.json", { 0: { cik_str: 320193, ticker: "AAPL", title: "Adr Test" } }],
  [
    "data.sec.gov/api/xbrl/companyfacts/",
    {
      entityName: "Adr Test",
      facts: {
        // 申报的股数是 160 亿股普通股，直接乘现价会把市值算成四倍
        dei: {
          EntityCommonStockSharesOutstanding: {
            units: {
              shares: [
                // 上一年的申报按另一种口径报了 20 亿，差八倍而股价没动
                ...(withHistory ? [{ end: ago(595), val: 2e9, filed: ago(560), form: "20-F" }] : []),
                { end: ago(230), val: 1.6e10, filed: ago(200), form: "20-F" },
              ],
            },
          },
        },
        "us-gaap": {
          NetIncomeLoss: {
            units: {
              [currency]: [
                // 上一年度的净利润 600，以及今年年报里重述后的上年数 660
                ...(withHistory ? [
                  { start: ago(960), end: ago(595), val: 600 * E8, filed: ago(560), form: "20-F" },
                  { start: ago(960), end: ago(595), val: 660 * E8, filed: ago(200), form: "20-F" },
                ] : []),
                { start: ago(595), end: ago(230), val: 700 * E8, filed: ago(200), form: "20-F" },
                // 年报之后的第一份季报：年初至今 300，上年同期 250
                ...(withQuarterly ? [
                  { start: ago(228), end: ago(135), val: 300 * E8, filed: ago(120), form: "10-Q" },
                  { start: ago(593), end: ago(500), val: 250 * E8, filed: ago(560), form: "10-Q" },
                ] : []),
              ],
            },
          },
          StockholdersEquity: {
            units: { [currency]: [...(withHistory ? [{ end: ago(595), val: 3000 * E8, filed: ago(560), form: "20-F" }] : []), { end: ago(230), val: 3500 * E8, filed: ago(200), form: "20-F" }] },
          },
        },
      },
    },
  ],
  [isKline("105.AAPL", 0), klineOf(dailyBars(300, () => 10))],
  [isKline("105.AAPL", 2), klineOf(dailyBars(300, () => 10))],
  ...fxRoutes,
];

test("美股估值：报表币种不是美元的按当日汇率折算，存托凭证的股数以总市值为准", async () => {
  // 一美元换 7 元人民币：700 亿元人民币的净利润折成 100 亿美元，3500 亿元净资产折成 500 亿美元
  const result = await run("stock_valuation", fakeHttp(adrRoutes("CNY", [fxQuote("133.USDCNH", 70000)])), { symbol: "AAPL" });
  // 400 亿美元市值除以 100 亿美元净利润是 4 倍；不折算的话是 0.57 倍，不按市值定股数的话是 16 倍
  assert.equal(result.peTtm.current, 4);
  assert.equal(result.pb.current, 0.8);
  assert.deepEqual(result.source, { peTtm: null, pb: null });
  assert.ok(result.notes.includes("报表币种是 CNY，按当日汇率折成美元"));
  assert.match(result.notes.at(-1), /SEC 里只有年报数据.*滚动值截至/);
  // 财务数据保持报表币种，不在这里换算
  const fin = await run("stock_financials", fakeHttp(adrRoutes("CNY").slice(0, 4)), { symbol: "AAPL" });
  assert.deepEqual([fin.currency, fin.unit, fin.ttm.netProfit, fin.ttm.method], ["CNY", "亿CNY", 700, "fy"]);
  // 美元报表不取汇率：400 亿市值除以 700 亿净利润
  const usdHttp = fakeHttp(adrRoutes("USD"));
  assert.equal((await run("stock_valuation", usdHttp, { symbol: "AAPL" })).peTtm.current, 0.57);
  assert.ok(!usdHttp.calls.some((url) => /USDCNH|USDUSD/.test(url)));
  // 取不到汇率的币种不给估算，并说明原因
  await assert.rejects(run("stock_valuation", fakeHttp(adrRoutes("TWD", [noQuote("119.USDTWD")])), { symbol: "AAPL" }), /SEC 报表币种是 TWD，取不到对美元的汇率/);
});

test("美股估值：历史市盈率用披露当天已知道的利润，申报股数的口径变了按比例拉齐", async () => {
  const history = await run("stock_valuation", fakeHttp(adrRoutes("CNY", [fxQuote("133.USDCNH", 70000)], true)), { symbol: "AAPL" });
  // 今年年报披露之前，用的是上一年度当时披露的 600 亿元人民币（折成 85.7 亿美元），市盈率 4.67；披露之后是 4。
  // 后来才重述成 660 的上年数不能放回早期，否则这段会变成 4.24
  assert.deepEqual([history.peTtm.windows.all.min, history.peTtm.windows.all.max, history.peTtm.current], [4, 4.67, 4]);
  assert.deepEqual([history.pb.windows.all.min, history.pb.windows.all.max], [0.8, 0.93]);
  // 上一年按另一种口径报的股数差了八倍，不拉齐的话这段的股数只有五亿，市盈率会是 0.58
  assert.ok(history.notes.includes("申报股数的口径变过 1 次，历史股数已按比例拉齐"));
  const flat = await run("stock_valuation", fakeHttp(adrRoutes("USD", [], true)), { symbol: "AAPL" });
  assert.deepEqual([flat.peTtm.windows.all.min, flat.peTtm.windows.all.max], [0.57, 0.67]);
  assert.ok(flat.notes.some((note) => /口径变过 1 次/.test(note)));
  // 有季报之后不再提示只有年报数据：季报后的滚动值是 700 加 300 减 250，市盈率 0.53
  const quarterly = await run("stock_valuation", fakeHttp(adrRoutes("USD", [], true, true)), { symbol: "AAPL" });
  assert.equal(quarterly.peTtm.current, 0.53);
  assert.ok(!quarterly.notes.some((note) => /只有年报数据/.test(note)));
});

test("美股财务：公司换过标签的科目，早期数据取自旧标签，并在说明里列出来", async () => {
  const http = fakeHttp([
    ...usRoutes().slice(0, 3),
    [
      "data.sec.gov/api/xbrl/companyfacts/",
      {
        entityName: "Switched Test",
        facts: {
          // 净利润从 2025 年报起换了一个标签申报；旧标签里 2023、2024 两个年度还在
          "us-gaap": {
            NetIncomeLoss: { units: { USD: [{ start: "2023-01-01", end: "2023-12-31", val: 70 * E8, filed: "2024-04-29", form: "10-K" }, { start: "2024-01-01", end: "2024-12-31", val: 80 * E8, filed: "2025-04-29", form: "10-K" }] } },
            NetIncomeLossAvailableToCommonStockholdersBasic: { units: { USD: [{ start: "2024-01-01", end: "2024-12-31", val: 80 * E8, filed: "2026-04-29", form: "10-K" }, { start: "2025-01-01", end: "2025-12-31", val: 90 * E8, filed: "2026-04-29", form: "10-K" }] } },
          },
        },
      },
    ],
  ]);
  const result = await run("stock_financials", http, { symbol: "AAPL" });
  assert.deepEqual(result.annual.map((row) => [row.period, row.netProfit]), [["2025-12-31", 90], ["2024-12-31", 80], ["2023-12-31", 70]]);
  assert.match(result.notes.find((note) => /已停用的旧标签/.test(note)), /净利润（us-gaap:NetIncomeLoss）/);
  assert.ok(!result.notes.some((note) => /没有披露/.test(note) && /netIncome/.test(note)));
});

test("美股财务说明：推算出来的科目不算没披露，最新年报里缺的科目单独说明", async () => {
  const routes = (extra) => [
    ...usRoutes().slice(0, 3),
    [
      "data.sec.gov/api/xbrl/companyfacts/",
      {
        entityName: "Notes Test",
        facts: {
          "us-gaap": {
            NetIncomeLoss: { units: { USD: [{ start: "2025-01-01", end: "2025-12-31", val: 90 * E8, filed: "2026-04-29", form: "10-K" }, { start: "2024-01-01", end: "2024-12-31", val: 80 * E8, filed: "2025-04-29", form: "10-K" }] } },
            ...extra,
          },
        },
      },
    ],
  ];
  // 负债合计没有单独披露：上一年度用总资产减股东权益合计推算出来，不算「没有披露」；最新一期缺推算所需的科目，说明一声
  const derived = await run(
    "stock_financials",
    fakeHttp(
      routes({
        Assets: { units: { USD: [{ end: "2024-12-31", val: 1000 * E8, filed: "2025-04-29", form: "10-K" }, { end: "2025-12-31", val: 1200 * E8, filed: "2026-04-29", form: "10-K" }] } },
        StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest: { units: { USD: [{ end: "2024-12-31", val: 350 * E8, filed: "2025-04-29", form: "10-K" }] } },
      }),
    ),
    { symbol: "AAPL" },
  );
  assert.deepEqual([derived.annual[1].liabilities, derived.balance.totalLiabilities], [650, null]);
  // 「没有披露」的名单里不能出现推算出来的科目：断言整句，多个科目、换了叫法都会失败
  assert.ok(derived.notes.includes("这家公司没有披露这些科目：收入、每股收益、经营现金流、资本开支、归母净资产"), JSON.stringify(derived.notes));
  assert.ok(derived.notes.includes("这些科目没有单独披露，是推算的：负债合计（总资产减股东权益合计）（最新一期缺推算所需的科目，仍为空）"));
  // 有资本开支这个科目，但只有更早年度的数：说最新年报里没有取到，不说没有披露
  const stale = await run("stock_financials", fakeHttp(routes({ PaymentsToAcquirePropertyPlantAndEquipment: { units: { USD: [{ start: "2024-01-01", end: "2024-12-31", val: 10 * E8, filed: "2025-04-29", form: "10-K" }] } } })), { symbol: "AAPL" });
  assert.deepEqual([stale.annual[0].capex, stale.annual[1].capex], [null, 10]);
  assert.ok(stale.notes.includes("最新年报里没有取到这些科目：资本开支"));
  assert.ok(!stale.notes.some((note) => /没有披露.*资本开支/.test(note)));
  // 整个科目都没有的才说没有披露
  const absent = await run("stock_financials", fakeHttp(routes({})), { symbol: "AAPL" });
  assert.match(absent.notes.find((note) => /没有披露/.test(note)), /^这家公司没有披露这些科目：.*资本开支/);
  assert.ok(!absent.notes.some((note) => /最新年报里没有取到/.test(note)));
});

test("研究底稿（美股）：估值带数据源对照，没数据的市场字段不出现", async () => {
  const http = fakeHttp([
    ...usRoutes(),
    [isKline("105.AAPL", 0), klineOf(dailyBars(300))],
    [isKline("105.AAPL", 2), klineOf(dailyBars(300))],
    [isKline("100.SPX", 2), klineOf(dailyBars(300, () => 4000))],
  ]);
  const result = await run("stock_snapshot", http, { symbol: "AAPL" });
  assert.equal(result.valuation.method, "estimated");
  // 数据源没给估值时 source 是两个 null；给了会带原值供对照
  assert.deepEqual(result.valuation.source, { peTtm: null, pb: null });
  assert.ok(result.valuation.notes.includes("期间没有拆股并股"));
  // A 股才有的字段在这个市场不出现；事件风险没做检索时留空
  assert.equal(result.consensus, undefined);
  assert.equal(result.ownership, undefined);
  assert.equal(result.dividends, undefined);
  assert.ok(result.systemScores.some((item) => item.key === "ownership" && item.score === null));
  assert.ok(result.systemScores.some((item) => item.key === "eventRisk" && item.score === null));
});

test("只支持某些市场的工具会拦下别的市场", async () => {
  await assert.rejects(run("stock_peers", fakeHttp([noQuote("116.00700"), ["searchapi", SUGGEST([hkStock])]]), { symbol: "00700" }), /只支持 A 股/);
  await assert.rejects(run("stock_consensus", fakeHttp([["searchapi", SUGGEST([usStock])]]), { symbol: "AAPL" }), /只支持A股/);
  await assert.rejects(run("stock_ownership", fakeHttp([["/stock/get?secid=116.00700", hkQuote()]]), { symbol: "00700" }), /只支持A股/);
  await assert.rejects(run("stock_peers", fakeHttp([["/stock/get?secid=1.600519", rawQuote({ f198: "" })]]), { symbol: "600519" }), /没有对应的行业板块/);
});

// ---------- 卖方预期、股东、分红、新闻 ----------
// 发布在去年的研报，它说的明年、后年才是今年、明年：三个口径按发布年份换算，结果与测试跑在哪一天无关
const REPORT = (daysAgo, rating, last) => {
  const thisYear = Number(todayUtc().slice(0, 4));
  const [eps, next, after] = ago(daysAgo).slice(0, 4) === String(thisYear) ? [10, 12, 14] : [8, 10, 12];
  return { title: "点评", stockCode: "600519", orgSName: "某证券", publishDate: stamp(ago(daysAgo)), predictThisYearEps: String(eps), predictNextYearEps: String(next), predictNextTwoYearEps: String(after), predictNextYearPe: "20", emRatingName: rating, lastEmRatingName: last, reportType: 2 };
};

test("卖方预期：只统计近一百八十天的研报，评级没变的不算调整", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=1.600519", rawQuote({ f43: 10000 })],
    ["reportapi.eastmoney.com/report/list", { hits: 4, TotalPage: 1, currentYear: Number(todayUtc().slice(0, 4)), data: [REPORT(10, "买入", "买入"), REPORT(40, "买入", "买入"), REPORT(100, "增持", "买入"), { ...REPORT(400, "卖出", "买入"), predictThisYearEps: "99", predictNextYearEps: "99", predictNextTwoYearEps: "99" }] }],
  ]);
  const result = await run("stock_consensus", http, { symbol: "600519" });
  assert.equal(result.covered, true);
  assert.equal(result.hits, 4);
  // 近一百八十天的三份研报今年、明年、后年的每股收益都是十、十二、十四，现价一百；四百天前那份的数字是九十九，不能混进来
  assert.deepEqual([result.eps.thisYear.mean, result.eps.nextYear.mean, result.eps.yearAfter.reports], [10, 12, 3]);
  assert.deepEqual(result.forwardPe, { thisYear: 10, nextYear: 8.33, yearAfter: 7.14 });
  assert.equal(result.impliedGrowthNextPct, 20);
  assert.equal(result.ratingChanges.upgrades, 0);
  assert.equal(result.ratingChanges.downgrades, 1);
  assert.equal(result.ratingChanges.recent[0].to, "增持");
  // 评级分布只看近九十天，一百天前下调到增持的那份不在内
  assert.deepEqual(result.ratings.counts, { 买入: 2 });
  assert.equal(result.ratings.bullishSharePct, 100);
  assert.equal(result.recent.length, 4);
  const paged = await run("stock_consensus", fakeHttp([["/stock/get?secid=1.600519", rawQuote({ f43: 10000 })], [(url) => url.includes("reportapi") && url.includes("pageNo=1"), { hits: 100, TotalPage: 2, currentYear: Number(todayUtc().slice(0, 4)), data: [REPORT(10, "买入", "买入", 10, 1)] }], [(url) => url.includes("reportapi") && url.includes("pageNo=2"), { hits: 100, TotalPage: 2, data: [REPORT(20, "买入", "买入", 10, 1)] }]]), { symbol: "600519" });
  assert.equal(paged.eps.thisYear.reports, 2);
  const none = await run("stock_consensus", fakeHttp([["/stock/get?secid=1.600519", rawQuote()], ["reportapi.eastmoney.com/report/list", { hits: 0, TotalPage: 0, data: [] }]]), { symbol: "600519" });
  assert.equal(none.covered, false);
});

const HOLDER_RESEARCH = {
  sdgd: [
    ...Array.from({ length: 10 }, (_, i) => ({ END_DATE: "2026-09-30 00:00:00", HOLDER_RANK: i + 1, HOLDER_NAME: `股东${i + 1}`, HOLD_NUM: 681282935 - i * 1e7, HOLD_NUM_RATIO: 54.5 - i, HOLD_NUM_CHANGE: i ? "-1000000" : "不变", CHANGE_RATIO: i ? -1.5 : null })),
    { END_DATE: "2026-06-30 00:00:00", HOLDER_RANK: 1, HOLDER_NAME: "旧股东", HOLD_NUM: 1, HOLD_NUM_RATIO: 1, HOLD_NUM_CHANGE: "不变", CHANGE_RATIO: null },
  ],
  sjkzr: [{ HOLDER_NAME: "贵州省国资委", HOLD_RATIO: null }],
  jgcc: [
    { REPORT_DATE: "2026-09-30 00:00:00", ORG_TYPE: "00", TOTAL_ORG_NUM: 1169, TOTAL_SHARES_RATIO: 70.87 },
    { REPORT_DATE: "2026-09-30 00:00:00", ORG_TYPE: "01", TOTAL_ORG_NUM: 1146, TOTAL_SHARES_RATIO: 3.82 },
  ],
  jjcg: [{ REPORT_DATE: "2026-09-30 00:00:00", HOLDER_NAME: "基金A" }, { REPORT_DATE: "2026-09-30 00:00:00", HOLDER_NAME: "基金B" }, { REPORT_DATE: "2026-06-30 00:00:00", HOLDER_NAME: "基金C" }],
};
const INSIDER = [
  { NOTICE_DATE: stamp(ago(30)), HOLDER_NAME: "大股东", DIRECTION: "增持", CHANGE_NUM: 127.42, TRADE_AVERAGE_PRICE: 1443, AFTER_CHANGE_RATE: 0.1 },
  { NOTICE_DATE: stamp(ago(60)), HOLDER_NAME: "二股东", DIRECTION: "减持", CHANGE_NUM: -50, TRADE_AVERAGE_PRICE: 1500, AFTER_CHANGE_RATE: 0.05 },
  { NOTICE_DATE: stamp(ago(400)), HOLDER_NAME: "三股东", DIRECTION: "减持", CHANGE_NUM: -999 },
];
const ownershipRoutes = () => [
  ["ShareholderResearch/PageAjax", HOLDER_RESEARCH],
  ["RPT_HOLDERNUM_DET", { success: true, result: { data: [{ END_DATE: stamp("2026-09-30"), HOLDER_NUM: 278364, HOLDER_NUM_RATIO: -6.09 }, { END_DATE: stamp("2026-06-30"), HOLDER_NUM: 296404, HOLDER_NUM_RATIO: 21.9 }] } }],
  ["RPT_CSDC_LIST", { success: true, result: { data: [{ TRADE_DATE: stamp(ago(2)), PLEDGE_RATIO: 0.15 }] } }],
  ["RPT_SHARE_HOLDER_INCREASE", { success: true, result: { data: INSIDER } }],
  ["RPT_LIFT_STAGE", { success: true, result: { data: [{ FREE_DATE: stamp(ahead(30)), CURRENT_FREE_SHARES: 1793.77, FREE_SHARES_TYPE: "定向增发机构配售股份" }, { FREE_DATE: stamp(ahead(400)), CURRENT_FREE_SHARES: 9000, FREE_SHARES_TYPE: "首发原股东限售股份" }] } }],
  ["RPTA_WEB_RZRQ_GGMX", { success: true, result: { data: [150, 148, 146, 143, 140].map((value, i) => ({ DATE: stamp(ago(i)), RZYE: value * E8 })) } }],
];

test("股东与筹码：户数、十大股东、机构类型、质押、增减持、解禁与融资", async () => {
  const result = await run("stock_ownership", fakeHttp([["/stock/get?secid=1.600519", rawQuote()], ...ownershipRoutes()]), { symbol: "600519" });
  assert.deepEqual(result.holderCount, { latest: { date: "2026-09-30", count: 278364, changePct: -6.09 }, changePct: -6.09, series: [{ date: "2026-09-30", count: 278364, changePct: -6.09 }, { date: "2026-06-30", count: 296404, changePct: 21.9 }] });
  assert.equal(result.topHolders.length, 10);
  assert.deepEqual(result.topHolders[1], { rank: 2, name: "股东2", type: "", holdPct: 53.5, holdWanShares: 67128.29, changeText: "-1000000", changeRatioPct: -1.5 });
  assert.deepEqual(result.controller, { name: "贵州省国资委", holdPct: null });
  assert.deepEqual(result.institutions.map((row) => [row.typeName, row.count, row.holdPct]), [["机构合计", 1169, 70.87], ["基金", 1146, 3.82]]);
  assert.equal(result.fundHolders, 2);
  assert.equal(result.pledgeRatioPct, 0.15);
  // 增持一百二十七万股，减持五十万股，四百天前的那次不在近一年内
  assert.deepEqual([result.insider.buys, result.insider.sells, result.insider.netChangeWanShares, result.insider.netBuying, result.insider.recent.length], [1, 1, 77.42, true, 2]);
  // 1793.77 万股占 12.5 亿股流通盘的 1.43%
  assert.equal(result.unlocks.next[0].floatPct, 1.43);
  assert.equal(result.unlocks.ratio6mPct, 1.43);
  assert.deepEqual(result.margin, { balance: 150, changePct: 7.14, from: ago(4), to: ago(0) });
});

test("股东与筹码：近一年没有增减持时净买入是未知，融资余额取不到时如实说明", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=1.600519", rawQuote()],
    ...ownershipRoutes().map(([match, value]) => (match === "RPT_SHARE_HOLDER_INCREASE" ? [match, { success: true, result: { data: [] } }] : match === "RPTA_WEB_RZRQ_GGMX" ? [match, { success: false, message: "返回数据为空" }] : [match, value])),
  ]);
  const result = await run("stock_ownership", http, { symbol: "600519" });
  assert.equal(result.insider.netBuying, null);
  assert.equal(result.insider.netChangeWanShares, null);
  assert.equal(result.margin, null);
  assert.ok(result.notes.some((note) => /没有取到融资融券/.test(note)));
  assert.ok(result.notes.some((note) => /没有重要股东增减持/.test(note)));
  // 增持减持刚好抵消时净买入是零，不算净增持
  const flat = await run(
    "stock_ownership",
    fakeHttp([
      ["/stock/get?secid=1.600519", rawQuote()],
      ...ownershipRoutes().map(([match, value]) => (match === "RPT_SHARE_HOLDER_INCREASE" ? [match, { success: true, result: { data: INSIDER.slice(0, 2).map((row) => ({ ...row, CHANGE_NUM: row.DIRECTION === "增持" ? 50 : -50 })) } }] : [match, value])),
    ]),
    { symbol: "600519" },
  );
  assert.equal(flat.insider.netChangeWanShares, 0);
  assert.equal(flat.insider.netBuying, false);
  const netSell = await run(
    "stock_ownership",
    fakeHttp([
      ["/stock/get?secid=1.600519", rawQuote()],
      ...ownershipRoutes().map(([match, value]) => (match === "RPT_SHARE_HOLDER_INCREASE" ? [match, { success: true, result: { data: INSIDER.slice(0, 2).map((row) => ({ ...row, CHANGE_NUM: row.DIRECTION === "增持" ? 20 : -50 })) } }] : [match, value])),
    ]),
    { symbol: "600519" },
  );
  assert.equal(netSell.insider.netChangeWanShares, -30);
  assert.equal(netSell.insider.netBuying, false);
});

test("港股财报的可用日期：按期末月份延后，不在表里的月份按六十天", () => {
  assert.equal(hkAvailableDate("2026-03-31"), "2026-05-16");
  assert.equal(hkAvailableDate("2026-06-30"), "2026-09-01");
  assert.equal(hkAvailableDate("2026-09-30"), "2026-11-16");
  assert.equal(hkAvailableDate("2026-12-31"), "2027-04-01");
  assert.equal(hkAvailableDate("2026-01-31"), "2026-04-01");
  assert.equal(hkAvailableDate("2024-02-29"), "2024-04-29");
});

test("分红：近十二个月按除权除息日加总，已公告未除权的单列", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=1.600519", rawQuote()],
    ["RPT_SHAREBONUS_DET", { success: true, result: { data: [
      { REPORT_DATE: stamp("2026-09-30"), PRETAX_BONUS_RMB: 256, EX_DIVIDEND_DATE: stamp(ahead(10)), DIVIDENT_RATIO: 0.0166, BASIC_EPS: 51.53, IMPL_PLAN_PROFILE: "10派256.00元" },
      { REPORT_DATE: stamp("2025-12-31"), PRETAX_BONUS_RMB: 276.24, EX_DIVIDEND_DATE: stamp(ago(100)), DIVIDENT_RATIO: 0.02, BASIC_EPS: 65.66, IMPL_PLAN_PROFILE: "10派276.24元" },
      { REPORT_DATE: stamp("2025-12-31"), PRETAX_BONUS_RMB: 243.57, EX_DIVIDEND_DATE: stamp(ago(470)), DIVIDENT_RATIO: 0.02, BASIC_EPS: 65.66, IMPL_PLAN_PROFILE: "10派243.57元" },
    ] } }],
  ]);
  const result = await run("stock_dividends", http, { symbol: "600519" });
  assert.deepEqual(result.dpsPerShare, { trailing12m: 27.624, announcedPending: 25.6, latestFiscalYear: { year: "2026", dps: 25.6, payoutPct: 49.68 } });
  assert.deepEqual(result.yieldPct, { trailing12m: 1.79, withPending: 3.45 });
  assert.deepEqual(result.history, [{ year: "2026", dps: 25.6, exDates: [ahead(10)], payoutPct: 49.68, yieldPct: 1.66 }, { year: "2025", dps: 51.981, exDates: [ago(470), ago(100)], payoutPct: 79.17, yieldPct: 4 }]);
  const foreign = await run("stock_dividends", fakeHttp([["/stock/get?secid=116.00700", hkQuote()], ["RPT_HKF10_FN_MAININDICATOR", { success: true, result: { data: HK_ROWS } }]]), { symbol: "00700" });
  assert.equal(foreign.currency, "HKD");
  assert.deepEqual([foreign.dpsPerShare.latest, foreign.dpsPerShare.average3y, foreign.yieldPct.latest], [4.2, 4.2, 1.21]);
});

const NEWSP = (items) => `jQuery(${JSON.stringify({ hitsTotal: 12, result: { cmsArticleWebOld: items } })});`;
const NEWS_ITEM = { date: "2026-12-11 09:00:00", title: "<em>贵州茅台</em>收到问询函", content: "公司公告收到交易所<em>问询函</em>。", mediaName: "证券时报", url: "https://finance.eastmoney.com/a/1.html" };

test("新闻：去掉高亮标签，列出公告与风险词命中；港股美股没有公告", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=1.600519", rawQuote()],
    ["search-api-web.eastmoney.com/search/jsonp", NEWSP([NEWS_ITEM, { date: "2026-12-10 09:00:00", title: "茅台批价企稳", content: "今日批价。", mediaName: "财闻", url: "https://finance.eastmoney.com/a/2.html" }])],
    ["np-anotice-stock.eastmoney.com", { data: { list: [{ notice_date: "2026-12-12 00:00:00", title: "贵州茅台:关于回购股份的公告", art_code: "AN1", columns: [{ column_name: "回购" }] }, { notice_date: "2026-12-11 00:00:00", title: "贵州茅台:关于终止某事项的公告", art_code: "AN2", columns: [] }] } }],
    ["RPT_PUBLIC_OP_NEWPREDICT", { success: true, result: { data: [{ NOTICE_DATE: stamp(ago(20)), REPORT_DATE: stamp("2026-12-31"), PREDICT_TYPE: "略增", PREDICT_FINANCE: "净利润", ADD_AMP_LOWER: 5, ADD_AMP_UPPER: 8, PREDICT_CONTENT: "预计净利润增长。" }] } }],
    ["RPT_FCI_PERFORMANCEE", { success: false, message: "返回数据为空" }],
  ]);
  const result = await run("stock_news", http, { symbol: "600519", limit: 5 });
  assert.equal(result.news.items[0].title, "贵州茅台收到问询函");
  assert.equal(result.news.items[0].snippet, "公司公告收到交易所问询函。");
  assert.equal(result.news.totalHits, 12);
  assert.equal(result.announcements[0].url, "https://data.eastmoney.com/notices/detail/600519/AN1.html");
  assert.equal(result.forecasts[0].type, "略增");
  assert.deepEqual(result.express, []);
  assert.deepEqual(
    result.riskHits.map((hit) => hit.keyword).sort(),
    ["终止", "问询"],
  );
  const overseas = await run("stock_news", fakeHttp([["searchapi", SUGGEST([usStock])], ["/stock/get?secid=105.AAPL", rawQuote({ f57: "AAPL", f58: "苹果", f59: 3, f198: "" })], ["search-api-web.eastmoney.com/search/jsonp", NEWSP([{ date: "2026-12-11 09:00:00", title: "苹果发布新品", content: "新品。", mediaName: "x", url: "https://x/1" }])]]), { symbol: "AAPL" });
  assert.equal(overseas.market, "US");
  assert.equal(overseas.announcements, undefined);
  assert.deepEqual(overseas.riskHits, []);
});

// ---------- 市场与同业 ----------
const INDEX_ROW = (code, market, name, close, change, amount, up, down, flat) => ({ f12: code, f13: market, f14: name, f2: close, f3: change, f4: -23.61, f6: amount, ...(up === undefined ? {} : { f104: up, f105: down, f106: flat }) });
const SH = INDEX_ROW("000001", 1, "上证指数", 3629.1, -0.65, 851878483470.5, 1293, 989, 76);
const SZ = INDEX_ROW("399001", 0, "深证成指", 10684.36, -1.03, 862335000000, 1579, 1263, 97);
const ulistRoute = (url) => {
  if (url.includes("100.DJIA")) return { rc: 0, data: { diff: [INDEX_ROW("DJIA", 100, "道琼斯", 48993.88, -0.31, null), INDEX_ROW("SPX", 100, "标普500", 7066.17, 0.28, null), INDEX_ROW("NDX", 100, "纳斯达克", 23587.96, 1.09, null)] } };
  if (url.includes("100.HSI")) return { rc: 0, data: { diff: [INDEX_ROW("HSI", 100, "恒生指数", 22227.41, -0.88, 214300000000), INDEX_ROW("HSTECH", 124, "恒生科技指数", 3560.25, 0.31, 73953000000)] } };
  return { rc: 0, data: { diff: [SH, SZ, INDEX_ROW("000300", 1, "沪深300", 3989.75, -0.68, 469912000000)] } };
};
const board = (code, name, change, up, down) => ({ f12: code, f14: name, f3: change, f104: up, f105: down, f128: "领涨股", f140: "300001" });
const gainers = { rc: 0, data: { total: 60, diff: [board("BK1510", "其他养殖", 8.46, 3, 0), board("BK1300", "院线", 5.14, 4, 0), board("BK1562", "人工景区", 4.76, 5, 0), board("BK1459", "清洁小家电", 4.73, 9, 0), board("BK1306", "蓄电池及其他电池", 4.64, 7, 2)] } };
const losers = { rc: 0, data: { total: 60, diff: [board("BK1616", "白银", -5.57, 0, 3), board("BK1329", "集成电路制造", -4.87, 0, 8)] } };
const sectorRoute = (order, data) => (url) => url.includes("clist/get") && url.includes("m:90+t:2") && url.includes(`po=${order}`) ? data : undefined;

test("市场概览：三个市场的指数，A 股的涨跌家数、成交额与行业榜单", async () => {
  const http = fakeHttp([["ulist.np/get", ulistRoute], [(url) => sectorRoute(1, gainers)(url) !== undefined, gainers], [(url) => sectorRoute(0, losers)(url) !== undefined, losers]]);
  const result = await run("stock_market", http, {});
  assert.deepEqual(Object.keys(result), ["CN", "HK", "US"]);
  assert.equal(result.CN.indexes[0].close, 3629.1);
  assert.deepEqual(result.CN.breadth, { up: 2872, down: 2252, flat: 173, upSharePct: 54.2 });
  assert.equal(result.CN.turnover, 17142.13);
  assert.equal(result.CN.sectors.gainers[0].name, "其他养殖");
  assert.equal(result.CN.sectors.losers[1].name, "集成电路制造");
  assert.equal(result.HK.indexes[0].amount, 2143);
  assert.equal(result.US.indexes[1].changePct, 0.28);
  assert.equal(result.HK.breadth, null);
  assert.equal(result.US.sectors, null);
  const only = await run("stock_market", fakeHttp([["ulist.np/get", ulistRoute]]), { market: "US" });
  assert.deepEqual(Object.keys(only), ["US"]);
  await assert.rejects(run("stock_market", fakeHttp([]), { market: "JP" }), /market 取 CN、HK 或 US/);
  // 非交易时段指数接口不返回涨跌家数：涨跌家数是空，成交额照常
  const quiet = await run("stock_market", fakeHttp([["ulist.np/get", { rc: 0, data: { diff: [INDEX_ROW("000001", 1, "上证指数", 3629.1, -0.65, 851878483470.5), INDEX_ROW("399001", 0, "深证成指", 10684.36, -1.03, 862335000000)] } }], [(url) => sectorRoute(1, gainers)(url) !== undefined, gainers], [(url) => sectorRoute(0, losers)(url) !== undefined, losers]]), { market: "CN" });
  assert.equal(quiet.CN.breadth, null);
  assert.equal(quiet.CN.turnover, 17142.13);
});

test("同业对比：按市值排序，中位数只算正估值，给出本股相对位置", async () => {
  const http = fakeHttp([
    ["/stock/get?secid=1.600519", rawQuote()],
    [(url) => url.includes("clist/get") && url.includes("b:BK1277"), { rc: 0, data: { total: 3, diff: [{ f12: "000858", f13: 0, f14: "五粮液", f2: 77.61, f3: -2.06, f8: 1.17, f23: 2.54, f115: 24.72, f20: 301251597268 }, { f12: "600519", f13: 1, f14: "贵州茅台", f2: 1542, f3: 1.08, f8: 0.4, f23: 8.06, f115: 23.46, f20: 1927625828742 }, { f12: "002304", f13: 0, f14: "洋河股份", f2: 38.55, f3: -0.82, f8: 1.15, f23: 1.25, f115: -5, f20: 58073000000 }] } }],
  ]);
  const result = await run("stock_peers", http, { symbol: "600519" });
  assert.deepEqual(result.peers.map((peer) => [peer.code, peer.secid, peer.peTtm, peer.marketCap]), [["600519", "1.600519", 23.46, 19276.26], ["000858", "0.000858", 24.72, 3012.52], ["002304", "0.002304", null, 580.73]]);
  assert.equal(result.rankByMarketCap, 1);
  assert.equal(result.peerMedian.peTtm, 24.09);
  assert.equal(result.relative.peVsPeerMedian, 0.97);
  // 本股的市净率用快照里按最新每股净资产算的 7.11，不用列表里的 8.06；其余公司用列表里的值
  assert.deepEqual(result.peers.map((peer) => [peer.code, peer.pb]), [["600519", 7.11], ["000858", 2.54], ["002304", 1.25]]);
  assert.equal(result.peerMedian.pb, 2.54);
  assert.equal(result.relative.pbVsPeerMedian, 2.8);
  assert.equal(result.industry, "白酒Ⅱ");
  assert.equal((await run("stock_peers", http, { symbol: "600519", limit: 5 })).peers.length, 3);
});

// ---------- 研究底稿 ----------
const snapshotRoutes = (extra = []) => [
  ...cnFinancialRoutes().filter(([match]) => match !== "/stock/get?secid="),
  [isKline("1.600519", 0), klineOf(dailyBars(400))],
  [isKline("1.600519", 2), klineOf(dailyBars(400))],
  [isKline("1.000300", 2), klineOf(dailyBars(400, () => 4000))],
  ["/stock/get?secid=1.600519", rawQuote()],
  ["RPT_VALUEANALYSIS_DET", { success: true, result: { data: [...valueRows()].reverse() } }],
  ["reportapi.eastmoney.com/report/list", { hits: 2, TotalPage: 1, currentYear: Number(todayUtc().slice(0, 4)), data: [REPORT(10, "买入", "买入"), REPORT(60, "买入", "买入")] }],
  ...ownershipRoutes(),
  ["RPT_SHAREBONUS_DET", { success: true, result: { data: [{ REPORT_DATE: stamp("2025-12-31"), PRETAX_BONUS_RMB: 276.24, EX_DIVIDEND_DATE: stamp(ago(100)), DIVIDENT_RATIO: 0.02, BASIC_EPS: 65.66 }] } }],
  ...extra,
];

test("研究底稿：一次取全并做系统初评；没取新闻时事件风险留空", async () => {
  const http = fakeHttp(snapshotRoutes());
  const result = await run("stock_snapshot", http, { symbol: "600519" });
  assert.equal(result.stock.name, "贵州茅台");
  assert.equal(result.stock.price, 1542);
  assert.equal(result.performance.last.close, 499);
  assert.equal(result.performance.relative.benchmark, "沪深300");
  assert.equal(result.financials.ttm.netProfit, 46);
  assert.equal(result.valuation.peTtm.current, 39.9);
  // 三百个交易日的数据同时落进三年、五年、十年窗口，分位价格按现价折算
  assert.deepEqual(result.valuation.peTtm.priceAt5y, { p20: 618.35, p50: 966.17, p80: 1313.98 });
  assert.equal(result.valuation.peTtm.priceAt3y, undefined);
  assert.equal(result.valuation.peTtm.windows["10y"].percentile, 99.7);
  assert.equal(result.consensus.covered, true);
  assert.equal(result.ownership.pledgeRatioPct, 0.15);
  assert.equal(result.dividends.yieldPct.trailing12m, 1.79);
  assert.equal(result.news, undefined);
  assert.equal(JSON.stringify(result).includes("_raw"), false);
  // 盈利五分；滚动增速不到一成得两分；现金含量零点九得四分；净现金五分；没有红旗五分；
  // 估值在三年窗口的最高位得一分；趋势五项都满足五分；户数集中加净增持五分；一致预期明年增长两成得四分；没取新闻事件风险留空
  assert.deepEqual(
    result.systemScores.map((item) => item.score),
    [5, 2, 4, 5, 5, 1, 5, 5, 4, null],
  );
  const byKey = Object.fromEntries(result.systemScores.map((item) => [item.key, item]));
  assert.match(byKey.eventRisk.reason, /withNews/);
  assert.match(byKey.catalyst.reason, /同比 20%/);
  assert.match(byKey.valuation.reason, /99\.7% 分位/);
  assert.match(byKey.growth.reason, /取平均 4.5%/);
  // 九个维度的加权得分合计三百五十六，满分是九十六乘五
  assert.equal(result.systemTotal, 74.2);
  assert.equal(result.systemGrade.grade, "B");
  const withNews = await run(
    "stock_snapshot",
    fakeHttp(
      snapshotRoutes([
        ["search-api-web.eastmoney.com/search/jsonp", NEWSP([NEWS_ITEM])],
        ["np-anotice-stock.eastmoney.com", { data: { list: [] } }],
        ["RPT_PUBLIC_OP_NEWPREDICT", { success: false, message: "返回数据为空" }],
        ["RPT_FCI_PERFORMANCEE", { success: false, message: "返回数据为空" }],
      ]),
    ),
    { symbol: "600519", withNews: true },
  );
  assert.equal(withNews.systemScores.find((item) => item.key === "eventRisk").score, 4);
  assert.equal(withNews.news.riskHits.length, 1);
});

test("研究底稿：某一块取不到时照常返回，并在那一块写明原因", async () => {
  const routes = snapshotRoutes().filter(([match]) => match !== "RPT_VALUEANALYSIS_DET");
  const result = await run("stock_snapshot", fakeHttp(routes), { symbol: "600519" });
  assert.match(result.valuation.unavailable, /没有为这个地址准备响应/);
  assert.equal(result.systemScores.find((item) => item.key === "valuation").score, null);
  const hk = await run(
    "stock_snapshot",
    fakeHttp([["/stock/get?secid=116.00700", hkQuote()], ["RPT_HKF10_FN_MAININDICATOR", { success: true, result: { data: HK_ROWS } }], [isKline("116.00700", 0), klineOf(dailyBars(300, () => 347.2))], [isKline("116.00700", 2), klineOf(dailyBars(300, () => 347.2))], [isKline("100.HSI", 2), klineOf(dailyBars(300, () => 22000))]]),
    { symbol: "00700" },
  );
  assert.equal(hk.stock.market, "HK");
  const byKey = Object.fromEntries(hk.systemScores.map((item) => [item.key, item]));
  assert.equal(byKey.cashQuality.score, 4);
  assert.equal(byKey.ownership.score, null);
  assert.equal(byKey.catalyst.score, null);
  assert.equal(byKey.eventRisk.score, null);
  assert.equal(hk.consensus, undefined);
});

test("研究底稿只接受个股，指数交给单项工具", async () => {
  await assert.rejects(run("stock_snapshot", fakeHttp([noQuote("0.009988"), ["searchapi", SUGGEST([fund])]]), { symbol: "009988" }), /没有找到可分析/);
  // 指数的名称里不一定带「指数」二字，也没有股本和市值
  await assert.rejects(run("stock_snapshot", fakeHttp([["/stock/get?secid=1.000300", rawQuote({ f57: "000300", f58: "沪深300", f43: 398975, f84: "-", f116: "-" })]]), { symbol: "1.000300" }), /沪深300 是指数/);
  await assert.rejects(run("stock_snapshot", fakeHttp([["/stock/get?secid=1.000688", rawQuote({ f57: "000688", f58: "科创50", f43: 134797, f84: "-", f116: "-" })]]), { symbol: "1.000688" }), /科创50 是指数/);
  await assert.rejects(
    run(
      "stock_snapshot",
      fakeHttp([noQuote("0.000300"), ["searchapi", SUGGEST([{ Code: "000300", Name: "沪深300", Classify: "Index", MktNum: "1", QuoteID: "1.000300", SecurityTypeName: "指数" }])]]),
      { symbol: "000300" },
    ),
    /沪深300 是指数/,
  );
});

// ---------- 模型、评分卡、仓位 ----------
test("估值模型工具：算得对、报得清", async () => {
  const http = fakeHttp([]);
  const dcf = await run("stock_valuation_model", http, { model: "dcf", price: 100, baseCashFlow: 100, stages: [{ years: 10, growth: 0 }], discountRate: 10, terminalGrowth: 0, netCash: 0, shares: 10 });
  assert.equal(dcf.perShare, 100);
  assert.equal(dcf.marginOfSafetyPct, 0);
  assert.equal(dcf.sensitivity.values[1][1], 100);
  assert.ok(dcf.sensitivity.values.flat().every((value) => typeof value === "number"));
  const reverse = await run("stock_valuation_model", http, { model: "reverse_dcf", price: 100, shares: 10, baseCashFlow: 100, years: 10, discountRate: 10, terminalGrowth: 0 });
  assert.equal(reverse.impliedGrowthPct, 0);
  const multiple = await run("stock_valuation_model", http, { model: "multiple", price: 80, eps: 10, pe: { bear: 8, base: 10, bull: 12 } });
  assert.deepEqual(multiple.pe.values, { bear: { value: 80, upsidePct: 0 }, base: { value: 100, upsidePct: 25 }, bull: { value: 120, upsidePct: 50 } });
  const pbRoe = await run("stock_valuation_model", http, { model: "pb_roe", roe: 20, requiredReturn: 10, growth: 5, currentPb: 2 });
  assert.equal(pbRoe.justifiedPb, 3);
  assert.equal(pbRoe.marginOfSafetyPct, 33.3);
  const ddm = await run("stock_valuation_model", http, { model: "ddm", price: 40, dps: 5, stages: [{ years: 10, growth: 0 }], discountRate: 10, terminalGrowth: 0 });
  assert.equal(ddm.perShare, 50);
  assert.equal(ddm.marginOfSafetyPct, 20);
  assert.equal((await run("stock_valuation_model", http, { model: "implied_return", price: 50, dps: 5, stages: [{ years: 10, growth: 0 }], terminalGrowth: 0 })).annualReturnPct, 10);
  assert.equal((await run("stock_valuation_model", http, { model: "scenarios", price: 100, scenarios: [{ name: "a", target: 110, prob: 100 }, { name: "b", target: 90, prob: 0 }] })).expectedReturnPct, 10);
  assert.match((await run("stock_valuation_model", http, { model: "dcf", baseCashFlow: -1 })).error, /必须大于 0/);
  assert.match((await run("stock_valuation_model", http, { model: "black_scholes" })).error, /没有名为 black_scholes/);
});

const KEYS = ["profitability", "growth", "cashQuality", "solvency", "accounting", "valuation", "trend", "ownership", "catalyst", "eventRisk"];

test("评分卡工具与仓位工具", async () => {
  const http = fakeHttp([]);
  const scores = KEYS.map((key) => ({ key, score: 4, reason: "测试用理由" }));
  const card = await run("stock_scorecard", http, { scores, price: 100, fairValue: 130 });
  assert.equal(card.total, 80);
  assert.equal(card.grade.grade, "A");
  assert.equal(card.marginOfSafetyPct, 23.1);
  assert.equal(card.decisionGuide.length, 4);
  assert.match(card.dimensions, /profitability（盈利能力，权重 15）/);
  assert.equal(card.error, undefined);
  assert.match((await run("stock_scorecard", http, { scores: scores.slice(0, 3) })).error, /还没有评分/);
  const plan = await run("stock_position_plan", http, { accountSize: 1_000_000, price: 100, stop: 90, market: "US" });
  assert.equal(plan.shares, 1000);
  assert.equal(plan.tranches.length, 3);
  assert.equal(plan.error, undefined);
  const wavy = (i) => 100 + i + (i % 2) * 2;
  const planHttp = fakeHttp([["/stock/get?secid=1.600519", rawQuote()], [isKline("1.600519", 0), klineOf(dailyBars(300, wavy))], [isKline("1.600519", 2), klineOf(dailyBars(300, wavy))]]);
  const withSymbol = await run("stock_position_plan", planHttp, { accountSize: 1_000_000, stop: 1380, symbol: "600519" });
  // 现价 1542 买入、1380 证伪，一股亏 162 元，一万块的风险预算买不到一手
  assert.equal(withSymbol.limitByRisk, 61);
  assert.equal(withSymbol.shares, 0);
  assert.equal(withSymbol.board, "主板");
  assert.ok(withSymbol.warnings.some((text) => /不足主板每手 100 股/.test(text)));
  // 日波动率取自历史行情：给了标的就会去取 K 线
  assert.ok(planHttp.calls.some((url) => url.includes("/stock/kline/get?")));
  assert.equal(withSymbol.warnings.some((text) => /日波动率/.test(text)), false);
  const tight = await run("stock_position_plan", planHttp, { accountSize: 1_000_000, stop: 1535, symbol: "600519" });
  assert.equal(tight.stopDistancePct, 0.5);
  assert.ok(tight.warnings.some((text) => /不到日波动率 .* 的 1.5 倍/.test(text)));
  assert.match((await run("stock_position_plan", http, { accountSize: 0 })).error, /总资产/);
});
