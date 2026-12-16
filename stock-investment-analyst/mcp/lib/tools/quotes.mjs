// 标的搜索、行情快照、价格历史、市场概览、同业对比。这些是只读的数据工具，结论由技能层的分析流程来做。
import { ToolError } from "../errors.mjs";
import { clist, listQuotes, suggest } from "../em.mjs";
import { INDEXES, TIME_ZONE, aBoard, classify, indexName, limitPrices } from "../identity.mjs";
import { clamp, daysBetween, localTime, median, num, round, todayUtc, yi } from "../format.mjs";
import { priceStats, yearSummary } from "../quant/stats.mjs";
import { benchmarkHistory, getQuote, priceHistory, resolveTarget } from "./shared.mjs";

const CURRENCY = { CN: "CNY", HK: "HKD", US: "USD" };
const BENCHMARK_NAME = { CN: "沪深300", HK: "恒生指数", US: "标普500" };
const SYMBOL_SCHEMA = { type: "string", description: "股票代码或名称，例如 600519、00700、AAPL、贵州茅台、腾讯控股" };

/** 把数据源的快照整理成统一结构。数据源对没有的估值指标给 0，这里统一成 null。 */
export function presentQuote(snapshot, kind, market) {
  const positive = (value) => (num(value) > 0 ? round(value) : null);
  const board = market === "CN" && kind === "stock" ? aBoard(snapshot.code, snapshot.name) : null;
  const zone = TIME_ZONE[market];
  const quoteTime = localTime(snapshot.time, zone);
  const isCn = market === "CN";
  return {
    secid: snapshot.secid,
    code: snapshot.code,
    name: snapshot.name,
    kind,
    market,
    currency: CURRENCY[market],
    price: round(snapshot.price, snapshot.decimals),
    prevClose: round(snapshot.prevClose, snapshot.decimals),
    open: round(snapshot.open, snapshot.decimals),
    high: round(snapshot.high, snapshot.decimals),
    low: round(snapshot.low, snapshot.decimals),
    changePct: round(snapshot.changePct),
    amplitude: round(snapshot.amplitude),
    turnoverPct: round(snapshot.turnover),
    volumeShares: isCn && kind === "stock" ? round(snapshot.volume * 100) : snapshot.volume,
    amount: yi(snapshot.amount),
    marketCap: yi(snapshot.marketCap),
    floatMarketCap: yi(snapshot.floatMarketCap),
    totalShares: yi(snapshot.shares),
    // 只有 A 股个股的估值字段口径是确定的；指数和港股美股的对应字段不是市盈率，估值交给 stock_valuation 算。
    // 不给每股收益和净资产收益率：行情接口的这两个字段不是最新的，精确值在 stock_financials 里
    peTtm: isCn && kind === "stock" ? positive(snapshot.peTtm) : null,
    peStatic: isCn && kind === "stock" ? positive(snapshot.peStatic) : null,
    pb: isCn && kind === "stock" ? positive(snapshot.pb) : null,
    bps: isCn && kind === "stock" ? round(snapshot.bps) : null,
    limit: board ? { board: board.board, limitPct: board.limitPct, ...limitPrices(snapshot.prevClose, board) } : null,
    quoteTime,
    daysSinceQuote: quoteTime ? daysBetween(quoteTime.slice(0, 10), todayUtc()) : null,
    industry: snapshot.industry || null,
  };
}

/** 取一只标的的快照并整理。行情接口只认 secid，所以名称先走一遍解析。 */
export async function snapshotOf(ctx, symbol) {
  const target = await resolveTarget(ctx, symbol, { kinds: ["stock", "index"] });
  const current = await getQuote(ctx, target);
  return { target, current, presented: presentQuote(current, target.kind, target.market) };
}

