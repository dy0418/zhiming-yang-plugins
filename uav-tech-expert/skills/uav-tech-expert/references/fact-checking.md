# 事实核验规程

本插件里的事实分三档，证据标记跟着内容走：

| 标记 | 含义 | 能不能写进结论 |
|---|---|---|
| 〔核〕 verified | 对过官方或厂商原文，带核验日期 | 能；超过 90 天先复核 |
| 〔转〕 secondary | 只核到二手来源 | 不能；列为待核候选 |
| 〔线〕 lead | 只是线索（名称、说法） | 不能；选型与合规结论禁止出现 |
| 〔待核〕 | 应该有但没核到 | 明确写「待核」并给核对入口 |

## 核什么

1. **法规**：条例以国家法律法规数据库原文为准（verify.mjs 的 flk-law 类型自动重抓并核对 27 个条号锚点）；民航局规章（CCAR-92 部等）与 UOM 办理细则本插件未核条文，引用只讲条例原文。
2. **标准**：国标状态（现行/即将实施/废止）以 openstd.samr.gov.cn 检索结果为准（verify.mjs 的 openstd 类型）。
3. **产品参数**：以厂商官方产品页为准（verify.mjs 的 page 类型，逐条比对登记时期望的字符串）。页面没写的参数就是没核到——不补记忆值。
4. **开源版本**：GitHub release 标签（verify.mjs 的 release 类型）。

## 怎么核

```shell
node "<技能目录>/scripts/verify.mjs"                 # 全量复核，报告落 uav/verification/<日期>-sources.md
node "<技能目录>/scripts/verify.mjs" --only flk-uav-regulation,openstd-gb42590
node "<技能目录>/scripts/products.mjs" add <登记.json> --replace   # 核完后更新成「核」
```

手工核验的流程：打开官方页 → 摘录关键字符串 → 更新 data/sources.json 的 expect 与 facts → 更新产品条目的 specs/num/verified → `products.mjs check` 体检。

## 什么必须标待核

- 记忆里有但没打开原文的任何数字（价格、续航、条款、令号）。
- 二手来源（媒体、自媒体、经销商页）的参数。
- 随时间变化的量（补贴金额、办理时限、软件版本）。

写进产物的每一条事实都要能回答：**谁说的、什么时候核的、原文在哪**。回答不了的，降档处理。
