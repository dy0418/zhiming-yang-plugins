// 美国证监会 SEC 的公开 XBRL 接口：全量代码表加单家公司的全部申报事实。只负责取数，整理在 xbrl.mjs。
import { ToolError } from "./errors.mjs";

const TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";

const factsUrl = (cik) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cik).padStart(10, "0")}.json`;

/**
 * SEC 的公平使用规则要求请求头写明应用名称和联系邮箱。
 * 2026-12 实测：取代码表的 www.sec.gov 只认带邮箱的请求头，带网址的请求头在两个主机上都会被拒绝。
 */
export function secHeaders(contact) {
  const text = String(contact ?? "").trim();
  if (!text) throw new ToolError("美股财务数据取自 SEC 的公开接口，SEC 要求请求方声明联系方式。请先在插件设置里填写「SEC 联系方式」（你的邮箱），再分析美股的基本面；美股的行情与价格历史不受影响");
  if (/www\.|:\/\//.test(text)) throw new ToolError("SEC 联系方式请填邮箱而不是网址，带网址的请求头会被 SEC 拒绝");
  return { "User-Agent": `stock-investment-analyst (Cursor plugin; contact: ${text})`, Accept: "application/json" };
}

/** 代码到 CIK 的映射。代码表有将近一千 KB，按天缓存。 */
export async function tickerMap(http, headers) {
  const { json } = await http.json(TICKERS_URL, { headers, ttlMs: 86_400_000 });
  const map = new Map();
  for (const row of Object.values(json ?? {})) {
    if (row?.ticker && row?.cik_str) map.set(String(row.ticker).toUpperCase(), row.cik_str);
  }
  return map;
}

/** 单家公司的全部申报事实，大公司有十来 MB。 */
export async function companyFacts(http, headers, cik, ttlMs = 21_600_000) {
  const { json } = await http.json(factsUrl(cik), { headers, ttlMs, maxBytes: 40 * 1024 * 1024 });
  return json && typeof json === "object" ? json : null;
}
