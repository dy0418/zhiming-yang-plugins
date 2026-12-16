// 东方财富行情页面背后的公开接口：只负责拼地址、取数、解字段，不做分析。
// 地址与字段都是 2026-12 实测的，接口变更时在这里集中修。
import { num, round } from "./format.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SUGGEST_TOKEN = "D43BF722C8E33BDC906FB84D85E326E8";
const QUOTE = "https://push2.eastmoney.com/api/qt";
const QUOTE_HISTORY = "https://push2his.eastmoney.com/api/qt";
const DATACENTER_WEB = "https://datacenter-web.eastmoney.com/api/data/v1/get";
const DATACENTER = "https://datacenter.eastmoney.com/securities/api/data/v1/get";

const encode = encodeURIComponent;
const headers = (referer) => ({ "User-Agent": UA, Referer: referer });
const QUOTE_HEADERS = headers("https://quote.eastmoney.com/");

/** 数据中心的筛选条件：(字段="值") 这样的一段或几段，整体做 URL 编码。 */
export const flt = (...conditions) => encode(conditions.filter(Boolean).join(""));

async function datacenter(http, base, reportName, { columns = "ALL", filter = "", pageSize = 10, pageNumber = 1, sortColumns = "", sortTypes = -1, ttlMs = 0 }) {
  const source = base === DATACENTER ? "HSF10" : "WEB";
  const url = `${base}?reportName=${reportName}&columns=${columns}&filter=${filter}&pageNumber=${pageNumber}&pageSize=${pageSize}&sortTypes=${sortTypes}&sortColumns=${sortColumns}&source=${source}&client=${source === "HSF10" ? "PC" : "WEB"}`;
  const { json } = await http.json(url, { headers: headers("https://data.eastmoney.com/"), ttlMs });
  // 数据中心对没有数据的筛选返回 success=false 与 92xx 码，这不是故障，交给调用方按空结果处理。
  const rows = Array.isArray(json?.result?.data) ? json.result.data : [];
  return { rows, message: json?.success === false ? String(json.message ?? "") : "", total: num(json?.result?.count) };
}

