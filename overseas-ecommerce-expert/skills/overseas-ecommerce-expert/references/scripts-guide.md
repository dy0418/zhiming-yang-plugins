# 脚本使用说明

五个脚本都在本技能目录的 `scripts/` 下，只依赖 Node.js 18 及以上的内置模块。生成 PPT 的脚本另外需要 pptxgenjs。环境里没有 Node.js 时，改用手工计算并在产物里写明「未经脚本计算」。

通用规则：

- 比例类的参数写小数：15% 写 `0.15`。写成 `15` 时脚本按 15% 理解，并在结尾说明。
- 脚本结尾会打印「假设」「注意」「说明」。逐条读，不合适的默认值换成实际数据重算。
- 输出路径用工作区内的绝对路径，文件名用 ASCII。
- 加 `--json` 时标准输出只有 JSON（可以直接重定向给别的程序），提示走标准错误输出。
- 没有给输入文件、而是把 JSON 写在命令行里时，用 `--inline '<json>'`；从标准输入读用 `-`。
- 不认识的参数、多出来的参数、选项后面漏了值，都会直接报错，不会被悄悄忽略。

完整示例在 `examples/` 目录，可以从那里复制一份再改；所有示例里的数字都是虚构的。改完脚本或示例后，在插件根目录运行 `node test/smoke.mjs` 做一遍检查。

## 1. profit-calc.mjs：单位利润测算

```shell
node <技能目录>/scripts/profit-calc.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]
```

### 输入字段

成本侧的金额用成本币种，售价侧的金额用售价币种，脚本按汇率换算。

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `name` | | | 产品名称，用在标题里 |
| `saleCurrency` | | `USD` | 售价币种 |
| `costCurrency` | | `CNY` | 成本币种 |
| `fx` | | `7.1` | 1 售价币种等于多少成本币种。换成实际的结算汇率 |
| `price` | 是 | | 买家看到的标价 |
| `promoDiscount` | | `0` | 促销折扣的合计比例 |
| `monthlyUnits` | | `300` | 月销量，用来分摊固定成本和做月度预测 |
| `costs.purchase` | 是 | | 采购价，填可退税后的净成本 |
| `costs.packaging` | | `0` | 包装费 |
| `costs.domesticShipping` | | `0` | 国内运输、贴标 |
| `firstLeg.weightKg` | | `0` | 单件实重（千克） |
| `firstLeg.dimsCm` | | 不算体积重 | 单件包装的长、宽、高（厘米），三个数 |
| `firstLeg.divisor` | | `6000` | 抛比系数，以货代报价为准 |
| `firstLeg.perKg` | | `0` | 头程单价（成本币种每千克） |
| `firstLeg.fixed` | | `0` | 不随重量变的头程费用，如报关操作费 |
| `duty.rate` | | `0` | 关税税率 |
| `duty.basis` | | `purchase` | 完税价格按什么算：`purchase` 采购价，`cif` 采购价加国内费用和头程，`price` 售价 |
| `platform.referralRate` | | `0` | 平台佣金率 |
| `platform.fulfillmentFee` | | `0` | 履约费，如配送费、订单处理费 |
| `platform.storagePerUnit` | | `0` | 按每件分摊的仓储费 |
| `platform.otherPerUnit` | | `0` | 其他按件计的平台费用 |
| `platform.monthlyFee` | | `0` | 平台月费，按月销量分摊 |
| `vat.mode` | | `none` | `inclusive` 售价含税，`exclusive` 售价不含税，`none` 不涉及 |
| `vat.rate` | | `0` | 含在售价里的税率 |
| `vat.feeOnGross` | | `true` | 佣金是否按含税的实收价计 |
| `ads.tacos` | | | 广告花费占全部销售额的比例。给了就以它为准 |
| `ads.acos` | | | 广告花费占广告销售额的比例。没给 `tacos` 时，乘以广告订单占比折算 |
| `ads.adOrderShare` | | `0.5` | 广告订单占总订单的比例 |
| `returns.rate` | | `0.03` | 退货率 |
| `returns.lossRatio` | | `0.8` | 每退一件，实收价里收不回的比例 |
| `returns.unsellableRatio` | | `0.3` | 退回后无法再销售、损失到岸成本的比例 |
| `payment.feeRate` | | `0.01` | 收款手续费率 |
| `fixedMonthly` | | `0` | 月固定成本（成本币种），按月销量分摊 |
| `targetMargin` | | `0.15` | 目标净利率 |
| `sensitivity.prices` | | 售价的 80% 到 120% | 敏感性表的售价档 |
| `sensitivity.adRates` | | 广告费率上下各 6 个百分点 | 敏感性表的广告费率档 |
| `channels` | | | 方案对比，见下 |

