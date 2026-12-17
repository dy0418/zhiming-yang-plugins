# 海外电商全链路专家（overseas-ecommerce-expert）

Cursor 插件：为跨境电商卖家、工厂和出海品牌做从选品到规模化的全流程顾问，把经营问题变成算得清账、落得了地的决策，并落成可以拿去决策和汇报的文件。

## 能做什么

- 选品评估：五道筛子（需求、竞争、利润、合规与知识产权、物流与供应链）加八维评分卡，给出进入测款、观察、放弃或否决的结论
- 平台与出海方案：比较平台和经营模式，盘点资源，排上线计划
- 利润测算：每件利润、盈亏平衡售价、目标利润对应的售价、可承受的最高广告费率、敏感性表、方案对比
- 合规体检：商标、专利、版权、认证与检测、标签、负责人注册的清单
- Listing 与本地化：关键词、标题、五点、图片脚本、目标市场的本地化
- 补货计划：安全库存、再订货点、建议补货量、占用资金、缺口提示
- 广告投放方案：结构、出价、预算、优化节奏、判定标准
- 运营诊断：各期指标、销售额变化的拆解、按规则找出瓶颈并列出取证清单
- 财税与架构：经营主体、收款、出口退税、目标市场税务的选项与取舍
- 全链路规划：从零开始出海的分阶段路线图

## 产物

默认在工作区的 `ecom-reports/` 目录生成文件，文件名格式 `<日期>-<主体>-<类型>`：

- 报告类（选品评估、出海方案、运营诊断、复盘）：`.md` 和 `.pptx`
- 测算类（利润测算、补货计划、选品评分）：带公式的 `.xlsx` 和一页说明的 `.md`
- 清单与文案类（合规清单、Listing、广告方案、财税建议）：`.md`

Excel 由四个计算脚本直接生成，只依赖 Node.js，黄色单元格是输入项，改了会自动重算。PPT 由 `scripts/build-deck.mjs` 按 deck JSON 生成，需要 Node.js 和 pptxgenjs（`npm install -g pptxgenjs`）。缺少时只生成 Markdown 和 Excel，并说明原因。

## 结构

```text
overseas-ecommerce-expert/
├── .cursor-plugin/plugin.json
├── README.md
├── test/
│   └── smoke.mjs                    冒烟测试：语法、示例运行、XML 合法性、公式重算比对
└── skills/overseas-ecommerce-expert/
    ├── SKILL.md                     任务分诊、工作流程、规则
    ├── scripts/
    │   ├── profit-calc.mjs          单位利润测算 → Markdown / 带公式的 Excel
    │   ├── kpi-diagnose.mjs         指标与漏斗诊断 → Markdown / Excel
    │   ├── inventory-plan.mjs       安全库存与补货 → Markdown / Excel
    │   ├── selection-score.mjs      选品评分 → Markdown / Excel
    │   ├── build-deck.mjs           deck JSON → .pptx
    │   └── lib/                     ZIP、Excel、命令行的公共代码
    └── references/
        ├── methodology.md           全链路地图、阶段、从症状回溯、信息清单
        ├── 01-market-selection.md   市场画像、六维评估、五道筛子、测款
        ├── 02-platform-model.md     平台一览、模式对比、选择路径
        ├── 03-supply-chain.md       采购、供应商评估、品控、包装、合同
        ├── 04-brand-ip-compliance.md 商标、专利、版权、各市场产品合规
        ├── 05-listing-localization.md 关键词、标题、图片、本地化
        ├── 06-pricing-profit.md     成本清单、公式、税的处理、定价
        ├── 07-logistics-inventory.md 头程、清关、海外仓、库存公式
        ├── 08-marketing-growth.md   流量结构、平台广告、短视频、站外
        ├── 09-operations-service.md 账户健康、客服、退货、申诉
        ├── 10-analytics-review.md   指标定义、口径、诊断、复盘
        ├── 11-finance-tax-legal.md  主体、收款、退税、目标国税务、法务
        ├── 12-scaling-org.md        组织、流程清单、考核、扩张、风险分散
        ├── policy-watch.md          关税、税务、平台费率的现状（带日期和标签）
        ├── research-guide.md        联网核验的范围、方法和写法
        ├── scripts-guide.md         脚本的输入字段和输出
        ├── report-templates.md      各类产物的结构
        ├── deck-guide.md            PPT 的页面类型、字段与提炼原则
        ├── deck-example.json        deck JSON 的完整示例（虚构案例）
        └── examples/                四个计算脚本的示例输入（虚构数据）
```

## 使用

安装后新建任务，直接描述需求，例如「这款产品卖 29.99 美元，采购价 28 元，帮我算算每件能赚多少」「这三个候选产品帮我选一下」；也可以在输入框的技能选择器里选中本技能。

## 数据说明

本插件不连接任何平台的接口，也不内置任何平台的费率、税率或政策数字。计算使用用户提供的参数；没有提供的参数由脚本用默认值补上，并在输出结尾逐条列出。关税、税务和平台规则的现状记录在 `policy-watch.md` 里，每条带核查日期和标签（本人核对过官方原文的，或只有二手来源的），使用时按 `research-guide.md` 重新联网核对。

插件本身不发起网络请求、不执行命令、不写工作区以外的文件；联网核验由技能调用环境自带的检索工具完成。生成 Excel 只用 Node.js 的内置模块；生成 PPT 需要 pptxgenjs。
