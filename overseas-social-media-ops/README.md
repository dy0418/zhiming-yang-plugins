# 海外自媒体全链路运营专家（overseas-social-media-ops）

Cursor 插件：把一个想出海的账号或品牌，做成一套照着就能执行的运营方案，每个环节都落成文件。

## 能做什么

- **全链路**：建档与调研、定位与人设、平台组合与账号搭建、内容支柱与选题库、内容日历、脚本与发布包、发布与冷启动、互动与社群、变现设计、数据复盘、方案汇总，外加可选的矩阵化与风险预案。
- **全周期**：先判断账号处在筹备、冷启动、增长、变现、平台还是矩阵阶段，同一个环节按阶段做不同的事。
- **只跑一段**：选平台、出选题、排期、写一条脚本、分析后台数据、算收入和门槛进度、处理平台警告，都可以单独做。
- **带日期的事实与合规**：平台门槛、分成、规格都标了核验日期和可信度；披露、音乐版权、未成年人、AI 内容、抽奖、隐私各有一节。

只做海外平台。抖音、小红书、视频号的国内账号不适用。

## 产物

一个账号或品牌一个项目，放在工作区的 `overseas-social-ops/<项目>/` 下：

```text
overseas-social-ops/<项目>/
├── project.json            环节进度、周期阶段、决策与假设
├── 01-brief/               账号档案、市场与对标调研、账号体检
├── 02-positioning/         定位与人设
├── 03-platform/            平台组合、账号搭建清单
├── 04-content-plan/        内容支柱、选题库、calendar.md 与 calendar.xlsx
├── 05-production/          每条内容一个目录：脚本、标题、封面、文案、发布信息
├── 06-distribution/        分发与社群计划
├── 07-monetization/        变现设计、收入测算
├── 08-review/              指标与目标、每次的复盘、分析底稿
├── 09-plan/                运营方案，需要时加 PPT
└── 10-scale/               规模化与风险预案、警告处置记录
```

面向观众的文案用目标市场的语言写，说明用用户的语言写。

## 结构

```text
overseas-social-media-ops/
├── .cursor-plugin/plugin.json
├── README.md
├── test/smoke.mjs                     自测
└── skills/overseas-social-media-ops/
    ├── SKILL.md                       主流程：任务分流、周期判断、九个环节、底线
    ├── scripts/
    │   ├── ops.mjs                    项目进度：init、status、done、reopen、stage
    │   ├── calendar.mjs               日历 JSON → Markdown 和 Excel，检查冲突与频率
    │   ├── analyze.mjs                后台导出的数据 → 指标、分组对比、诊断信号
    │   ├── revenue.mjs                收入与变现门槛的进度测算
    │   └── lib/                       公共模块，含零依赖的 xlsx 读写
    └── references/
        ├── lifecycle.md               全周期：六个阶段、一条内容的旅程、日常节奏
        ├── 01-brief.md … 10-scale.md  各环节的手册与完成标准
        ├── platform-facts.md          平台事实表，带核验日期与可信度
        ├── compliance.md              合规红线
        ├── scripts-guide.md           脚本用法与输入格式
        └── examples/                  日历、数据、收入三个示例文件
```

## 使用

安装后新建任务，直接描述需求，例如：

- 「我们是个做户外储能的品牌，想在北美做 YouTube 和 TikTok，帮我出一套方案」
- 「这是 YouTube 后台导出的数据，帮我复盘一下最近三个月」
- 「帮我把这条长视频的要点改成三条 TikTok 脚本」

也可以在输入框的技能选择器里选中本技能。

## 运行条件

脚本需要 Node.js，不用装任何包。没有 Node 时，文件照常写成 Markdown，表格和日历手工整理。

自测：

```shell
node test/smoke.mjs
```

## 数据说明

本插件不连接任何平台的接口。数据来自用户导出的后台表格和联网检索。多数平台的内容搜索引擎抓不到，对标账号的数字需要用户从页面上提供。

`references/platform-facts.md` 核验于 2026-12-13。平台规则会变，而且常有已公布、尚未生效的新规，使用前按文件里的要求复核。插件本身不发起网络请求（联网检索由宿主的检索工具完成），不执行工作区以外的命令，不写工作区以外的文件。
