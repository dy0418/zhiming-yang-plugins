// 各工具共用的部分：把用户给的标的整理成 secid、取行情与价格历史。
import { ToolError } from "../errors.mjs";
import { kline, quote, suggest } from "../em.mjs";
import { addDays, todayUtc } from "../format.mjs";
import { BENCHMARK, classify, marketOf, parseDirect, splitSecid } from "../identity.mjs";

/**
 * 解析标的。能直接写成 secid 的先取一次快照确认存在，其余交给联想搜索。
 * 搜索结果里代码与输入完全一致的优先，再按调用方要的类型挑第一个。
 */
export async function resolveTarget(ctx, input, { kinds = ["stock"] } = {}) {
  const text = String(input ?? "").trim();
  if (!text) throw new ToolError("需要股票代码或名称，例如 600519、00700、AAPL 或 贵州茅台");
  const direct = parseDirect(text);
  if (direct) {
    const snapshot = await quote(ctx.http, direct, 60_000);
    if (snapshot) {
      // 指数没有总股本也没有市值，名称里也不一定带「指数」二字（如沪深300、科创50），两个信号一起判断
      const looksLikeIndex = /指数/.test(snapshot.name) || !(snapshot.shares > 0 && snapshot.marketCap > 0);
      const kind = looksLikeIndex ? "index" : "stock";
      if (!kinds.includes(kind)) throw new ToolError(`${snapshot.name} 是指数，这个工具只处理个股，指数请用 stock_market 或 stock_history`);
      return { secid: direct, code: snapshot.code, name: snapshot.name, kind, market: marketOf(direct), quote: snapshot };
    }
  }
  const rows = await suggest(ctx.http, text, 10);
  const wanted = text.toUpperCase();
  const exact = rows.filter((row) => row.QuoteID && String(row.Code).toUpperCase() === wanted);
  const pool = (exact.length ? exact : rows).map((row) => ({ row, info: classify(row.QuoteID, row) }));
  const hit = pool.find(({ info }) => kinds.includes(info.kind));
  if (!hit) {
    const index = pool.find(({ info }) => info.kind === "index");
    if (index) throw new ToolError(`${index.row.Name} 是指数，这个工具只处理个股，指数请用 stock_market 或 stock_history`);
    throw new ToolError(rows.length ? `没有找到可分析的「${text}」，数据源只返回了基金、债券或其他品种` : `没有找到「${text}」，请确认代码或名称`);
  }
  if (!kinds.includes(hit.info.kind)) throw new ToolError(`${hit.row.Name} 是${hit.info.kind === "index" ? "指数" : "非股票品种"}，这个工具只处理个股`);
  return { secid: hit.row.QuoteID, code: hit.row.Code, name: hit.row.Name, kind: hit.info.kind, market: hit.info.market, quote: null };
}

/** 行情快照，解析时已经取过就直接用。 */
export async function getQuote(ctx, target) {
  if (!target.quote) target.quote = await quote(ctx.http, target.secid, 30_000);
  return target.quote;
}

/** 只支持某些市场的工具，用它在入口处拦下别的市场。 */
export function requireMarket(target, allowed, feature) {
  if (!allowed.includes(target.market)) {
    throw new ToolError(`${feature}目前只支持${allowed.map((key) => ({ CN: "A股", HK: "港股", US: "美股" })[key]).join("、")}，${target.name} 属于${{ CN: "A股", HK: "港股", US: "美股" }[target.market] ?? "其他市场"}`);
  }
}

/** 价格历史：不复权与后复权两条，按调用方要的年限取。返回 { raw, adj, name }。 */
export async function priceHistory(ctx, secid, { years = 10, klt = 101 } = {}) {
  const beg = addDays(todayUtc(), -Math.round(years * 365.25) - 15).replace(/-/g, "");
  const [raw, adj] = await Promise.all([kline(ctx.http, secid, { klt, fqt: 0, beg, ttlMs: 300_000 }), kline(ctx.http, secid, { klt, fqt: 2, beg, ttlMs: 300_000 })]);
  if (!adj.rows.length) throw new ToolError(`没有取到 ${secid} 的历史行情，请确认代码`);
  return { raw: raw.rows, adj: adj.rows, name: adj.name };
}

/** 基准指数的后复权日线，用来算相对强弱与贝塔。 */
export async function benchmarkHistory(ctx, market, years = 10) {
  const secid = BENCHMARK[market];
  if (!secid) return null;
  const beg = addDays(todayUtc(), -Math.round(years * 365.25) - 15).replace(/-/g, "");
  const { rows } = await kline(ctx.http, secid, { klt: 101, fqt: 2, beg, ttlMs: 300_000 });
  return rows;
}

export const marketCode = (secid) => splitSecid(secid).code;