`channels` 是数组，每一项是 `{ "name": "方案名", "overrides": { … } }`。`overrides` 里只写和基础参数不同的字段，其余沿用基础参数。用来比较平台仓、海外仓、全托管等方案。

### 输出

- Markdown：每件利润表、关键结论（盈亏平衡售价、目标净利率对应的售价、可承受的最高广告费率、月度预测）、方案对比、敏感性表。
- `--xlsx`：五张表的 Excel。「参数」表里浅黄色的格子可以改，「单位利润」「敏感性」「月度预测」自动重算。

### 示例

两个示例的数字都是虚构的：

- `examples/profit-example.json`：美国站，售价不含税。运行后每件净利润 4.59 美元，盈亏平衡售价 23.29 美元。
- `examples/profit-example-eu.json`：德国站，售价含 19% 的增值税，另有一成的优惠码。同样的采购成本，每件净利润只剩 0.85 欧元，净利率 3.2%，低于目标。含税市场定价时，先看这个示例。

## 2. kpi-diagnose.mjs：指标与漏斗诊断

```shell
node <技能目录>/scripts/kpi-diagnose.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]
```

### 输入字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | | 产品或店铺名称 |
| `currency` | | 金额的币种，只用在表头 |
| `periods` | 是 | 各期的数据，至少一期，建议三期以上。每一期见下表 |
| `benchmarks.ctr` | | 点击率的参考区间 `[下限, 上限]`，不给按 0.3% 到 0.6% |
| `benchmarks.cvr` | | 转化率的参考区间，不给按 8% 到 15% |
| `benchmarks.acos` | | ACOS 的参考区间，不给按 20% 到 35% |
| `benchmarks.returnRate` | | 退货率的参考上限，不给按 10% |
| `benchmarks.adOrderShare` | | 广告订单占比的参考上限，不给按 70% |
| `targetTacos` | | 目标广告费率，不给按 15%。应当取自利润测算的结果 |

每一期的字段全部可选，缺的字段对应的指标不计算：

| 字段 | 说明 |
|---|---|
| `label` | 这期的名称，如 `2026-10` |
| `impressions` `clicks` | 曝光量、点击量 |
| `sessions` | 会话数（访客数） |
| `orders` `units` | 订单数、销量（件数） |
| `revenue` | 销售额 |
| `adImpressions` `adClicks` `adSpend` `adRevenue` `adOrders` | 广告的曝光、点击、花费、带来的销售额、带来的订单 |
| `returnedUnits` `refundAmount` | 退货件数、退款金额 |
| `stockoutDays` | 这期断货的天数 |

### 输出

- Markdown：各期指标、销售额变化的拆解（流量、转化率、件均价）、流量的再拆解（曝光量、点击率、会话率）、诊断发现（按高、中分级，各附可能原因、建议动作、下一步取证）。
- `--xlsx`：「原始数据」「KPI」「诊断」三张表，前两张之间由公式联动。

### 示例

`examples/kpi-example.json`。三期数据，11 月断货 6 天，12 月上半月转化率和广告成本恶化。

## 3. inventory-plan.mjs：补货计划

```shell
node <技能目录>/scripts/inventory-plan.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]
```

### 输入字段

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `name` | | | 计划名称 |
| `currency` | | | 采购单价的币种，只用在表头 |
| `serviceLevel` | | `0.95` | 服务水平：一个补货提前期内不断货的概率 |
| `reviewDays` | | `14` | 补货间隔：两次下单之间的天数 |
| `items` | 是 | | SKU 数组，至少一个。每一项见下表 |

