// 标的身份：把用户或模型给的代码、名称整理成数据源用的 secid，并判断市场、板块与交易规则。
import { roundPrice } from "./format.mjs";

// secid 是数据源对行情代码的统一写法：市场编号加代码，例如 1.600519、0.000858、116.00700、105.AAPL。
export const MARKET_OF_PREFIX = { "1": "CN", "0": "CN", "116": "HK", "105": "US", "106": "US", "107": "US" };
export const BENCHMARK = { CN: "1.000300", HK: "100.HSI", US: "100.SPX" };
export const BENCHMARK_NAME = { CN: "沪深300", HK: "恒生指数", US: "标普500" };
export const TIME_ZONE = { CN: "Asia/Shanghai", HK: "Asia/Hong_Kong", US: "America/New_York" };
export const CURRENCY = { CN: "CNY", HK: "HKD", US: "USD" };

export function splitSecid(secid) {
  const [market = "", ...rest] = String(secid ?? "").split(".");
  return { market, code: rest.join(".") };
}

export const marketOf = (secid) => MARKET_OF_PREFIX[splitSecid(secid).market] ?? null;

/**
 * 把常见写法直接换成 secid。能唯一确定才返回，其余交给搜索：
 * 6 位数字按首位归沪深，5 位以内按港股，美股代码一律搜索。
 */
export function parseDirect(input) {
  const text = String(input ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!text) return null;
  let match = /^(\d+)\.([A-Z0-9.]+)$/.exec(text);
  if (match && MARKET_OF_PREFIX[match[1]]) return match[2] ? text : null;
  match = /^(SH|SZ)(\d{6})$/.exec(text);
  if (match) return `${match[1] === "SH" ? 1 : 0}.${match[2]}`;
  match = /^(\d{6})\.(SH|SZ)$/.exec(text);
  if (match) return `${match[2] === "SH" ? 1 : 0}.${match[1]}`;
  match = /^HK(\d{1,5})$/.exec(text) ?? /^(\d{1,5})\.HK$/.exec(text);
  if (match) return `116.${match[1].padStart(5, "0")}`;
  if (/^\d{6}$/.test(text)) return `${/^(60|68|90)/.test(text) ? 1 : 0}.${text}`;
  if (/^\d{1,5}$/.test(text)) return `116.${text.padStart(5, "0")}`;
  return null;
}

/** A 股代码对应的交易所代码，例如 600519 对应 SH600519。 */
export function cnCode(secid) {
  const { market, code } = splitSecid(secid);
  return market === "1" ? `SH${code}` : market === "0" ? `SZ${code}` : code;
}

/** A 股代码对应的证券代码后缀，例如 600519.SH，数据中心接口用它做筛选。 */
export const cnSecucode = (secid) => {
  const { market, code } = splitSecid(secid);
  return market === "1" ? `${code}.SH` : `${code}.SZ`;
};

/**
 * 交易规则按板块判断。涨跌幅和申报单位是现行通行规则，
 * 新股上市前几日、除权除息日等特殊情形不在这里判断，由调用方说明。
 */
export function aBoard(code, name = "") {
  const text = String(code);
  const st = /ST/i.test(name);
  if (/^(688|689)/.test(text)) return { board: "科创板", limitPct: 20, lot: 200, step: 1, st };
  if (/^(300|301|302)/.test(text)) return { board: "创业板", limitPct: 20, lot: 100, step: 100, st };
  if (/^(8|4|92)/.test(text)) return { board: "北交所", limitPct: 30, lot: 100, step: 1, st };
  if (/^(900|200)/.test(text)) return { board: "B股", limitPct: 10, lot: 100, step: 100, st };
  return { board: st ? "风险警示板" : "主板", limitPct: st ? 5 : 10, lot: 100, step: 100, st };
}

/** 按昨收和板块涨跌幅算出的涨跌停价。 */
export function limitPrices(prevClose, board) {
  if (!(prevClose > 0)) return null;
  return {
    limitUp: roundPrice(prevClose * (1 + board.limitPct / 100)),
    limitDown: roundPrice(prevClose * (1 - board.limitPct / 100)),
    limitPct: board.limitPct,
  };
}

/**
 * 由搜索结果判断标的是股票还是指数、属于哪个市场。
 * 搜索接口的 Classify 取值：AStock、NEEQ（京市）、HK（港股与恒生系列指数）、UsStock、Index、UniversalIndex、Fund 等。
 */
export function classify(secid, meta = {}) {
  const { market } = splitSecid(secid);
  const kindName = String(meta.SecurityTypeName ?? meta.securityTypeName ?? "");
  const group = String(meta.Classify ?? meta.classify ?? "");
  const isIndex = group === "Index" || group === "UniversalIndex" || /指数/.test(kindName);
  if (isIndex) {
    const name = String(meta.Name ?? meta.name ?? "");
    return { kind: "index", market: market === "100" && /^(HSI|HSTECH|CEBI|HSCEI)$/.test(splitSecid(secid).code) ? "HK" : market === "100" ? "US" : MARKET_OF_PREFIX[market] ?? null, name };
  }
  const stockMarket = MARKET_OF_PREFIX[market];
  const isStock = stockMarket && ["AStock", "NEEQ", "HK", "UsStock"].includes(group);
  return { kind: isStock ? "stock" : "other", market: stockMarket ?? null };
}

const INDEX_NAMES = {
  "1.000001": "上证指数",
  "0.399001": "深证成指",
  "0.399006": "创业板指",
  "1.000300": "沪深300",
  "1.000905": "中证500",
  "1.000688": "科创50",
  "100.HSI": "恒生指数",
  "124.HSTECH": "恒生科技",
  "100.DJIA": "道琼斯",
  "100.SPX": "标普500",
  "100.NDX": "纳斯达克",
};

export const indexName = (secid) => INDEX_NAMES[secid] ?? splitSecid(secid).code;
export const INDEXES = { CN: ["1.000001", "0.399001", "0.399006", "1.000300", "1.000905", "1.000688"], HK: ["100.HSI", "124.HSTECH"], US: ["100.DJIA", "100.SPX", "100.NDX"] };
