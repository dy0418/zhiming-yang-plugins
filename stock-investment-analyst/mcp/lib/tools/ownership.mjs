// 股东与筹码、分红回报。A 股有结构化的股东数据；港股美股只有分红可取。
import { datacenterWeb, flt, holderResearch } from "../em.mjs";
import { cnCode, cnSecucode } from "../identity.mjs";
import { daysBetween, num, round, todayUtc } from "../format.mjs";
import { hkFinancials, usFinancials } from "./financials.mjs";
import { getQuote, requireMarket, resolveTarget } from "./shared.mjs";

const dateOnly = (value) => String(value ?? "").slice(0, 10);
const tidy = (value) => String(value ?? "").replace(/\s+/g, "");

/** A 股的股东与筹码：股东户数、十大股东、实控人、机构持股、质押、重要股东增减持、解禁、融资余额。 */
export async function cnOwnership(ctx, target) {
  const secu = cnSecucode(target.secid);
  const web = (reportName, options) => datacenterWeb(ctx.http, reportName, { ttlMs: 1_800_000, ...options });
  const [research, holderRows, pledge, insider, lift, margin] = await Promise.all([
    holderResearch(ctx.http, cnCode(target.secid)),
    web("RPT_HOLDERNUM_DET", { filter: flt(`(SECUCODE="${secu}")`), pageSize: 8, sortColumns: "END_DATE" }),
    web("RPT_CSDC_LIST", { columns: "TRADE_DATE,PLEDGE_RATIO", filter: flt(`(SECURITY_CODE="${target.code}")`), pageSize: 1, sortColumns: "TRADE_DATE" }),
    web("RPT_SHARE_HOLDER_INCREASE", { columns: "NOTICE_DATE,HOLDER_NAME,DIRECTION,CHANGE_NUM,TRADE_AVERAGE_PRICE,AFTER_CHANGE_RATE", filter: flt(`(SECURITY_CODE="${target.code}")`), pageSize: 20, sortColumns: "NOTICE_DATE" }),
    web("RPT_LIFT_STAGE", { columns: "FREE_DATE,CURRENT_FREE_SHARES,FREE_SHARES_TYPE,LIFT_MARKET_CAP", filter: flt(`(SECURITY_CODE="${target.code}")`), pageSize: 12, sortColumns: "FREE_DATE" }),
    web("RPTA_WEB_RZRQ_GGMX", { columns: "DATE,RZYE,RZMRE,RZJME", filter: flt(`(SECUCODE="${secu}")`), pageSize: 30, sortColumns: "DATE" }),
  ]);
  const current = await getQuote(ctx, target);
  const today = todayUtc();
  const notes = [];

  const holderCount = holderRows.rows
    .map((row) => ({ date: dateOnly(row.END_DATE), count: num(row.HOLDER_NUM), changePct: round(row.HOLDER_NUM_RATIO) }))
    .filter((row) => row.count !== null);
  if (!holderCount.length) notes.push("没有取到股东户数");

  const latestTop = research.sdgd?.[0]?.END_DATE;
  const topHolders = (Array.isArray(research.sdgd) ? research.sdgd : [])
    .filter((row) => !latestTop || row.END_DATE === latestTop)
    .sort((a, b) => (num(a.HOLDER_RANK) ?? 99) - (num(b.HOLDER_RANK) ?? 99))
    .map((row) => ({ rank: num(row.HOLDER_RANK), name: tidy(row.HOLDER_NAME), type: String(row.HOLDER_TYPE ?? ""),
      holdPct: round(row.HOLD_NUM_RATIO),
      holdWanShares: round(num(row.HOLD_NUM) === null ? null : row.HOLD_NUM / 1e4),
      changeText: typeof row.HOLD_NUM_CHANGE === "string" ? String(row.HOLD_NUM_CHANGE) : null,
      changeRatioPct: num(row.CHANGE_RATIO) === null ? null : round(row.CHANGE_RATIO),
    }));
  const controllerName = tidy(research.sjkzr?.[0]?.HOLDER_NAME);
  const controller = controllerName ? { name: controllerName, holdPct: num(research.sjkzr[0].HOLD_RATIO) === null ? null : round(research.sjkzr[0].HOLD_RATIO) } : null;
  // 机构持股按类型分行：00 是合计，01 是基金，其余类型代码是数据源的口径
  const institutions = (Array.isArray(research.jgcc) ? research.jgcc : []).slice(0, 5).map((row) => ({
    date: dateOnly(row.REPORT_DATE),
    type: String(row.ORG_TYPE ?? ""),
    typeName: { "00": "机构合计", "01": "基金" }[String(row.ORG_TYPE ?? "")] ?? null,
    count: num(row.TOTAL_ORG_NUM),
    holdPct: round(row.TOTAL_SHARES_RATIO),
  }));
  const latestFundDate = research.jjcg?.[0]?.REPORT_DATE;
  const fundHolders = Array.isArray(research.jjcg) ? research.jjcg.filter((row) => !latestFundDate || row.REPORT_DATE === latestFundDate).length : null;

  const pledgeRow = pledge.rows[0];
  const pledgeRatioPct = pledgeRow ? round(pledgeRow.PLEDGE_RATIO) : null;

  const changes = insider.rows
    .filter((row) => daysBetween(dateOnly(row.NOTICE_DATE), today) <= 365)
    .map((row) => ({ date: dateOnly(row.NOTICE_DATE), holder: tidy(row.HOLDER_NAME), direction: String(row.DIRECTION ?? ""), changeWanShares: num(row.CHANGE_NUM), price: num(row.TRADE_AVERAGE_PRICE), afterPct: num(row.AFTER_CHANGE_RATE) === null ? null : round(row.AFTER_CHANGE_RATE, 4) }));
  const signed = changes.filter((row) => row.changeWanShares !== null).map((row) => (row.direction === "减持" ? -Math.abs(row.changeWanShares) : Math.abs(row.changeWanShares)));
  const netChangeWan = signed.length ? round(signed.reduce((sum, value) => sum + value, 0)) : null;
  const insiderNetBuying = netChangeWan === null ? null : netChangeWan !== 0 ? netChangeWan > 0 : false;
  if (!changes.length) notes.push("近一年没有重要股东增减持的记录");

  const floatShares = current.floatShares;
  const unlocks = lift.rows
    .filter((row) => dateOnly(row.FREE_DATE) >= today)
    .slice(0, 6)
    .map((row) => ({ date: dateOnly(row.FREE_DATE), wanShares: round(row.CURRENT_FREE_SHARES), type: String(row.FREE_SHARES_TYPE ?? ""), floatPct: floatShares > 0 && num(row.CURRENT_FREE_SHARES) !== null ? round(((row.CURRENT_FREE_SHARES * 1e4) / floatShares) * 100, 2) : null }));
  const upcoming6m = unlocks.filter((row) => daysBetween(today, row.date) <= 183 && row.floatPct !== null);

  const balances = margin.rows.map((row) => ({ date: dateOnly(row.DATE), balance: num(row.RZYE) })).filter((row) => row.balance !== null);
  const marginOut = balances.length >= 2 ? { balance: round(balances[0].balance / 1e8), changePct: round(((balances[0].balance / balances[balances.length - 1].balance) - 1) * 100), from: balances[balances.length - 1].date, to: balances[0].date } : null;
  if (!marginOut) notes.push("没有取到融资融券数据，可能不是两融标的");

  return {
    secid: target.secid,
    name: current.name,
    market: "CN",
    asOf: today,
    holderCount: { latest: holderCount[0] ?? null, changePct: holderCount[0]?.changePct ?? null, series: holderCount.slice(0, 8) },
    topHolders,
    controller,
    institutions,
    fundHolders,
    pledgeRatioPct,
    insider: { window: "近一年", buys: changes.filter((row) => row.direction === "增持").length, sells: changes.filter((row) => row.direction === "减持").length, netChangeWanShares: netChangeWan, netBuying: insiderNetBuying, recent: changes.slice(0, 8) },
    unlocks: { next: unlocks, ratio6mPct: floatShares > 0 ? round(upcoming6m.reduce((sum, row) => sum + row.floatPct, 0)) : null },
    margin: marginOut,
    notes: [...notes, "股东户数与十大股东来自定期报告，有滞后；增减持数据来自公告；融资余额单位是亿元"],
  };
}

