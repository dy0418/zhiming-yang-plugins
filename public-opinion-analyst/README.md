# 舆情分析专家（public-opinion-analyst）

Cursor 插件：把网上零散、真假混杂的讨论，整理成决策者能快速看懂的舆情判断，并落成可以拿去汇报的文件。

## 能做什么

- 舆情速报：突发事件的一页纸研判（结论、时间线、态势、风险等级、建议动作）
- 专项报告与日报周报：传播、议题、情感、人群、影响五个维度的分析
- 应对建议：要不要回应、谁来回应、口径与声明文稿、媒体追问清单
- 事前风险预判：新品发布、涨价、裁员等事项上线前的风险点与预案
- 复盘报告：舆情节点与处置节点并排，评估处置效果

## 产物

报告类任务默认在工作区的 `yuqing-reports/` 目录生成两个同名的文件：

- `<日期>-<主体>-yuqing-report.md`：完整报告
- `<日期>-<主体>-yuqing-report.pptx`：用于汇报的 PPT，由 `scripts/build-deck.mjs` 按固定版式生成

生成 PPT 需要 Node.js 和 pptxgenjs（`npm install -g pptxgenjs`）。缺少时只生成 Markdown，并说明原因。

## 结构

```text
public-opinion-analyst/
├── .cursor-plugin/plugin.json
├── README.md
└── skills/public-opinion-analyst/
    ├── SKILL.md                    工作流程与诚实规则
    ├── scripts/
    │   └── build-deck.mjs          deck JSON → .pptx
    └── references/
        ├── methodology.md          生命周期、传播、议题、情感、风险评分表
        ├── collection-guide.md     检索词构造、平台可得性、信源分级
        ├── response-playbook.md    回应原则、口径骨架、分级行动清单
        ├── report-templates.md     速报、专项报告、日报周报、复盘、事前预判
        ├── deck-guide.md           PPT 的字段、提炼原则与生成流程
        └── deck-example.json       deck JSON 的完整示例（虚构案例）
```

## 使用

安装后新建任务，直接描述需求，例如「分析一下某品牌最近一周的舆情，出一份速报」；也可以在输入框的技能选择器里选中本技能。

## 数据说明

本插件不连接舆情监测系统，数据来自公开的联网检索，或用户提供的内容。报告中的占比都是样本口径，并注明样本量；无法覆盖的平台会在「数据来源与局限」中列明。插件本身不发起网络请求、不执行命令、不写工作区以外的文件。
