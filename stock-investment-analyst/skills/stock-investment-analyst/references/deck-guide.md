# 研报 PPT 字段指南

`scripts/build-deck.mjs` 把一份 deck JSON 转成 16:9 的 PPT，最多十页。完整示例在同目录的 `deck-example.json`（公司与数字都是虚构的），照着它的结构写即可。

```bash
node "<技能目录>/scripts/build-deck.mjs" <报告>.deck.json -o <同名>.pptx
```

没有指定输出时，生成在与 JSON 同一目录下的 `report.pptx`。依赖 pptxgenjs，没有安装时生成器会提示安装命令。

## 各页与对应的字段

| 页 | 内容 | 来自哪些字段 |
|---|---|---|
| 1 封面 | 标题、公司、现价、结论色块 | `meta`、`verdict.action`、`verdict.score`、`verdict.grade`、`verdict.fairValue`、`verdict.buyZone`、`verdict.marginOfSafety` |
| 2 结论 | 左栏是动作与关键数字，右栏是结论要点 | `verdict.items`（最多五条）、`verdict.invalidation` |
| 3 评分卡 | 十个维度的得分条与理由 | `scorecard.items`、`scorecard.note` |
| 4 财务与经营 | 收入与利润柱状图、年度表、单季同比表 | `growth.annual`（最多六年）、`growth.quarters`（最多四个）、`growth.points`（最多三条） |
| 5 财务与经营 | 关键指标、红旗核实表 | `quality.metrics`（最多六项）、`quality.flags`（最多六项）、`quality.notes`（最多两条） |
| 6 估值 | 当前估值指标、三档价值表、价格阶梯、反推 | `valuation.current`（最多四项）、`valuation.models`（最多四个）、`valuation.ladder`、`valuation.implied` |
| 7 情景推演 | 三种情景的概率、目标价、回报与假设 | `scenarios.items`、`scenarios.note`、`scenarios.expected` |
| 8 投资计划 | 计划表、分批、证伪条件、重新评估的时点 | `plan.rows`、`plan.tranches`、`plan.invalidation`、`plan.review`、`plan.note` |
| 9 风险 | 风险、发生时会看到什么、程度 | `risks.items` |
| 10 数据来源与局限 | 深色收尾页 | `sources.method`、`sources.pending`、`sources.notCovered` |

某一部分的字段为空时，对应的页不生成。封面、结论和数据来源这三页必须有。

## 字段说明

**`meta`**（必填）

| 字段 | 说明 |
|---|---|
| `name`、`code` | 公司简称与证券代码，用在每页页脚 |
| `price` | 现价，填数字。价格阶梯要用它标出现价 |
| `priceTime` | 行情时间，如 `2026-12-12 15:00` |
| `reportDate` | 报告日期 |
| `reportType` | 可选，报告类型，默认「投资决策报告」 |
| `horizon` | 可选，投资期限，如 `12 个月` |
| `author` | 可选 |
| `headline` | 封面标题。一句话说清判断，太长时用 `\n` 在合适的位置断行 |

**`verdict`**（必填）

- `action`：买入、逢低买入、持有、观察、减持、回避，六选一，决定封面色块的颜色。
- `score`、`grade`：`stock_scorecard` 算出的总分与等级。
- `fairValue`、`buyZone`、`marginOfSafety`：带单位的文字，如 `55.0 元`、`39.6 – 44.0 元`、`11.6%`。
- `invalidation`：一句话的证伪条件。
- `items`：三到五条要点，每条有 `lead`（一句话的判断）和 `text`（带数字的说明）。

**`scorecard.items`**：十项，每项 `name`、`weight`、`score`（零到五，没有数据填 null）、`note`（理由，带数字）。`scorecard.note` 写和系统初评不一样的地方。

**`growth`**

- `annual`：每年的 `period`、`revenue`、`revenueYoY`、`netProfit`、`netProfitYoY`。金额填带单位的字符串里的数字部分，如 `"86.2"`，单位写在标题里（亿）；同比填百分数的数字，如 `12.3` 或 `-2.2`，生成器自己加正负号。
- `quarters`：按时间倒序，最多四个，每项 `period`、`revenueYoY`、`netProfitYoY`。
- `points`：怎么看这些数字的结论。

**`quality`**：`metrics` 每项 `label`、`value`、`note`（可选，说明小字）；`flags` 每项 `name`、`verdict`，结论里写「正常」「已核实」「未核实」时会有对应的颜色；`notes` 是提示。

**`valuation`**

- `current`：当前估值指标，每项 `label`、`value`。
- `models`：每种口径的 `method`、`bear`、`base`、`bull`（每股价值的数字）。
- `ladder`：价格阶梯，`min`、`max` 是轴的上下端，`buyZone` 是买入区间的两个数，`points` 是每个情景的 `label` 与 `value`（数字）。现价会自动标在轴上。取值用主口径的那一组。
- `implied`：反推的结论，一两句话。
- `lens`：为什么用这个口径。

**`scenarios.items`**：三项，每项 `name`（悲观、基准、乐观）、`prob`（概率的数字）、`target`（目标价）、`returnPct`（对应回报的百分数）、`assumptions`（两到三条关键假设）。

**`plan`**

- `rows`：每项 `label`、`value`，可选 `note`。一般四行：买入区间、仓位、证伪价位、已经持有的怎么办。
- `tranches`：每批的 `label` 与 `value`（价位和比例）。
- `invalidation`：证伪条件，最多五条。
- `review`：重新评估的时点。
- `note`：仓位按什么口径算的，提醒换算。

**`risks.items`**：每项 `risk`、`signal`（发生时会看到什么）、`level`（高、中、低）。

**`sources`**：`method` 写数据取自哪里、截至什么时候；`pending` 列出没有核实的东西；`notCovered` 必填，写没有覆盖到什么。

## 写之前

- 数字、结论和 Markdown 报告保持一致。PPT 是报告的提炼，不要出现报告里没有的判断。
- 文字尽量短。每条要点控制在一两行内，细节留在报告里。
- 生成器提示「文字放不下」时，回头精简内容。不要删掉数据来源和局限。
- 生成后渲染出来看一遍每一页，重点看相邻的两块有没有叠在一起、段落最后一行是不是只剩一个字。
