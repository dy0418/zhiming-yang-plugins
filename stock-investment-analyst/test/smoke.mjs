// 联网冒烟：对真实数据源各取一次研究底稿，确认这台机器连得通、数据取得全。不联网的测试用 npm test。
// 用法：npm run smoke -- [代码或名称 ...]
// 默认测贵州茅台和腾讯控股。美股要填 SEC 联系邮箱才测：npm run smoke -- --sec-contact 邮箱，或设置环境变量 STOCK_SEC_CONTACT。
import { contextFor } from "../mcp/server.mjs";
import { createHttp } from "../mcp/lib/http.mjs";
import { toolNamed } from "../mcp/lib/tools/index.mjs";

const args = process.argv.slice(2);
const at = args.indexOf("--sec-contact");
const secContact = String(at === -1 ? process.env.STOCK_SEC_CONTACT ?? "" : (args[at + 1] ?? "")).trim();
// 指定代码时只测指定的；--sec-contact 后面跟的邮箱不算代码
const wanted = args.filter((arg, index) => index !== at && index !== (at === -1 ? -2 : at + 1) && !arg.startsWith("--"));
const symbols = wanted.length ? wanted : secContact ? ["600519", "00700", "AAPL"] : ["600519", "00700"];
if (!secContact) console.log("没有填 SEC 联系邮箱，美股不在这次冒烟里（--sec-contact 邮箱，或环境变量 STOCK_SEC_CONTACT）\n");

const base = { http: createHttp(), secContact };
let incomplete = 0;
for (const symbol of symbols) {
  const started = Date.now();
  try {
    const snapshot = await toolNamed("stock_snapshot").run(contextFor(base, AbortSignal.timeout(120_000)), { symbol, withNews: true });
    const gaps = [
      snapshot.performance?.unavailable ? `行情历史：${snapshot.performance.unavailable}` : null,
      snapshot.financials?.unavailable ? `财务数据：${snapshot.financials.unavailable}` : null,
      snapshot.valuation?.unavailable ? `估值分位：${snapshot.valuation.unavailable}` : null,
    ].filter(Boolean);
    if (gaps.length) incomplete += 1;
    const grade = snapshot.systemGrade ? `（${snapshot.systemGrade.grade}）` : "";
    console.log(`${gaps.length ? "部分" : "成功"}  ${snapshot.stock.name}（${{ CN: "A股", HK: "港股", US: "美股" }[snapshot.stock.market]} ${snapshot.stock.code}）现价 ${snapshot.stock.price}，系统初评 ${snapshot.systemTotal ?? "算不出"}${grade}，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
    for (const gap of gaps) console.log(`      缺 ${gap}`);
  } catch (error) {
    incomplete += 1;
    console.log(`失败  ${symbol}：${error.message}`);
  }
}
console.log(incomplete ? `\n有 ${incomplete} 项没取全，原因见上` : "\n全部取到");
process.exit(incomplete ? 1 : 0);