每个 SKU：

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `name` | | `SKU 序号` | 名称 |
| `avgDaily` | 是 | | 日均销量，取剔除了断货日的近期数据 |
| `dailyStdDev` | | 日均销量的 30% | 日销量的标准差 |
| `leadTimeDays` | 是 | | 补货提前期：生产、国内运输、头程、清关、入库上架的总天数 |
| `leadTimeStdDev` | | 提前期的 20% | 提前期的标准差 |
| `onHand` | | `0` | 在库可售的数量 |
| `inbound` | | 无 | 在途。可以直接写数量，也可以写数组 `[ { "qty": 400, "etaDays": 12 } ]` |
| `unitCost` | | `0` | 采购单价，用来算备货资金 |
| `serviceLevel` | | 沿用全局 | 爆款可以单独调高 |
| `reviewDays` | | 沿用全局 | |
| `casePack` | | `0` | 箱规，补货量向上取整到整箱 |
| `moq` | | `0` | 起订量 |
| `demandFactor` | | `1` | 需求系数。大促或旺季的预期放大倍数 |

### 输出

- Markdown：各 SKU 的安全库存、再订货点、目标库存、可售天数、建议补货量、占用资金和状态；汇总；逐个说明（有提前期内缺口的，提示先空运补缺口）。
- `--xlsx`：「补货计划」一张表，浅黄色是输入，其余由公式计算。

### 示例

`examples/inventory-example.json`。六个 SKU，覆盖立即补货、合理、库存偏高、无销量四种状态。

## 4. selection-score.mjs：选品评分

```shell
node <技能目录>/scripts/selection-score.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]
```

### 输入字段

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `name` | | | 评分对象的名称 |
| `profile` | | `balanced` | 权重画像：`balanced` 均衡型，`conservative` 谨慎型，`aggressive` 进攻型 |
| `weights` | | 按画像 | 覆盖个别维度的权重，如 `{ "profit": 0.25 }`。其余维度按原比例分摊剩余的权重，合计保持为 1 |
| `passLine` | | `7` | 进入测款的分数线 |
| `watchLine` | | `5.5` | 观察的分数线 |
| `candidates` | 是 | | 候选产品数组，至少一个。每一项见下表 |

每个候选：

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | | 名称 |
| `scores` | | 八个维度的分数，1 到 10 分，都是越高越好：`demand` 需求，`competition` 竞争压力小，`profit` 利润空间，`supply` 供应链，`logistics` 物流，`compliance` 合规风险低，`differentiation` 差异化，`seasonality` 季节稳定。没有评分的维度按 5 分估，并在结论里提示 |
| `vetoes` | | 一票否决项，字符串数组。写了就否决 |
| `estimated` | | 明确标成估分的维度，如 `[ "seasonality" ]` |
| `note` | | 备注 |
| `margin` | | 利润测算得到的净利率，只做展示 |

### 输出

- Markdown：排名与结论（进入测款、有希望先补证据、观察、放弃、否决）、分数明细、每个候选的下一步、评分口径。
- `--xlsx`：「评分卡」由公式计算总分、排名和结论；「评分口径」是打分标准。

### 示例

`examples/selection-example.json`。五个候选，一个进入测款，一个被否决。

## 5. build-deck.mjs：汇报 PPT

```shell
node <技能目录>/scripts/build-deck.mjs <deck.json> -o <输出.pptx> [--font <字体>]
```

输入的 deck JSON 见 `deck-guide.md`，完整示例是 `deck-example.json`。依赖 pptxgenjs，没有安装时先运行 `npm install -g pptxgenjs`，生成器会自动到全局的 npm 目录里找。

生成器对输入做校验：缺必填字段、类型不认识、瀑布图前后对不上，都会报错并列出问题；文字放不下会打印「提示」。每一条提示都要处理：改文案，不要忽略。

## 6. test/smoke.mjs：自检

```shell
node <插件根目录>/test/smoke.mjs [--keep]
```

给每个脚本做语法检查，用示例把五个脚本各跑一遍，检查生成的文件里每个 XML 部件都合法，并在找得到 LibreOffice 时重算 Excel、逐个公式单元格比对。带 `--keep` 保留生成的文件，方便打开查看。
