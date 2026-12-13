# 方案 PPT

用于阶段 09。目标是让每次运行都得到一份版式统一、结论先行的《IP 打造方案》`.pptx`，而不是每次现写一遍绘图代码。

## 1. 流程

1. 先把 `ip-plan.md` 定稿。PPT 是它的提炼，不要边写边排版。
2. 把总纲提炼成 deck JSON（字段见第 2 节），存成 `09-plan/ip-plan.deck.json`。可以从同目录的 `deck-example.json` 复制一份再改。
3. 运行生成器：

   ```shell
   node "<本技能目录>/scripts/build-deck.mjs" <ip-plan.deck.json> -o <ip-plan.pptx>
   ```

4. 处理生成器打印的每一条「提示」。文字放不下就回去精简 JSON 里的文案，不要忽略。
5. 渲染检查，一次就够：把 `.pptx` 转成图片逐页看。环境里有演示文稿技能（如 presentations:pptx）时，按它的渲染步骤做。重点看三件事：文字有没有溢出或被遮挡，表格有没有超出页面，每一页有没有一个清楚的焦点。文案的问题改 JSON，版式本身的问题才改生成器。
6. 交付：在对话里给出 `ip-plan.md` 和 `ip-plan.pptx` 的链接，加上三五句结论。

## 2. deck JSON 的字段

完整示例见同目录的 `deck-example.json`（虚构案例）。

| 字段 | 必填 | 内容 |
|---|---|---|
| `meta.name` | 是 | IP 名，显示在封面和页脚 |
| `meta.date` | 是 | 方案日期，如 `2026-12-13` |
| `meta.tagline` | 建议 | 一句话定位，显示在封面右侧 |
| `meta.period` | | 方案覆盖的周期，如「前 90 天」 |
| `meta.platforms` | | 平台，显示在封面 |
| `meta.author`、`meta.note` | | 制作者；封面上的小字说明 |
| `overview.items` | 是 | 五要素各一条：`key`（定位、人设、内容、流量、变现）、`lead`（一句导语）、`text`（一句说明） |
| `profile.strengths`、`profile.gaps` | | 自身优势和短板，各二到四条 |
| `profile.resources` | | 可投入的资源：`label` 加 `value`，最多四项 |
| `research.verdict`、`research.note` | | 赛道的一句话判断；来源与局限 |
| `research.benchmarks` | | 对标账号表：`name`、`platform`、`scale`、`format`、`takeaway`，最多八行。数字要带来源，查不到的写「量级未核实」 |
| `positioning.audience`、`problem`、`edge` | | 为谁、解决什么、凭什么是我，各一句 |
| `positioning.oneLiner` | 建议 | 一句话定位 |
| `positioning.names` | | 账号名候选 |
| `persona.identity`、`style` | | 一句话身份；说话方式 |
| `persona.traits` | | 性格词，三到五个 |
| `persona.memory` | | 记忆点，最多五条 |
| `persona.redlines` | | 人设红线 |
| `accounts.rows` | | 三个平台各一行：`platform`、`name`、`bio`（可用 `\n` 分行）、`visual`（头像与背景） |
| `pillars.items`、`pillars.note` | | 内容支柱：`name`、`share`（百分比，合计 100）、`purpose`、`sample`（一个代表选题） |
| `calendar.rows` | | 按周：`week`、`douyin`、`xhs`、`channels`，单元格可用 `\n` 分行 |
| `launch.items` | | 首发内容：`title`、`platform`、`hook`（开头怎么说），最多六条 |
| `distribution.cadence`、`distribution.note` | | 发布节奏；补充说明 |
| `distribution.items` | | 按阶段分组：`stage`、`actions`（二到三条） |
| `monetization.tiers` | | 产品阶梯：`name`、`product`、`price`、`goal`，三层 |
| `monetization.path`、`monetization.note` | | 转化路径的各个步骤；说明 |
| `metrics.northStar` | | 北极星指标 |
| `metrics.items` | | `metric`、`target30`、`target90`。目标是设定值，不是预测 |
| `metrics.milestones` | | 阶段里程碑 |
| `roadmap.items` | | 路线图：`date`、`label`、`kind`（`start`、`milestone`、`check`、`other`），最多八个节点 |
| `risks.items` | | `risk`、`response`，最多六行 |
| `actions.items`、`actions.redlines` | | 按 `horizon` 分组的行动；红线 |
| `assumptions.items`、`assumptions.sources` | | 待本人确认的假设；信息来源与局限 |

页面按这个顺序生成，缺哪一段就跳过哪一页：

封面 → 方案速览 → 自身盘点 → 赛道与对标 → 定位 → 人设 → 账号搭建 → 内容支柱 → 三十天内容日历 → 首发内容 → 分发与冷启动 → 变现设计 → 指标与目标 → 九十天路线图 → 风险与应对 → 下一步行动 → 待本人确认的假设

## 3. 把方案提炼成幻灯片

幻灯片不是把 Markdown 搬进方框。提炼时遵守下面几条：

- **标题写判断，不写栏目名。** 「三根支柱：面试官视角是主角」能让人立刻知道结论；「内容支柱」不能。每一段都可以用自己的 `title` 覆盖默认标题。
- **一页只说一件事。** 速览五条；对标不超过八行；路线图不超过八个节点；首发内容不超过六条。内容多了就合并或舍弃，不要缩小字号硬塞。
- **导语短，说明只给一句。** 速览的 `lead` 控制在 14 字以内，`text` 控制在 40 字以内。
- **数字的规矩不变。** 对标的粉丝量要么有来源，要么写「量级未核实」。目标写明是设定值。幻灯片上出现的每个数字，都要能在项目文件里找到。
- **保留不确定性。** 待确认的假设不要因为幻灯片要简洁就删掉限定词。
- **结尾的「待本人确认的假设」页不能省。** 它说明这份方案里哪些是代为设定的。

## 4. 生成器不可用时

- 提示找不到 pptxgenjs：运行 `npm install -g pptxgenjs`。生成器会自动到全局 npm 目录里找，不需要设置模块路径。
- 没有 Node，或者装不上依赖：调用环境里的演示文稿技能，按第 2 节的页面顺序手工生成。
- 连演示文稿技能也没有：只交付 Markdown，并在对话里说明 PPT 没有生成的原因，然后用 `done plan --allow-missing --note "<原因>"` 记录。

不要为此重写一个生成器。版式问题改 `build-deck.mjs`，改完用 `deck-example.json` 重新生成一遍，确认每一页都正常。