/** 代码、名称、拼音的联想搜索，返回带市场分类的候选。 */
export async function suggest(http, keyword, count = 8) {
  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encode(keyword)}&type=14&token=${SUGGEST_TOKEN}&count=${count}`;
  const { json } = await http.json(url, { headers: QUOTE_HEADERS, ttlMs: 3_600_000 });
  return Array.isArray(json?.QuotationCodeTable?.Data) ? json.QuotationCodeTable.Data : [];
}

const QUOTE_FIELDS = "f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f84,f85,f116,f117,f55,f92,f9,f114,f115,f23,f162,f163,f164,f167,f168,f170,f171,f173,f174,f175,f127,f198,f100,f292";

/**
 * 单只标的的实时快照。这个接口的数值是放大过的：价格按 f59 位小数放大，
 * 市盈率市净率按两位小数放大，每股净资产不放大。
 *
 * 有两个字段不用：f55 的每股收益和 f173 的净资产收益率不是最新的，实测贵州茅台的每股收益停在一年前，
 * 需要精确的每股收益和净资产收益率时用财务数据。市净率也不直接用 f167：它有时按旧一期的净资产算
 * （实测贵州茅台、工商银行），A 股个股有每股净资产时，用现价除以它，和每日估值表一致。
 */
export async function quote(http, secid, ttlMs = 15_000) {
  const { json } = await http.json(`${QUOTE}/stock/get?secid=${encode(secid)}&fields=${QUOTE_FIELDS}`, { headers: QUOTE_HEADERS, ttlMs });
  const data = json?.data;
  if (!data || typeof data !== "object") return null;
  const power = 10 ** (num(data.f59) ?? 2);
  const price = (value) => {
    const n = num(value);
    return n === null ? null : n / power;
  };
  const ratio = (value) => {
    const n = num(value);
    return n === null ? null : n / 100;
  };
  const last = price(data.f43);
  const bps = num(data.f92);
  const derivedPb = /^(0|1)\./.test(secid) && last > 0 && bps > 0 ? round(last / bps, 2) : null;
  return {
    secid,
    code: String(data.f57 ?? ""),
    name: String(data.f58 ?? ""),
    price: last,
    prevClose: price(data.f60),
    open: price(data.f46),
    high: price(data.f44),
    low: price(data.f45),
    volume: num(data.f47),
    amount: num(data.f48),
    time: num(data.f86),
    decimals: num(data.f59) ?? 2,
    shares: num(data.f84),
    floatShares: num(data.f85),
    marketCap: num(data.f116),
    floatMarketCap: num(data.f117),
    bps,
    peDynamic: ratio(data.f162),
    peStatic: ratio(data.f163),
    peTtm: ratio(data.f164),
    pb: derivedPb ?? ratio(data.f167),
    turnover: ratio(data.f168),
    changePct: ratio(data.f170),
    amplitude: ratio(data.f171),
    high52w: price(data.f174),
    low52w: price(data.f175),
    industry: String(data.f127 ?? ""),
    boardCode: String(data.f198 ?? ""),
  };
}

/**
 * K 线。klt 101 日线、102 周线、103 月线；fqt 0 不复权、1 前复权、2 后复权。
 * lmt 参数在这台服务器上不生效，所以一律用 beg 限定起点，取回来再截。
 */
export async function kline(http, secid, { klt = 101, fqt = 2, beg = "0", end = "20500101", ttlMs = 0 } = {}) {
  const url = `${QUOTE_HISTORY}/stock/kline/get?secid=${encode(secid)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=${klt}&fqt=${fqt}&beg=${beg}&end=${end}&lmt=1000000`;
  const { json } = await http.json(url, { headers: QUOTE_HEADERS, ttlMs });
  const lines = json?.data?.klines;
  if (!Array.isArray(lines)) return { name: String(json?.data?.name ?? ""), rows: [] };
  const rows = lines.map((line) => {
    const [date, open, close, high, low, volume, amount, amplitude, pct, change, turnover] = line.split(",");
    return {
      date,
      open: num(open),
      close: num(close),
      high: num(high),
      low: num(low),
      volume: num(volume),
      amount: num(amount),
      amplitude: num(amplitude),
      pct: num(pct),
      change: num(change),
      turnover: num(turnover),
    };
  });
  return { name: String(json?.data?.name ?? ""), rows };
}

/** 指数与多标的的批量快照（传了 fltt=2，数值是已还原的小数）。 */
export async function listQuotes(http, secids, fields = "f2,f3,f4,f12,f13,f14,f6,f15,f16,f17,f18,f104,f105,f106,f124") {
  const url = `${QUOTE}/ulist.np/get?fltt=2&invt=2&secids=${encode(secids.join(","))}&fields=${fields}`;
  const { json } = await http.json(url, { headers: QUOTE_HEADERS, ttlMs: 15_000 });
  return Array.isArray(json?.data?.diff) ? json.data.diff : [];
}

/** 行情列表，fs 是筛选表达式，例如板块成员 b:BK1277、行业板块 m:90+t:2。 */
export async function clist(http, fs, fields, { pz = 100, pn = 1, fid = "f3", po = 1, ttlMs = 30_000 } = {}) {
  const url = `${QUOTE}/clist/get?pn=${pn}&pz=${pz}&po=${po}&np=1&fltt=2&invt=2&fid=${fid}&fs=${encode(fs)}&fields=${fields}`;
  const { json } = await http.json(url, { headers: QUOTE_HEADERS, ttlMs });
  return { total: num(json?.data?.total), rows: Array.isArray(json?.data?.diff) ? json.data.diff : [] };
}

export const datacenterWeb = (http, reportName, options) => datacenter(http, DATACENTER_WEB, reportName, options);
export const datacenterF10 = (http, reportName, options) => datacenter(http, DATACENTER, reportName, options);

/**
 * 三大报表。kind 取 zcfzb 资产负债表、lrb 利润表、xjllb 现金流量表。
 * companyType 按公司类型选：通用 4、银行 3、证券 1、保险 2；dates 必须带具体报告期。
 */
export async function statements(http, kind, companyType, dates, code, ttlMs = 3_600_000) {
  const url = `https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/${kind}AjaxNew?companyType=${companyType}&reportDateType=0&reportType=1&dates=${dates.join(",")}&code=${code}`;
  const { json } = await http.json(url, { headers: headers("https://emweb.securities.eastmoney.com/"), ttlMs });
  // 类型选错时接口不报错，只返回一个没有 data 的空壳。
  return Array.isArray(json?.data) ? json.data : [];
}

/** 股东研究页的汇总数据：股东户数、十大股东、实控人、机构持股、基金持股。 */
export async function holderResearch(http, code) {
  const url = `https://emweb.securities.eastmoney.com/PC_HSF10/ShareholderResearch/PageAjax?code=${code}`;
  const { json } = await http.json(url, { headers: headers("https://emweb.securities.eastmoney.com/"), ttlMs: 3_600_000 });
  return json && typeof json === "object" ? json : {};
}

