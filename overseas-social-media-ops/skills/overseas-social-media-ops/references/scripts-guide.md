# 脚本用法

四个脚本都在技能目录的 `scripts/` 下，只依赖 Node 自带模块，不用装任何包。在项目的根目录运行，路径里有空格就加引号：

```shell
node "<技能目录>/scripts/analyze.mjs" ...
```

自测：`node "<插件目录>/test/smoke.mjs"`，会用示例文件把四个脚本各跑一遍。

没有 Node 时：表格和日历手工写，算术逐步列出来，项目状态直接改 `project.json`。

| 脚本 | 做什么 | 产物 |
|---|---|---|
| `analyze.mjs` | 分析后台导出的内容数据 | `<前缀>.md`，可选 `.xlsx` 和 `.json` |
| `calendar.mjs` | 生成并检查内容日历 | `calendar.md` 和 `calendar.xlsx` |
| `revenue.mjs` | 算收入和变现门槛的进度 | `<前缀>.md` |
| `ops.mjs` | 管理项目的进度 | 改动 `project.json`，结果打印在屏幕上 |

脚本的输出是底稿，不是结论。写进用户文件之前，先读输出末尾的口径说明和提示。

## 一、analyze.mjs：内容表现分析

```shell
node analyze.mjs <导出的 csv 或 xlsx> [--platform youtube] [--sheet 表名] [--map 字段=列名] [--out 输出前缀] [--xlsx] [--json]
```

- 第一行是表头，一行一条内容。支持 CSV 和 XLSX，能读 Excel 导出的文件。
- `--platform`：导出文件里没有平台这一列时，用来说明这是哪个平台。
- `--sheet`：xlsx 里有多个工作表时，指定读哪一个。
- `--map 字段=列名`：自动识别对不上时手动指定，可以写多次。

**能识别的字段。** 英文和中文的常见列名都能自动对上，包括 YouTube Studio 的导出格式。

| 字段 | 含义 | 常见列名举例 |
|---|---|---|
| `title` | 标题 | Video、标题 |
| `url` | 链接 | url、链接 |
| `published` | 发布日期 | Video publish time、发布时间 |
| `platform` | 平台 | platform、平台 |
| `pillar` | 内容支柱 | pillar、主题（导出里通常没有，自己加一列） |
| `format` | 形式 | format（填 short、long、carousel 等，自己加一列） |
| `duration_s` | 时长 | duration、时长（秒或分:秒） |
| `views` | 观看次数，必需 | Views、播放量 |
| `avg_view_s` | 平均观看时长 | Avg view duration |
| `watch_time_h` | 观看时长（小时） | Watch time (hours) |
| `likes` `comments` `shares` `saves` | 点赞、评论、分享、收藏 | |
| `subs_gained` | 这条内容带来的新增订阅 | Subscribers、涨粉 |
| `impressions` `ctr` | 曝光次数、曝光点击率 | Impressions、Impression click-through rate |
| `revenue` | 收益 | revenue、收益 |

算出来的指标：留存率、互动率、分享率、评论率、收藏率、关注转化率、每千次观看的收益。互动率至少要有点赞和评论两列才算。

**输出。** 指标汇总（中位数和四分位，不用平均数）；最好和最差的各五条；内容明细；按平台、形式、支柱、发布日的分组对比；趋势；诊断信号；口径说明。分组至少三条才参与对比。

**诊断信号的阈值**是经验参考值，不是平台的标准，可以用 `--ctr-floor`、`--ret-floor`、`--conv-floor` 调整；`--min-group`、`--min-signals` 调整样本的门槛。日期的日和月分不清时，用 `--date-format dmy` 或 `mdy`。

例：

```shell
node analyze.mjs "08-review/youtube-export.csv" --platform youtube --out "08-review/2026-12-13-analysis" --xlsx
node analyze.mjs data.csv --map views=播放量 --map published=发布日期
```

## 二、calendar.mjs：内容日历

```shell
node calendar.mjs <calendar.json> [--dir 输出目录] [--tz 运营团队所在时区]
```

日历 JSON 的字段：

| 字段 | 说明 |
|---|---|
| `title` | 日历标题 |
| `timezone` | 受众所在的时区，如 `America/New_York`。所有时间都按它算 |
| `operatorTimezone` | 运营团队所在的时区，可选。也可以用 `--tz` |
| `start` | 第一周的第一天，`YYYY-MM-DD` |
| `weeks` | 一共几周，默认 4 |
| `cadence` | 每周计划的条数。键是平台，或「平台:形式」，如 `{"tiktok": 3, "youtube:long": 1}`。同一个平台只能用一种写法 |
| `items` | 内容列表，见下表 |