async function runQuote(ctx, { symbols, symbol }) {
  const list = (Array.isArray(symbols) ? symbols : [symbols ?? symbol]).map((item) => String(item ?? "").trim()).filter(Boolean);
  if (!list.length) throw new ToolError("请在 symbols 里给出至少一个代码或名称");
  if (list.length > 10) throw new ToolError("一次最多查 10 只，请分批查询");
  const out = [];
  for (const item of list) out.push((await snapshotOf(ctx, item)).presented);
  const stale = out.filter((item) => item.daysSinceQuote > 7);
  const allCn = out.every((item) => item.market === "CN");
  return {
    quotes: out,
    note: allCn ? "amount、marketCap、floatMarketCap 的单位是亿元，totalShares 是亿股；pb 是现价除以数据源最新的每股净资产 bps；limit 是按昨收和板块涨跌幅算的涨跌停价" : "amount、marketCap、floatMarketCap 的单位是亿（元、港元或美元）；港股美股的市盈率市净率请用 stock_valuation 取",
    warning: stale.length ? `${stale.map((item) => item.name).join("、")}的行情已经超过 7 天没有更新，可能是休市、停牌或退市，请核对 quoteTime` : null,
  };
}

async function runHistory(ctx, args) {
  const target = await resolveTarget(ctx, args.symbol, { kinds: ["stock", "index"] });
  const years = clamp(num(args.years) ?? 10, 1, 20);
  const weekly = args.weekly === true;
  const history = await priceHistory(ctx, target.secid, { years, klt: weekly ? 102 : 101 });
  const benchAdj = args.benchmark === false || !target.market ? null : await benchmarkHistory(ctx, target.market, years);
  const stats = priceStats({ raw: history.raw, adj: history.adj, benchAdj, lookbackDays: years * 365, minBars: weekly ? 20 : 60 });
  if (!stats) throw new ToolError("没有取到可用的价格序列");
  const tail = clamp(num(args.rows) ?? 0, 0, 60);
  return {
    secid: target.secid,
    code: target.code,
    name: target.name || history.name,
    kind: target.kind,
    market: target.market,
    frequency: weekly ? "weekly" : "daily",
    firstDate: stats.firstDate,
    bars: stats.bars,
    last: stats.last,
    returns: stats.returns,
    byYear: stats.byYear.slice(-12),
    yearSummary: yearSummary(stats.byYear),
    drawdowns: stats.drawdowns,
    volatility: stats.volatility,
    worstMoves: weekly ? null : stats.worstMoves,
    movingAverages: stats.movingAverages,
    rsi14: stats.rsi14,
    high52w: stats.high52w,
    swings: weekly ? null : stats.swings,
    relative: stats.relative ? { benchmark: BENCHMARK_NAME[target.market], ...stats.relative } : null,
    rows: tail ? history.raw.slice(-tail) : undefined,
    note: "returns、byYear、drawdowns、volatility 用后复权价计算，含分红再投资；last、movingAverages、high52w、swings 是不复权价，是投资者看到的价位。annualPct 是折年收益，区间不足 90 天时不给。swings 是最近 120 个交易日里左右各 5 根 K 线确认的摆动高低点，只是参考位",
  };
}

const SECTOR_FIELDS = "f12,f14,f3,f104,f105,f128,f140";
const boardRow = (row) => ({ code: row.f12, name: row.f14, changePct: num(row.f3), up: num(row.f104), down: num(row.f105), leader: row.f128 || null });

/** 行业板块的当日涨幅榜与跌幅榜。板块名带罗马数字的是二级三级细分，优先展示一级行业。 */
async function sectorMovers(ctx) {
  const pick = async (order) => {
    const { rows } = await clist(ctx.http, "m:90+t:2+f:!50", SECTOR_FIELDS, { pz: 100, po: order, fid: "f3" });
    const primary = rows.filter((row) => !/[ⅡⅢ]$/.test(String(row.f14)));
    return (primary.length >= 5 ? primary : rows).slice(0, 8).map(boardRow);
  };
  const [gainers, losers] = await Promise.all([pick(1), pick(0)]);
  return { gainers, losers };
}