/** 公司资料：主营业务、上市日期、行业。 */
export async function companySurvey(http, code) {
  const url = `https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code=${code}`;
  const { json } = await http.json(url, { headers: headers("https://emweb.securities.eastmoney.com/"), ttlMs: 86_400_000 });
  const rows = Array.isArray(json?.jbzl) ? json.jbzl : [];
  const issue = Array.isArray(json?.fxxg) ? json.fxxg : [];
  const [info = {}, listing = {}] = [rows[0], issue[0]];
  return {
    orgName: String(info.ORG_NAME ?? ""),
    industry: String(info.EM2016 ?? ""),
    listingDate: String(info.LISTING_DATE ?? listing.LISTING_DATE ?? "").slice(0, 10),
    employees: num(info.EMP_NUM),
    profile: String(info.ORG_PROFILE ?? "").trim(),
    mainBusiness: String(info.BUSINESS_SCOPE ?? "").trim(),
    chairman: String(info.CHAIRMAN ?? ""),
  };
}

/** 主营构成（按最近一个报告期）与经营评述（公司自己对报告期经营的文字说明）。 */
export async function businessOverview(http, code) {
  const url = `https://emweb.securities.eastmoney.com/PC_HSF10/BusinessAnalysis/PageAjax?code=${code}`;
  const { json } = await http.json(url, { headers: headers("https://emweb.securities.eastmoney.com/"), ttlMs: 3_600_000 });
  const rows = Array.isArray(json?.zygcfx) ? json.zygcfx : [];
  const latest = rows[0]?.REPORT_DATE;
  const review = Array.isArray(json?.jyps) ? json.jyps[0] : null;
  return {
    mix: latest ? rows.filter((row) => row.REPORT_DATE === latest) : [],
    review: String(review?.BUSINESS_REVIEW ?? "").trim(),
    reviewDate: String(review?.REPORT_DATE ?? "").slice(0, 10),
  };
}

/** 关键词新闻搜索，返回标题、时间、媒体与链接。 */
export async function news(http, keyword, pageSize = 15) {
  const param = {
    uid: "",
    keyword,
    type: ["cmsArticleWebOld"],
    client: "web",
    clientType: "web",
    clientVersion: "curr",
    param: { cmsArticleWebOld: { searchScope: "default", sort: "default", pageIndex: 1, pageSize, preTag: "<em>", postTag: "</em>" } },
  };
  const url = `https://search-api-web.eastmoney.com/search/jsonp?cb=jQuery&param=${encode(JSON.stringify(param))}`;
  const { bytes } = await http.get(url, { headers: headers("https://so.eastmoney.com/") });
  const text = bytes.toString("utf8");
  const body = /^\s*jQuery\(([\s\S]*)\)\s*;?\s*$/.exec(text)?.[1];
  let json;
  try {
    json = JSON.parse(body ?? "");
  } catch {
    return { total: null, items: [] };
  }
  const items = Array.isArray(json?.result?.cmsArticleWebOld) ? json.result.cmsArticleWebOld : [];
  const strip = (value) => String(value ?? "").replace(/<\/?em>/g, "");
  return {
    total: num(json?.hitsTotal),
    items: items.map((item) => ({
      time: String(item.date ?? ""),
      title: strip(item.title),
      snippet: strip(item.content).slice(0, 160),
      media: String(item.mediaName ?? ""),
      url: String(item.url ?? ""),
    })),
  };
}

/** A 股公告列表。 */
export async function announcements(http, code, pageSize = 15) {
  const url = `https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=${pageSize}&page_index=1&ann_type=A&client_source=web&stock_list=${code}&f_node=0&s_node=0`;
  const { json } = await http.json(url, { headers: headers("https://data.eastmoney.com/"), ttlMs: 300_000 });
  const list = Array.isArray(json?.data?.list) ? json.data.list : [];
  return list.map((item) => ({
    date: String(item.notice_date ?? "").slice(0, 10),
    title: String(item.title ?? ""),
    columns: Array.isArray(item.columns) ? item.columns.map((column) => String(column.column_name ?? "")).join(",") : "",
    url: `https://data.eastmoney.com/notices/detail/${code}/${item.art_code}.html`,
  }));
}

/** 券商研报列表，beginTime 到 endTime 是发布日期区间。 */
export async function analystReports(http, code, beginTime, endTime, pageNo = 1, pageSize = 50) {
  const url = `https://reportapi.eastmoney.com/report/list?industrycode=*&pageSize=${pageSize}&industry=*&rating=*&ratingChange=*&beginTime=${beginTime}&endTime=${endTime}&pageNo=${pageNo}&fields=&qType=0&orgCode=&code=${code}&rcode=`;
  const { json } = await http.json(url, { headers: headers("https://data.eastmoney.com/report/"), ttlMs: 3_600_000 });
  return {
    hits: num(json?.hits),
    pages: num(json?.TotalPage),
    currentYear: num(json?.currentYear),
    rows: Array.isArray(json?.data) ? json.data : [],
  };
}
