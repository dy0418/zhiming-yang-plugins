# 舆情报告 PPT

本文件用于流程第 7 步里「生成 PPT」的部分。目标是让每次运行都得到一份版式统一、结论先行的 `.pptx`，而不是每次现写一遍绘图代码。

## 1. 什么时候做

- 报告类产出（速报、专项报告、日报周报、复盘、事前风险预判）：默认做。
- 只要应对建议或口径文稿：默认不做，用户要拿去汇报时再做。
- 用户明确说先不用文件：跳过。

## 2. 流程

1. 先把 Markdown 报告定稿。PPT 是报告的提炼，不要边写边排版。
2. 把报告提炼成 deck JSON（字段见第 3 节），存成与报告同名的 `.deck.json`。可以从 `deck-example.json` 复制一份再改。
3. 运行生成器：

   ```shell
   node "<本技能目录>/scripts/build-deck.mjs" <报告>.deck.json -o <报告>.pptx
   ```

4. 处理生成器打印的每一条「提示」。文字放不下就回去精简 JSON 里的文案，不要忽略，也不要为了塞进去而删掉样本量或来源。总分与风险等级不一致的提示，如果确有依据（比如分数是给某个苗头议题的试打分），在 `risk.upgradeNote` 里写清楚即可。
5. 渲染检查，一次就够：把 `.pptx` 转成图片逐页看。环境里有演示文稿技能（如 presentations:pptx）时，按它的渲染步骤做。重点看三件事：文字有没有溢出或被遮挡，表格有没有超出页面，每一页有没有一个清楚的焦点。文案的问题改 JSON，版式本身的问题才改生成器。
6. 交付：在对话里给出 Markdown 和 PPT 两个文件的链接，加上三五句结论。

## 3. deck JSON 的字段

完整示例见同目录的 `deck-example.json`（虚构案例）。

| 字段 | 必填 | 内容 |
|---|---|---|
| `meta.subject` | 是 | 分析对象，如「小米」 |
| `meta.asOf` | 是 | 截止时间，如 `2026-12-12` |
| `meta.reportType` | | 「速报」「专项分析报告」等，显示在封面和页脚 |
| `meta.period` | | 报告期间 |
| `meta.headline` | | 封面主标题，用 `\n` 分成两行。写判断，不写对象名 |
| `meta.preparedBy` | | 制作者，显示在封面 |
| `risk.level` | 是 | `red`、`orange`、`yellow`、`blue` |
| `risk.scores` | 建议 | 六个维度的得分，各 0 到 3，顺序与评分表一致。可以只写数字，也可以写带 `note` 的对象；`estimated: true` 标记估计分，幻灯片上会加星号和脚注 |
| `risk.trend` | | 趋势 |
| `risk.confidence`、`risk.confidenceNote` | | 置信度及其说明 |
| `risk.subject` | | 评级对象。分数常常只针对最高风险的那一个议题，要写明 |
| `risk.upgradeNote` | | 升级条款的说明 |
| `summary.items` | 是 | 3 到 5 条核心结论，每条一个 `lead`（导语）加一句 `text` |
| `timeline.items` | 建议 | 节点：`date`、`label`、`kind`、`source`。`kind` 取 `first`（首发）、`peak`（引爆）、`response`（主体方回应）、`background`（背景）、`other` |
| `topics.items`、`topics.note` | | 议题表：`name`、`type`、`heat`、`stance`、`view`。`note` 是议题演变与漂移的说明 |
| `sentiment` | | 样本达到 30 条时给 `n`、`positive`、`neutral`、`negative`，生成占比条。不足 30 条时不给这四个数，改用 `note` 写明不给百分比的原因。另有 `verdict`、`emotions`（`name`、`tone`、`note`）、`anomaly`、`quotes`（`text`、`where`） |
| `stakeholders.items` | | `name`、`stance`、`power` |
| `scenarios.basis`、`scenarios.items` | | 三个情景，各含 `name`、`condition`、`outcome`、`signals` |
| `actions.verdict`、`actions.items`、`actions.redlines` | | 要不要回应的判断；按 `horizon` 分组的动作；红线 |
| `sources` | 部分必填 | `method`、`covered`、`sample`、`pending`、`excluded`，以及必填的 `notCovered` |
| `evidence.items` | | `index`、`date`、`point`、`grade`、`source`、`url` |

页面按这个顺序生成，缺哪一段就跳过哪一页：

封面 → 核心结论 → 关键时间线 → 议题全景 → 网民情感 → 利益相关方 → 风险评级 → 走向推演 → 建议动作 → 数据来源与局限 → 证据表

证据表超过 9 行会自动分页。

## 4. 把报告提炼成幻灯片

幻灯片不是把 Markdown 搬进方框。提炼时遵守下面几条：

- **标题写判断，不写栏目名。** 「六个议题：新品话题最热，口碑争议最伤」能让人立刻知道结论；「议题分析」不能。每一页的标题都是这一页要说的那句话。
- **一页只说一件事。** 核心结论 3 到 5 条；时间线不超过 10 个节点；议题不超过 6 行；代表观点不超过 3 条。内容多了就合并或舍弃，不要缩小字号硬塞。
- **导语短，说明只给一句。** 核心结论的 `lead` 控制在 18 字以内，`text` 控制在 36 字以内。表格单元格里，议题名 13 字以内，类型 4 个字。
- **数字的规矩不变。** 占比必须带样本量，样本不足 30 条就不画占比图，改用定性结论并在页面上写明原因。幻灯片上出现的每个数字，都要能在 Markdown 报告或证据表里找到。
- **保留不确定性。** 待核实的条目在幻灯片上同样标「待核实」。不要因为幻灯片要简洁就把限定词删掉。
- **结尾的「数据来源与局限」页不能省。** 它是整份报告可信度的说明。

## 5. 生成器不可用时

- 提示找不到 pptxgenjs：运行 `npm install -g pptxgenjs`。生成器会自动到全局 npm 目录里找，不需要设置模块路径。
- 没有 Node，或装不上依赖：调用环境里的演示文稿技能，按第 3 节的页面顺序手工生成。在 pptxgenjs 里，柱形加折线的组合图在部分渲染器下会丢掉折线，走势图用单一图型或形状来画。
- 连演示文稿技能也没有：只交付 Markdown，并在对话里说明 PPT 没有生成的原因。

不要为此重写一个生成器。版式问题改 `build-deck.mjs`，改完用 `deck-example.json` 重新生成一遍，确认十页都正常。
