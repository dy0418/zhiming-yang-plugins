# 考研报考决策专家（kaoyan-baokao-advisor）

Cursor 插件：在「先报后考、只有一个志愿」的规则下，帮考研人把报哪个学校、哪个专业想清楚，并把分析落成能拿去商量、留档的文件。

## 能做什么

- 报考决策报告：逐校采集历年数据，以复试线、录取边缘分、稳妥分为锚点估计录取把握，给出首选、带切换条件的备选、目标分数拆解和预案
- 几个学校比较、单校速评
- 调剂预案：按当年的招生工作管理规定做资格预检
- 报名前复核清单
- 查国家线（内置 2024 至 2026 年）、解释专业代码（2022 年版学科目录，181 个一级学科和专业学位类别）

## 产物

报告类任务默认在工作区的 `kaoyan-baokao/<日期>-<考生>-baokao/` 目录生成：

- `baokao-report.md`：完整报告
- `baokao-report.pptx`：汇报用的 PPT，由 `scripts/build-deck.mjs` 按固定版式生成
- `pool.json`、`baokao-report.deck.json`：测算的输入和 PPT 的规格

生成 PPT 需要 Node.js 和 pptxgenjs（`npm install -g pptxgenjs`）。缺少时只生成 Markdown，并说明原因。

## 结构

```text
kaoyan-baokao-advisor/
├── .cursor-plugin/plugin.json
├── package.json
├── README.md
├── test/                          自测
└── skills/kaoyan-baokao-advisor/
    ├── SKILL.md                   工作流程与诚实规则
    ├── data/
    │   ├── disciplines.json       研究生教育学科专业目录（2022年）
    │   └── national-lines.json    2024 至 2026 年国家线
    ├── scripts/
    │   ├── analyze.mjs            国家线、专业代码、报考池定位、分段录取率、调剂预检
    │   ├── build-deck.mjs         deck JSON → .pptx
    │   └── lib/                   参数、规则查询、估计模型
    └── references/
        ├── exam-rules.md          规则底座，条文带〔核〕〔转〕〔待核〕标签
        ├── data-collection-guide.md
        ├── methodology.md
        ├── input-spec.md          输入文件规格
        ├── pool-example.json      报考池示例（虚构）
        ├── adjust-example.json    调剂预检示例（虚构）
        ├── report-templates.md
        ├── deck-guide.md
        └── deck-example.json      PPT 规格示例（虚构）
```

## 使用

安装后新建任务，直接描述需求，例如「我是计算机专业的，想考学硕，模考 340 分左右，城市限成都和西安，帮我分析报哪个学校」；也可以在输入框的技能选择器里选中本技能。

## 数据说明

内置的两份数据来自官方原文：学科目录是学位〔2022〕15号的附件，国家线是教育部 2024 至 2026 年发布的表，都逐行核对过。除此之外，插件不内置任何学校的招生数据，报考分析用到的复试线、录取人数等都由技能在运行时从官网采集，或由用户提供。报告里的录取把握是模型估计，带区间和假设。规则条文核对于 2026-12-13，对应《2027年全国硕士研究生招生工作管理规定》；规定每年重新印发，其他年度需要联网核对。插件本身不发起网络请求、不执行命令、不写工作区以外的文件。
