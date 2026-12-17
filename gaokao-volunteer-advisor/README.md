# 高考志愿填报专家（gaokao-volunteer-advisor）

Cursor 插件：为考生和家庭做高考志愿填报的定位、选校选专业、排表与决策，并落成可以照着填的志愿表、讲清依据的方案报告和给家庭会议用的演示文稿。

## 能做什么

- **定位**：用一分一段表把今年的分数和位次换算成近几年的等效分，用线差法交叉核对。
- **录取概率**：按近三年的录取位次（结合招生计划的变化）估算每个院校专业组或专业的录取概率，划定冲、稳、保、垫。
- **整表模拟**：按平行志愿「分数优先、遵循志愿、一轮投档」的规则模拟整张表，给出滑档、退档、被调剂的概率和最可能的落点，并检查重复志愿、超出志愿数、保底不足、顺序倒挂、概率断层等问题。
- **审一张表**：资格、规则、结构三层清单，逐项核对。
- **方案比选**：按院校平台、学科实力、专业内涵、就业出口、深造机会、城市、成本、个人适配八个维度打分比较，并检验结论经不经得起权重和打分的扰动，给出反超条件。
- **分析与建议**：院校与专业怎么看、专业方向速查、怎样在几轮对话里弄清一个考生、各省政策与特殊类型招生的要点。

## 产物

完整方案默认生成在工作区的 `gaokao-plans/<YYYY-MM-DD>-<省份>-<位次>/` 下：

- `gaokao-plan.xlsx`：志愿表，附风险核对、定位换算、数据来源、口径说明四张表。由 `scripts/build-plan.mjs` 生成，不依赖第三方包。
- `gaokao-report.md`：方案报告。
- `gaokao-report.pptx`：汇报用的演示文稿，由 `scripts/build-deck.mjs` 按 deck JSON 生成。

中间数据放在同目录的 `data/` 里。生成 PPT 需要 Node.js 和 pptxgenjs（`npm install -g pptxgenjs`）。缺少时只生成 Excel 和 Markdown，并说明原因。

## 结构

```text
gaokao-volunteer-advisor/
├── .cursor-plugin/plugin.json
├── package.json
├── README.md
├── test/
│   └── run.test.mjs                      自测
└── skills/gaokao-volunteer-advisor/
    ├── SKILL.md                          工作流程与规则
    ├── scripts/
    │   ├── rank-convert.mjs              位次换算与线差法核对
    │   ├── assess.mjs                    录取概率、梯队、整表模拟、结构检查
    │   ├── decide.mjs                    多准则比选与敏感性检验
    │   ├── build-plan.mjs                估算结果 → 志愿表 .xlsx
    │   ├── build-deck.mjs                deck JSON → .pptx
    │   └── lib/                          共用模块（命令行、统计、一分一段表、ZIP、xlsx）
    ├── references/
    │   ├── rules-and-policy.md           志愿模式、各省对照表、平行志愿、特殊类型招生
    │   ├── locating-and-probability.md   定位与概率的方法、口径、脚本输入格式
    │   ├── data-collection.md            要什么数据、从哪取、口径上的坑
    │   ├── college-and-major-analysis.md 院校与专业怎么分析
    │   ├── major-families.md             十二个门类的专业速查
    │   ├── career-fit.md                 怎样弄清一个考生
    │   ├── decision-model.md             比选的维度、打分口径与结果解读
    │   ├── risk-checklist.md             资格、规则、结构三层风险清单
    │   ├── report-templates.md           五种任务的报告模板
    │   └── deck-guide.md                 PPT 的字段、提炼原则与生成流程
    └── examples/                         虚构的示例输入（定位、志愿、比选、deck JSON）
```

## 使用

安装后新建任务，直接描述需求，例如「四川物理类 612 分、位次 10100，帮我出一份志愿表」「帮我看看这样填行不行」「这两个学校怎么选」；也可以在输入框的技能选择器里选中本技能。

## 自测

在插件目录运行 `npm test`（即 `node --test "test/*.test.mjs"`）。不需要网络、密钥或第三方包；装了 pptxgenjs 和 openpyxl 时会多验证生成的演示文稿和工作簿。

## 数据说明

本插件不内置任何院校的录取数据，也不连接志愿填报平台。数据来自省教育考试院、阳光高考平台和高校招生网等公开来源，或者用户提供的内容。录取概率是按近年位次做的统计估算，不是承诺；各省的规则以当年的官方文件为准。插件本身不发起网络请求，不写用户指定路径以外的文件。