`items` 里每一条：

| 字段 | 说明 |
|---|---|
| `platform` | `youtube`、`tiktok`、`instagram`、`facebook`、`threads`、`x`、`linkedin`、`pinterest`、`snapchat`、`reddit`、`twitch` 等 |
| `format` | `short`、`long`、`carousel`、`image`、`text`、`live`、`story` |
| `title` | 选题或标题，用目标市场的语言 |
| `week` 和 `day` | 第几周、星期几。`day` 用 `Mon` 到 `Sun`，或 `周一` 到 `周日`。也可以改用 `date` 直接写日期 |
| `time` | 发布时间，`HH:MM`，24 小时制，按 `timezone` |
| `pillar` `hook` `owner` `notes` | 支柱、开头的一句话、负责人、备注，都可省略 |
| `status` | `idea`、`outline`、`script`、`filmed`、`edited`、`scheduled`、`published`、`repurposed` |

**检查。** 日期越界、同一个平台同一时间的冲突、缺少必填项，这些会报错并且不生成文件。每周的条数和计划不一致、同一天排得太多、平台或形式不在常用列表里，这些是提示，会写在日历的末尾。

**输出。** `calendar.md` 按周列表；`calendar.xlsx` 有「日历」和「周排期」两张表，可以筛选。写了运营团队的时区时，每个时间后面会括号列出换算后的时间。

例：

```shell
node calendar.mjs "04-content-plan/calendar.json" --dir "04-content-plan"
```

完整示例：`examples/calendar-example.json`。

## 三、revenue.mjs：收入与门槛进度

```shell
node revenue.mjs <revenue.json> [--out 输出前缀]
```

```json
{
  "currency": "USD",
  "now": { "subs": 860, "watch_hours_12m": 3100 },
  "pace": { "months": 3, "subs": 480, "watch_hours_12m": 1900 },
  "milestones": [
    { "name": "某平台的广告分成", "any": [ { "subs": 1000, "watch_hours_12m": 4000 } ] }
  ],
  "streams": [ ... ]
}
```

- `now` 是当前值，`pace` 是最近 `months` 个月的增量。两边的指标名要一样，脚本对不上会提示。
- `milestones` 里 `any` 的每一组是一个完整的条件，组与组之间是「或」，组内是「且」。门槛从 `platform-facts.md` 取，并且核验过。
- `streams` 的每一项有 `name`、`type` 和对应的数字。都是每月的口径。

| `type` | 收入方式 | 需要的字段 |
|---|---|---|
| `views` | 按播放量分成 | `views`、`rpm` |
| `sponsor` | 品牌合作 | `deals`、`views_per_deal`、`cpm` |
| `affiliate` | 联盟佣金 | `clicks`、`cvr`、`order_value`、`commission` |
| `product` | 自有产品 | `units`、`price`、`cost`、`fee_rate` |
| `membership` | 会员 | `members`、`price`、`platform_fee` |
| `fixed` | 直接给金额 | `amount` |

`rpm`、`cpm`、`amount` 可以写成 `[低, 高]` 的范围。比例可以写 `0.02`，也可以写 `2%`。

**输出。** 每项收入的计算口径和金额、合计和年化、单一来源过高的提示、每个门槛的当前进度和预计达成时间、所有的假设。

完整示例：`examples/revenue-example.json`。

## 四、ops.mjs：项目进度

| 命令 | 作用 |
|---|---|
| `init <项目目录> --name "<名称>" [--stage cold-start]` | 新建项目和全部子目录 |
| `status [项目目录]` | 看某个项目的进度；不带目录时列出所有项目 |
| `done <项目目录> <环节 id>` | 标记完成，会检查必需的产物 |
| `reopen <项目目录> <环节 id>` | 改回待办，后面已完成的环节标成需重做 |
| `stage <项目目录> <阶段>` | 记录周期阶段 |
| `decide` `assume <项目目录> --note "<内容>"` | 记录决策和假设 |

环节的 id：`brief`、`positioning`、`platform`、`content-plan`、`production`、`distribution`、`monetization`、`review`、`plan`、`scale`。

周期阶段：`prepare`、`cold-start`、`growth`、`monetize`、`plateau`、`matrix`。

没有 Node 时，手工建目录，`project.json` 照这个样子写：

```json
{
  "name": "<项目名称>",
  "lifecycle": "cold-start",
  "stages": { "brief": { "state": "done", "at": "2026-12-13 10:00", "note": "" } },
  "decisions": [],
  "assumptions": []
}
```

`state` 用 `todo`、`done`、`stale`、`skipped`。
