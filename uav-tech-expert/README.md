# uav-tech-expert 无人机全链路技术专家

面向无人机用户、运营团队、行业集成商、研制者与学习者的 Cursor 插件：法规合规、平台选型、设计研制、测试验证、运行作业、数据与商业六段二十环全链路，十一个阶段全流程，从消费航拍到载人 eVTOL 的全产品。

## 能做什么

- **合规研判**（招牌能力）：按《无人驾驶航空器飞行管理暂行条例》原文做分类定级（第 62 条）、单次飞行义务清单（登记/执照/运营合格证/保险/申请/行为规范，每条带条号）、飞行申请时间线（前 1 日 12 时申请、前 1 日 21 时批复、起飞前 1 小时确认）。
- **选型**：产品登记表 30 条（大疆/极飞/亿航官方页面核对，证据标记 核/转/线），同构型横比、核验清单、工作区登记覆盖内置。
- **测算**：16 个子命令——悬停功率续航、电池配置、载重折减、链路预算、GSD、航测架次、植保亩数、巡检覆盖、TCO、回本、机队规模。
- **项目化**：十一个阶段（需求与合规预判 → 选型 → 设计 → 仿真台架 → 试飞 → 合规准入 → 运行体系 → 试点 → 规模运营 → 数据产品 → 总纲），覆盖卡二十环门禁，断点续跑，方案落 Markdown + Word。
- **事实核验**：verify.mjs 定期重抓条例原文（flk.npc.gov.cn，27 个条号锚点）、国标状态（openstd）、26 个厂商页面、3 个开源飞控 release，变化即报。

## 目录结构

```text
skills/uav-tech-expert/
├── SKILL.md              主技能文件
├── references/           reg 法规手册｜chain 逐环｜process 逐阶段｜products 格局｜industries 行业｜qa 答疑｜fact-checking 核验规程｜scripts-guide 脚本｜examples
├── scripts/              calc.mjs（16 子命令）｜chain.mjs（项目状态）｜products.mjs（登记表）｜verify.mjs（来源复核）｜build-docx.mjs（Word）
└── data/                 chain.json（六段二十环+十一阶段）｜taxonomy.json（17 形态）｜products.json（登记表）｜sources.json（38 来源+条号锚点）
test/smoke.mjs            159 项自测（不联网）
```

## 数据来源与核验日期

- 《无人驾驶航空器飞行管理暂行条例》63 条全文：国家法律法规数据库 Word 原文，2026-12-14 核对。
- GB 42590-2023 状态（强标/现行/实施日期）：openstd.samr.gov.cn，2026-12-14。
- 产品参数与价格：dji.com、enterprise.dji.com、ag.dji.com、xa.com、ehang.com 官方页面，2026-12-14。
- 未核条文（CCAR-92 部令号、UOM 办理细则、补贴金额）在 data/sources.json 标 manual，只列入口不引数字。

## 自测

```shell
node test/smoke.mjs     # 159 项，不联网，不写真实工作区
```

## 运行环境

Node.js ≥ 18，零 npm 依赖。verify.mjs 是唯一联网脚本（flk 请求间隔 ≥1.2 秒、缓存 30 天；厂商页间隔 ≥1.4 秒）。