async function runMarket(ctx, { market }) {
  const wanted = market ? [String(market).toUpperCase()] : ["CN", "HK", "US"];
  if (wanted.some((key) => !INDEXES[key])) throw new ToolError("market 取 CN、HK 或 US，不传则三个市场都给");
  const out = {};
  for (const key of wanted) {
    const rows = await listQuotes(ctx.http, INDEXES[key], "f2,f3,f4,f6,f12,f13,f14,f104,f105,f106");
    const indexes = rows.map((row) => ({
      code: String(row.f12),
      name: row.f14 ?? indexName(`${row.f13}.${row.f12}`),
      close: round(row.f2),
      changePct: round(row.f3),
      change: round(row.f4),
      amount: yi(row.f6),
    }));
    const entry = { indexes, breadth: null, sectors: null, turnover: null };
    if (key === "CN") {
      // 涨跌家数挂在上证指数与深证成指这两条行情上，各代表沪市与深市
      const sh = rows.find((row) => String(row.f12) === "000001");
      const sz = rows.find((row) => String(row.f12) === "399001");
      const breadthOf = (row) => (row && num(row.f104) !== null && num(row.f105) !== null && num(row.f106) !== null ? { up: num(row.f104), down: num(row.f105), flat: num(row.f106) } : null);
      const shBreadth = breadthOf(sh);
      const szBreadth = breadthOf(sz);
      if (shBreadth && szBreadth) {
        const up = shBreadth.up + szBreadth.up;
        const down = shBreadth.down + szBreadth.down;
        const flat = shBreadth.flat + szBreadth.flat;
        entry.breadth = { up, down, flat, upSharePct: round((up / (up + down + flat)) * 100, 1) };
      }
      const turnover = indexes.filter((item) => ["000001", "399001"].includes(item.code)).reduce((sum, item) => sum + (item.amount ?? 0), 0);
      entry.turnover = turnover > 0 ? round(turnover) : null;
      entry.sectors = await sectorMovers(ctx);
      entry.note = "amount、turnover 的单位是亿元；breadth 是沪深两市个股的涨跌家数，不含北交所；指数接口在非交易时段不返回涨跌家数时 breadth 为 null";
    } else entry.note = "amount 的单位是亿（港元或美元）";
    out[key] = entry;
  }
  return out;
}

async function runPeers(ctx, args) {
  const target = await resolveTarget(ctx, args.symbol);
  if (target.market !== "CN") throw new ToolError("同业对比目前只支持 A 股，港股美股请用 stock_search 找到同业后逐个分析");
  const current = await getQuote(ctx, target);
  if (!current.boardCode) throw new ToolError(`${current.name} 没有对应的行业板块，无法取同业`);
  const { rows, total } = await clist(ctx.http, `b:${current.boardCode}`, "f12,f13,f14,f2,f3,f8,f23,f115,f20", { pz: 100, fid: "f20", po: 1, ttlMs: 120_000 });
  const peers = rows
    .map((row) => ({
      secid: `${row.f13}.${row.f12}`,
      code: String(row.f12),
      name: String(row.f14),
      price: round(row.f2),
      changePct: round(row.f3),
      turnoverPct: round(row.f8),
      peTtm: num(row.f115) > 0 ? round(row.f115) : null,
      pb: num(row.f23) > 0 ? round(row.f23) : null,
      marketCap: yi(row.f20),
    }))
    .sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0));
  const medianOf = (key) => median(peers.map((peer) => peer[key]).filter((value) => value > 0));
  const me = peers.find((peer) => peer.code === target.code);
  // 列表接口的市净率有时按旧一期的净资产算，本股用快照里按最新每股净资产算的那个
  if (me && current.pb > 0) me.pb = round(current.pb);
  const medianPe = medianOf("peTtm");
  const medianPb = medianOf("pb");
  const limit = clamp(num(args.limit) ?? 30, 5, 100);
  return {
    secid: target.secid,
    name: current.name,
    industry: current.industry,
    boardCode: current.boardCode,
    count: total ?? peers.length,
    rankByMarketCap: me ? peers.indexOf(me) + 1 : null,
    peerMedian: { peTtm: medianPe, pb: medianPb, note: "中位数只统计市盈率、市净率为正的公司；微利公司的市盈率很高，会把中位数拉高" },
    relative: me ? { peVsPeerMedian: me.peTtm && medianPe ? round(me.peTtm / medianPe) : null, pbVsPeerMedian: me.pb && medianPb ? round(me.pb / medianPb) : null } : null,
    peers: peers.slice(0, limit),
    note: "同业取的是数据源的行业板块成分，板块划分是数据源的口径；marketCap 的单位是亿元；本股的市净率按最新每股净资产算，其余公司的取自行情列表",
  };
}

