# 股票投资分析专家（stock-investment-analyst）

ZCode 插件。为 A 股、港股、美股个股做深度研究与投资决策支持：取行情、财报、估值历史、一致预期、股东筹码和新闻，按十个维度评分，按生意类型估值，做三情景推演，给出买入区间、证伪条件和仓位方案，并落成 Markdown 决策报告和汇报 PPT。

## 组成

- **技能** `skills/stock-investment-analyst/`：工作流程、研究框架、估值指南、财务红旗手册、决策规则、工具手册、报告模板，以及研报 PPT 生成器 `scripts/build-deck.mjs`。
- **MCP 服务** `mcp/`：十五个工具，零依赖，只需要 Node.js 20 以上。

| 工具 | 作用 |
|---|---|
| `stock_snapshot` | 一次取全一只股票的研究底稿并做系统初评，是分析的入口 |
| `stock_search` | 按代码、名称、拼音查标的 |
| `stock_quote` | 行情快照，一次最多十只 |
| `stock_history` | 价格历史及收益、回撤、波动率、均线、相对强弱统计 |
| `stock_market` | 三个市场的指数，A 股的涨跌家数、成交额、行业榜单 |
| `stock_peers` | A 股同业对比 |
| `stock_financials` | 财务数据与会计质量检查 |
| `stock_valuation` | 市盈率、市净率的历史分位 |
| `stock_consensus` | A 股卖方一致预期 |
| `stock_ownership` | A 股股东与筹码 |
| `stock_dividends` | 分红与股息率 |
| `stock_news` | 新闻、公告、业绩预告 |
| `stock_valuation_model` | 现金流折现、股利折现、反推、倍数、PB-ROE、情景 |
| `stock_scorecard` | 评分卡定稿 |
| `stock_position_plan` | 仓位方案 |

## 使用

安装后新建任务，选中这个技能，或者直接说「帮我分析一下贵州茅台」「我拿着宁德时代，要不要减仓」「AAPL 和 NVDA 买哪个」。

报告默认写到工作区的 `stock-reports/`。

## 配置

**美股需要先填一个联系邮箱。** 美股财务数据取自美国证监会的公开接口，对方要求请求方声明联系方式。在插件设置里把「SEC 联系邮箱」填成你自己的邮箱即可。不填时 A 股、港股完全可用，美股只有行情、价格统计和新闻。

## 数据来源与联网说明

插件本身不内置任何行情或财务数据，全部在运行时从公开接口取：

| 用途 | 访问的主机 |
|---|---|
| 行情、K 线、联想搜索 | `push2.eastmoney.com`、`push2his.eastmoney.com`、`searchapi.eastmoney.com` |
| 财务指标、三大报表、估值、股东、分红 | `datacenter.eastmoney.com`、`datacenter-web.eastmoney.com`、`emweb.securities.eastmoney.com` |
| 研报、公告、新闻 | `reportapi.eastmoney.com`、`np-anotice-stock.eastmoney.com`、`search-api-web.eastmoney.com` |
| 美股财务 | `www.sec.gov`、`data.sec.gov`（仅在分析美股时） |

- 都是免费公开接口，不需要密钥。
- 联系邮箱只会出现在发往 SEC 的请求头里，不发给其他主机，不写入任何文件。
- MCP 服务不写文件，不下单，不接触任何账户。技能运行时会在工作区里生成报告和 PPT。
- 请求有排队限速和内存缓存，行情类缓存十五秒到半小时。

## 已知限制

- 这些公开接口不是正式开放接口，可能变更或限流。接口变更时工具会报「连接数据源失败」或「接口可能已变更」。
- 港股和美股的估值分位是估算的：按已披露的盈利和净资产逐日回算，不是现成的数据。
- 港股美股没有卖方预期和股东数据，评分卡的对应维度留空。
- 新闻是关键词检索，只有标题和摘要，关键事件要打开原文。
- 财务红旗是固定规则的初筛，审计意见、关联交易、对外担保等只有公告原文里才有。

## 本插件不提供投资建议

它给的是基于公开数据的研究分析和决策框架。结论由使用者的判断决定，工具不保证收益。

## 开发

```bash
npm test     # 离线测试，不联网
npm run smoke  # 联网冒烟，访问真实数据源
```

数据接口的字段和坑记在 `mcp/lib/em.mjs` 顶部的注释里，改接口先看那里。
