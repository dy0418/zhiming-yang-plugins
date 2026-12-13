// 新闻、公告与业绩预告。这里只做取数和标题级的风险词检索，判断真假与轻重由分析流程来做。
import { announcements, datacenterWeb, flt, news } from "../em.mjs";
import { clamp, num, todayUtc } from "../format.mjs";
import { getQuote, resolveTarget } from "./shared.mjs";

// 标题里出现这些词，说明有需要点开看的事件。命中只是线索，不是结论。
const RISK_WORDS = ["立案", "问询", "关注函", "监管函", "警示函", "处罚", "退市", "风险警示", "终止", "暂停", "违规", "诉讼", "仲裁", "冻结", "首亏", "续亏", "预减", "业绩预亏", "无法表示意见", "保留意见", "减持", "质押", "担保", "债务", "违约", "停产", "事故", "召回"];

const dateOnly = (value) => String(value ?? "").slice(0, 10);

/** 在标题里找风险词，返回命中的词与标题。 */
export function riskHits(items) {
  const hits = [];
  for (const item of items) {
    const title = String(item.title ?? "");
    for (const word of RISK_WORDS) {
      if (title.includes(word)) hits.push({ keyword: word, title: title.slice(0, 60), date: item.date ?? null, source: item.source });
    }
  }
  return hits;
}

export async function stockNews(ctx, target, { limit = 10 } = {}) {
  const current = await getQuote(ctx, target);
  const count = clamp(num(limit) ?? 10, 3, 30);
  const today = todayUtc();
  const tasks = [news(ctx.http, current.name, count)];
  if (target.market === "CN") {
    tasks.push(announcements(ctx.http, target.code, 12));
    tasks.push(datacenterWeb(ctx.http, "RPT_PUBLIC_OP_NEWPREDICT", { columns: "NOTICE_DATE,REPORT_DATE,PREDICT_TYPE,PREDICT_FINANCE,ADD_AMP_LOWER,ADD_AMP_UPPER,PREDICT_CONTENT", filter: flt(`(SECURITY_CODE="${target.code}")`), pageSize: 2, sortColumns: "NOTICE_DATE", ttlMs: 1_800_000 }));
    tasks.push(datacenterWeb(ctx.http, "RPT_FCI_PERFORMANCEE", { columns: "NOTICE_DATE,REPORT_DATE", filter: flt(`(SECURITY_CODE="${target.code}")`), pageSize: 1, sortColumns: "REPORT_DATE", ttlMs: 1_800_000 }));
  }
  const [found, noticeList = [], forecast = {}, express = {}] = await Promise.all(tasks);
  const items = found.items.map((item) => ({ ...item, source: "新闻" }));
  const notices = noticeList.map((item) => ({ ...item, source: "公告" }));
  const result = {
    secid: target.secid,
    name: current.name,
    market: target.market,
    asOf: today,
    news: { keyword: current.name, totalHits: found.total, items },
    riskHits: riskHits([...items, ...notices]),
    note: "新闻是按名称做的关键词检索，会混进只是提到这只股票的报道；公告与业绩预告只有 A 股有。riskHits 是标题里出现风险词的条目，是线索不是结论，要点开原文核实",
  };
  if (target.market !== "CN") return result;
  result.announcements = notices;
  result.forecasts = forecast.rows.map((row) => ({
    noticeDate: dateOnly(row.NOTICE_DATE),
    reportDate: dateOnly(row.REPORT_DATE),
    type: String(row.PREDICT_TYPE ?? ""),
    metric: String(row.PREDICT_FINANCE ?? ""),
    changeLowPct: num(row.ADD_AMP_LOWER),
    changeHighPct: num(row.ADD_AMP_UPPER),
    content: String(row.PREDICT_CONTENT ?? "").replace(/\s+/g, " ").slice(0, 160),
  }));
  result.express = express.rows.map((row) => ({ noticeDate: dateOnly(row.NOTICE_DATE), reportDate: dateOnly(row.REPORT_DATE) }));
  return result;
}

export default [
  {
    name: "stock_news",
    description: "取个股最近的新闻、公告（A 股）与业绩预告、业绩快报（A 股），并把标题里带立案、问询、处罚、减持、预亏等风险词的条目单独列出来。了解最新事件、找催化剂和风险线索时用，命中风险词的条目需要点开原文核实。",
    inputSchema: { type: "object", properties: { symbol: { type: "string", description: "股票代码或名称" }, limit: { type: "integer", minimum: 3, maximum: 30, description: "新闻条数，默认 10" } }, required: ["symbol"] },
    async run(ctx, { symbol, limit }) {
      const target = await resolveTarget(ctx, symbol);
      return stockNews(ctx, target, { limit });
    },
  },
];