/** A 股分红：按财年汇总每股派息，再按除权除息日算近十二个月的股息率。 */
export async function cnDividends(ctx, target) {
  const { rows } = await datacenterWeb(
    ctx.http,
    "RPT_SHAREBONUS_DET",
    { columns: "REPORT_DATE,PRETAX_BONUS_RMB,IMPL_PLAN_PROFILE,EX_DIVIDEND_DATE,DIVIDENT_RATIO,BASIC_EPS,ASSIGN_PROGRESS", filter: flt(`(SECUCODE="${cnSecucode(target.secid)}")`), pageSize: 40, sortColumns: "REPORT_DATE", ttlMs: 1_800_000 },
  );
  const current = await getQuote(ctx, target);
  const today = todayUtc();
  const price = current.price;
  const perShare = (row) => {
    const value = num(row.PRETAX_BONUS_RMB);
    return value === null ? null : value / 10;
  };
  const byYear = new Map();
  for (const row of rows) {
    const year = dateOnly(row.REPORT_DATE).slice(0, 4);
    if (!byYear.has(year)) byYear.set(year, { year, dps: 0, plans: [], exDates: [], eps: num(row.BASIC_EPS), yieldSum: 0, seen: 0 });
    const entry = byYear.get(year);
    const dps = perShare(row);
    if (dps !== null) {
      entry.dps += dps;
      entry.seen += 1;
    }
    entry.yieldSum += num(row.DIVIDENT_RATIO) ?? 0;
    if (row.EX_DIVIDEND_DATE) entry.exDates.push(dateOnly(row.EX_DIVIDEND_DATE));
    if (row.IMPL_PLAN_PROFILE) entry.plans.push(String(row.IMPL_PLAN_PROFILE));
  }
  const history = [...byYear.values()]
    .filter((entry) => entry.seen)
    .slice(0, 8)
    .map((entry) => ({ year: entry.year, dps: round(entry.dps, 3), exDates: [...new Set(entry.exDates)].sort(), payoutPct: entry.eps > 0 ? round((entry.dps / entry.eps) * 100) : null, yieldPct: round(entry.yieldSum * 100) }));
  let trailing = 0;
  let pending = 0;
  let hasTrailing = false;
  for (const row of rows) {
    const dps = perShare(row);
    const exDate = dateOnly(row.EX_DIVIDEND_DATE);
    if (dps === null || !exDate || exDate < "1900-01-01") continue;
    const age = daysBetween(exDate, today);
    if (age >= 0 && age <= 365) {
      trailing += dps;
      hasTrailing = true;
    } else if (age < 0) pending += dps;
  }
  const latest = history.find((entry) => entry.dps > 0);
  return {
    secid: target.secid,
    name: current.name,
    market: "CN",
    asOf: today,
    price: round(price, current.decimals),
    dpsPerShare: { trailing12m: hasTrailing ? round(trailing, 3) : null, announcedPending: pending ? round(pending, 3) : null, latestFiscalYear: latest ? { year: latest.year, dps: latest.dps, payoutPct: latest.payoutPct } : null },
    yieldPct: { trailing12m: hasTrailing && price > 0 ? round((trailing / price) * 100) : null, withPending: hasTrailing && price > 0 ? round(((trailing + pending) / price) * 100) : null },
    history,
    notes: [
      "每股派息是税前口径，近十二个月按除权除息日落在此区间内的方案加总，已公告未除权的单列为 announcedPending",
      "A股现金红利按持股期限差别化征收个人所得税：持股 1 个月以内 20%，1 个月至 1 年 10%，超过 1 年免征，税后收益要按你的持有计划折算",
    ],
  };
}