export default [
  {
    name: "stock_search",
    description: "按代码、名称或拼音查找股票和指数，返回数据源用的 secid、所属市场与类型。拿不准代码或名称时先调用它，例如区分同名的 A 股与港股。",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "代码、中文名、英文名或拼音，例如 贵州茅台、600519、AAPL、腾讯控股、沪深300" }, limit: { type: "integer", minimum: 1, maximum: 20, description: "最多返回几条，默认 8" } }, required: ["query"] },
    async run(ctx, { query, limit }) {
      const text = String(query ?? "").trim();
      if (!text) throw new ToolError("请给出要查找的代码或名称");
      const rows = await suggest(ctx.http, text, Math.min(20, (num(limit) ?? 8) + 6));
      const items = rows
        .filter((row) => row.QuoteID)
        .map((row) => ({ secid: row.QuoteID, code: String(row.Code), name: String(row.Name), pinyin: String(row.PinYin ?? ""), ...classify(row.QuoteID, row), typeName: String(row.SecurityTypeName ?? "") }))
        .filter((item) => item.kind !== "other")
        .slice(0, num(limit) ?? 8);
      if (!items.length) throw new ToolError(`没有找到「${text}」`);
      return { items, note: "secid 是后续所有工具通用的标的代码；kind 为 index 的是指数，不是个股" };
    },
  },
  {
    name: "stock_quote",
    description: "取 A 股、港股、美股个股或指数的行情快照：现价、涨跌幅、成交量额、市值、市盈率市净率、A 股涨跌停价和行情时间。一次最多 10 只。",
    inputSchema: { type: "object", properties: { symbols: { type: "array", items: { type: "string" }, description: "代码或名称列表，最多 10 个，例如 [\"600519\", \"00700\", \"AAPL\"]" }, symbol: SYMBOL_SCHEMA } },
    run: runQuote,
  },
  {
    name: "stock_history",
    description: "取个股或指数的价格历史并算好统计：各区间收益与折年收益、分年收益、当前与最大回撤、年化波动率、最差单日与五日、均线偏离、RSI、52 周高低、摆动支撑阻力位、相对基准的超额收益与贝塔。分析趋势、位置和风险时用。",
    inputSchema: {
      type: "object",
      properties: { symbol: SYMBOL_SCHEMA, years: { type: "number", description: "取最近几年，默认 10，最多 20" }, weekly: { type: "boolean", description: "用周线而不是日线，看长周期时用" }, benchmark: { type: "boolean", description: "是否取基准指数算相对强弱，默认 true" }, rows: { type: "integer", minimum: 0, maximum: 60, description: "附上最近几根不复权 K 线，默认不附" } },
      required: ["symbol"],
    },
    run: runHistory,
  },
  {
    name: "stock_market",
    description: "市场概览：A 股、港股、美股主要指数的点位与涨跌，A 股的涨跌家数、两市成交额和行业板块涨幅跌幅榜。判断大盘环境与板块冷热时用。",
    inputSchema: { type: "object", properties: { market: { type: "string", enum: ["CN", "HK", "US"], description: "只看一个市场；不传则三个市场都给" } } },
    run: runMarket,
  },
  {
    name: "stock_peers",
    description: "A 股同业对比：取所属行业板块的成分股，按市值排序，给出各自的市盈率、市净率、市值，以及同业中位数和本股相对位置。只支持 A 股。",
    inputSchema: { type: "object", properties: { symbol: SYMBOL_SCHEMA, limit: { type: "integer", minimum: 5, maximum: 100, description: "最多返回几家，默认 30" } }, required: ["symbol"] },
    run: runPeers,
  },
];