/** 港股美股：分红只有年度每股股息可取，没有逐次除息数据。 */
async function foreignDividends(ctx, target, market) {
  const financials = market === "HK" ? await hkFinancials(ctx, target) : await usFinancials(ctx, target);
  const current = await getQuote(ctx, target);
  const price = current.price;
  const history = financials.annual
    .map((row) => ({ period: row.period, dps: row.dps === null ? null : round(row.dps, 3), payoutPct: row.payoutPct ?? null }))
    .slice(0, 8);
  const latest = history.find((row) => row.dps !== null && row.dps > 0);
  const average = history.filter((row) => row.dps !== null && row.dps > 0).slice(0, 3).map((row) => row.dps);
  return {
    secid: target.secid,
    name: current.name,
    market,
    asOf: todayUtc(),
    price: round(price, current.decimals),
    currency: financials.currency,
    dpsPerShare: { latest: latest?.dps ?? null, average3y: average.length ? round(average.reduce((sum, value) => sum + value, 0) / average.length, 3) : null },
    yieldPct: { latest: latest && price > 0 ? round((latest.dps / price) * 100) : null, note: "用最近一个有分红的财年每股股息除以现价，财报币种与交易币种不同时会有偏差" },
    history,
    notes: [market === "HK" ? "每股股息取自财务指标表，单位是报表币种" : "每股股息取自 SEC 申报的当年宣告股息，未分红的公司为空"],
  };
}

export default [
  {
    name: "stock_ownership",
    description: "A 股股东与筹码：股东户数变化、十大股东与变动、实际控制人、机构与基金持股家数、控股股东质押比例、近一年重要股东增减持、未来解禁安排与占比、融资余额变化。只支持 A 股。",
    inputSchema: { type: "object", properties: { symbol: { type: "string", description: "A 股代码或名称" } }, required: ["symbol"] },
    async run(ctx, { symbol }) {
      const target = await resolveTarget(ctx, symbol);
      requireMarket(target, ["CN"], "股东与筹码");
      return cnOwnership(ctx, target);
    },
  },
  {
    name: "stock_dividends",
    description: "个股分红：A 股给出每个财年的每股派息、派息率、除权除息日，近十二个月股息率与已公告未除权的股息；港股美股给出历年每股股息与股息率。做股利折现或看股东回报时用。",
    inputSchema: { type: "object", properties: { symbol: { type: "string", description: "股票代码或名称" } }, required: ["symbol"] },
    async run(ctx, { symbol }) {
      const target = await resolveTarget(ctx, symbol);
      requireMarket(target, ["CN", "HK", "US"], "分红数据");
      return target.market === "CN" ? cnDividends(ctx, target) : foreignDividends(ctx, target, target.market);
    },
  },
];
