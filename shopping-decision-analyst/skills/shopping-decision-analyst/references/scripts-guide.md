# 脚本说明

五个脚本，都是零依赖的 Node.js 脚本，需要 Node.js 18 及以上。都不联网。除了决策卡片和显式的 `--out`，都不写文件。

## 通用约定

- 输入是一个 JSON 文件。路径写 `-` 时从标准输入读。
- `--json` 输出 JSON，方便接着处理；默认输出给人看的文字和一张可以贴进报告的 Markdown 表。
- `--out <文件>` 把结果另存一份。保存到工作区的 `shopping-reports/` 里，方便回头复核。
- 比例一律写小数：`0.15` 表示 15%。写成 `15` 会直接报错，不会悄悄算错。
- 金额是数字，不带单位。`currency` 只是显示用的单位名，默认「元」。
- 日期写成 `YYYY-MM-DD`。
- 同一份数据里 `id` 要唯一。
- 认不出的字段会被忽略，并在末尾的「需要回头检查」里提示最接近的字段名。**每次都把这一段读完。**
- 退出码：0 成功，1 输入有误，2 读写文件失败。
- 五个脚本的完整示例在 `references/examples/` 里，下面的命令直接用它们：

```bash
node "<技能目录>/scripts/true-price.mjs" "<技能目录>/references/examples/true-price.json"
node "<技能目录>/scripts/own-cost.mjs" "<技能目录>/references/examples/own-cost.json"
node "<技能目录>/scripts/price-history.mjs" "<技能目录>/references/examples/price-history.json"
node "<技能目录>/scripts/decide.mjs" "<技能目录>/references/examples/decide.json"
node "<技能目录>/scripts/build-decision-card.mjs" "<技能目录>/references/examples/decision.json" --out "<工作区>/shopping-reports/example-card.html"
```

示例里的型号和价格都是虚构的，只用来说明格式。

## 一、true-price.mjs：到手价

把同一商品在各个渠道的报价，折成可以互相比较的实付现金和净支出。

顶层字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `currency` | | 金额单位的名称，默认「元」 |
| `discountRateAnnual` | | 资金的年机会成本，小数。写了才给分期的折现值 |
| `offers` | 是 | 报价数组，至少一条 |

每条报价：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 这条报价的唯一标识 |
| `candidate` | 是 | 属于哪个候选。同名的报价归成一组 |
| `channel`、`sellerType` | | 渠道名、店铺类型 |
| `listPrice` | 是 | 标价 |
| `price` | | 直降后的成交价。不写就等于标价 |
| `coupons` | | 数组，每张 `{ name, value, minSpend }`。门槛按直降后的售价判断，没到门槛的不减，并提示凑单的净收益 |
| `subsidy` | | `{ name, rate 或 value, cap, maxPrice, base, source }`。`rate` 按比例、`value` 固定金额，二选一。`base` 是 `afterCoupons`（默认，优惠后小计）或 `selling`（直降后的售价）。小计超过 `maxPrice` 时补贴记 0，并提示 |
| `tradeIn` | | `{ name, quote, extraSubsidy, marketResale, source }`。`quote` 是旧机抵扣，`extraSubsidy` 是换新补贴，`marketResale` 是旧机自己卖能拿到的钱。写了 `marketResale` 才比较换新和自己卖哪条路划算 |
| `rebate` | | `{ name, type, value, realization }`。`type` 是 `cash`、`points` 或 `voucher`。积分和购物券必须写 `realization`：实际能兑现的比例 |
| `fees` | | 数组，每项 `{ name, value }`：运费、安装费、延保等 |
| `membership` | | `{ name, annualFee, share }`。这次的购买分摊年费的多少 |
| `installment` | | 见下面 |
| `tax` | | `{ name, rate, base, source }`。税额等于 `base` 乘 `rate` |
| `source` | | 一段文字，或者 `{ url, at, grade, note }`。`grade` 是可信度 A 到 D |

一条报价的例子：

```json
{
  "id": "a-jd",
  "candidate": "甲机",
  "channel": "京东自营",
  "sellerType": "平台自营",
  "listPrice": 5999,
  "price": 5499,
  "coupons": [{ "name": "平台券", "value": 400, "minSpend": 5000 }],
  "subsidy": { "name": "购新补贴", "rate": 0.15, "cap": 500, "maxPrice": 6000, "source": { "note": "运行时现查的依据", "at": "2026-12-13" } },
  "tradeIn": { "name": "旧手机", "quote": 900, "extraSubsidy": 300, "marketResale": 1350 },
  "rebate": { "name": "平台购物券", "type": "voucher", "value": 200, "realization": 0.6 },
  "fees": [{ "name": "碎保服务", "value": 199 }],
  "membership": { "name": "会员", "annualFee": 99, "share": 0.2 },
  "installment": { "periods": 12, "feeRate": 0.006 },
  "source": { "url": "https://example.com/item/001", "at": "2026-12-13", "grade": "B" }
}
```

**分期怎么写。** `installment` 里先写期数 `periods`，再在下面三种里选一种写：

| 写法 | 含义 | 每期还款怎么来 |
|---|---|---|
| `feeRate` | 每期手续费率，按原本金收（电商分期常见） | 本金 ÷ 期数 + 本金 × 费率 |
| `annualRate` | 真实年利率，月利率是年利率除以 12 | 等额本息 |
| `monthlyPayment` | 直接给每期还款额 | 按给的数 |
| 都不写 | 免息 | 本金 ÷ 期数 |

另外三个可选字段：`downPayment` 首付；`principal` 分期的本金，默认是这一单的实付现金，车贷这类单独的贷款用它指定；`upfrontFees` 放款时一次性收的手续费、服务费，只影响年化利率的计算，这笔钱要同时写进 `fees` 才会进实付现金。

**输出的关键数。**

- `cashPaid`：实付现金，这一单实际掏的钱（分期时是各期之和）。
- `netCost`：净支出。实付减去返现的实际价值；有旧机时按更划算的那条路算。**候选之间比这个。**
- `installment`：`monthlyPayment`、`repayTotal`、`totalPaid`、`financeCost`，以及 `aprNominal`（单利年化）和 `aprEffective`（复利年化，内部收益率法）。算法和央行公告〔2021〕第3号一致。
- `candidates`：每个候选的报价按净支出排好序，`best` 是最便宜的，`spread` 是同候选里最贵和最便宜的差。
- `lowest`、`lowestOffer`：全场最低的净支出和对应报价。

## 二、own-cost.mjs：持有成本

买价加上持有期内的能耗、耗材、保养、订阅，减去期末残值，折成年均成本和单位成本。

顶层字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `years` | 是 | 打算持有几年 |
| `currency`、`discountRateAnnual` | | 同到手价。写了折现率才给折现后的年均成本 |
| `usagePerYear`、`usageUnit` | | 每年用多少次，单位是什么（公里、次、天）。填了才有单位成本 |
| `items` | 是 | 候选数组 |

每个候选：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id`、`name` | `id` 是 | 标识和显示名 |
| `purchase` | 是 | 买价。用到手价的净支出 |
| `life` | | 预期寿命（年）。短于持有期时，按同样价格再买几次 |
| `energy` | | 能耗，下面四种写法选一种 |
| `recurring` | | 数组，每项 `{ name, price, everyYears, lastYear, skipFirst }`。`everyYears` 默认 1。`skipFirst` 为 `true` 表示第一次随机附送 |
| `residual` | | 三种写法选一种：`value` 持有期末还值多少；`rate` 是买价的几成；`annualLossRate` 每年贬值几成 |
| `usagePerYear`、`usageUnit`、`note` | | 覆盖顶层的设置；备注 |

`energy` 的四种写法（按出现的字段判断，只能写一种）：

| 写法 | 字段 | 每年的量 |
|---|---|---|
| 直接给 | `kwhPerYear`、`pricePerKwh` | 给的数 |
| 电器 | `watts`、`hoursPerDay`、`daysPerYear`（默认 365）、`pricePerKwh` | 功率 × 每天小时 × 天数 ÷ 1000 |
| 电车 | `distancePerYear`、`kwhPer100km`、`pricePerKwh` | 里程 ÷ 100 × 百公里电耗 |
| 油车 | `distancePerYear`、`litersPer100km`、`pricePerLiter` | 里程 ÷ 100 × 百公里油耗 |

```json
{
  "years": 10,
  "usageUnit": "天",
  "items": [
    {
      "id": "fridge-a",
      "name": "甲冰箱",
      "purchase": 4500,
      "energy": { "kwhPerYear": 320, "pricePerKwh": 0.55 },
      "recurring": [{ "name": "滤芯", "price": 80, "everyYears": 2, "skipFirst": true }],
      "residual": { "rate": 0.15 }
    }
  ]
}
```

**输出的关键数。** 每个候选有 `total`（持有期总成本）、`annualized`（年均）、`costPerUse`（单位成本）、`pvTotal` 和 `pvAnnualized`（折现后）。两个候选买价和运行费都不同时，贵的那个有 `payback`：多花的买价、每年省的运行费、几年回本、持有期内回不了本还差多少。`dominatedBy` 列出在成本上全面压制它的候选（买价不更贵、年均还更低）。

## 三、price-history.mjs：价格史判读

| 字段 | 必填 | 说明 |
|---|---|---|
| `current` | 是 | `{ price, date }`。`date` 不写按今天 |
| `history` | | 数组，每条 `{ date, price, note }`。同一天多条按最后一条算，晚于当前日期的忽略 |
| `windowDays` | | 比较窗口，默认 90 天 |
| `claimed` | | `{ listPrice, label }`：页面上用来比较的划线价 |
| `promo` | | `{ start, end, name }`：一次促销的开始日期 |
| `prePromoDays` | | 促销开始前多少天算「促销前短期」，默认 30 |
| `baselineDays` | | 促销开始前多少天算基准期的起点，默认 90 |
| `expectedDiscount` | | 预计下个大促的折扣，小数。只做算术，不替你决定等不等 |

```json
{
  "current": { "price": 4699, "date": "2026-11-11" },
  "promo": { "name": "双11", "start": "2026-11-01" },
  "claimed": { "listPrice": 5999, "label": "划线价" },
  "history": [{ "date": "2026-10-20", "price": 5499 }]
}
```

**判定线。** 脚本里写死的几条，和 `policy-checks.md` 的条文对齐：

| 判什么 | 线 |
|---|---|
| 低位 | 当前价不高于窗口内的 25% 分位 |
| 高位 | 当前价不低于 75% 分位 |
| 下结论的最少点数 | 5 个（含当前），少了就说数据不足 |
| 先涨后降 | 促销前 `prePromoDays` 天内的最高价，高出基准期中位价 5% 以上 |
| 真便宜 | 当前价比基准期中位价低 2% 以上 |
| 划线价虚高 | 划线价高出基准期中位价 30% 以上 |
| 划线价合规性 | 划线价高于促销（或当前日期）前七天内的最低成交价，就不符合第十六条 |

脚本不内置任何商品的价格。没有 `history` 时，结论就是「数据不足」。

## 四、decide.mjs：决策矩阵

| 字段 | 必填 | 说明 |
|---|---|---|
| `weights` | 是 | 各维度的权重，正数或零，自动归一。至少一个维度 |
| `candidates` | 是 | 候选数组 |
| `scaleMax` | | 满分，默认 10 |
| `budget` | | 预算上限。超了的候选会标出来 |
| `names` | | 各维度给人看的名字 |
| `costCurve` | | 价格到成本分的折线，如 `[{ price: 3000, score: 10 }, { price: 6000, score: 5 }]`。分数要随价格升高而不升。写了它，成本分由价格折算，并且能算反超价 |
| `costDimension` | | 哪个维度是成本，默认 `cost` |
| `priceField` | | 候选里哪个字段是价格，默认 `netCost`，也可以是 `price` |
| `sensitivity` | | `{ runs, weightNoise, scoreNoise, seed }`。扰动模拟的次数、权重的扰动幅度、评分的扰动幅度、随机种子。默认两万次、0.3、0.5、20261213 |

每个候选：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id`、`name` | `id` 是 | 标识和显示名 |
| `netCost` | 写了 `costCurve` 时必填 | 到手净价 |
| `constraints` | | 硬约束数组，每条 `{ name, status, note }`。`status` 是 `pass`、`fail` 或 `unknown` |
| `scores` | 是 | 各维度的分数，0 到 `scaleMax`。用了 `costCurve` 时，成本分不用写 |
| `evidence` | | 各维度的评分依据 |
| `pros`、`cons`、`note` | | 优点、短板、备注。原样带到输出里 |

```json
{
  "weights": { "fit": 35, "cost": 30 },
  "costCurve": [{ "price": 3000, "score": 10 }, { "price": 6000, "score": 5 }],
  "candidates": [
    { "id": "a", "name": "甲", "netCost": 4500, "constraints": [{ "name": "内存 12GB 及以上", "status": "pass" }], "scores": { "fit": 8 } },
    { "id": "b", "name": "乙", "netCost": 4000, "constraints": [{ "name": "内存 12GB 及以上", "status": "fail", "note": "只有 8GB" }], "scores": { "fit": 6 } }
  ]
}
```

**怎么读输出。**

- `excluded`：被硬约束否决的，不参与排名。`pending`：有 `unknown` 的硬约束，先参与排名，结论前必须核实。
- `ranked`、`margin`、`marginLabel`：排名、前两名的分差、差距的说法（1 分以上「差距明显」，0.3 分以上「比较接近」，否则「几乎并列」）。
- `winRate`、`robustness`：扰动模拟下各候选排第一的比例；第一名八成以上是「稳健」，六成以上是「基本稳健」，否则「不稳健」。同样的输入，结果每次一样。
- `tiers`：按价格从低到高的档位边际，每升一档多花多少钱、总分多多少。
- `swings`：把某一个维度的权重从零拉到很高，第一名在哪个区间不变。
- `indifference`：反超价。`rows` 是每个对手要降到多少才能反超；`winner` 是第一名还能贵到多少。

评分是判断，脚本只做计算和稳健性检验，不替人打分。

## 五、build-decision-card.mjs：决策卡片

把决策数据排成一张网页：结论卡、**3 条下单链接**、平台覆盖表、候选打分、到手价表、持有成本、时机与风险、可以勾选的下单前清单、来源。输出是单个 HTML 文件，样式和脚本都在里面，离线可用，手机和电脑都能打开，可以打印。

```bash
node "<技能目录>/scripts/build-decision-card.mjs" "<决策数据.json>" --out "<输出.html>"
```

不写 `--out` 时，输出到决策数据旁边：`<名字>-decision.json` 变成同名的 `<名字>-decision.html`，和报告、数据一致；别的名字变成 `<名字>-card.html`。

| 字段 | 必填 | 说明 |
|---|---|---|
| `title` | 是 | 标题 |
| `verdict` | 是 | `{ pick, amount, channel, when, confidence, oneLine, why, switchIf, runnerUp }`：买哪个、多少钱、在哪买、何时买、把握、一句话结论、理由、改选条件、备选 |
| `candidates` | 是 | 每个候选 `{ id, name, status, price, listPrice, total, winRate, scores, pros, cons, constraints, note }`。`status` 写推荐、备选、否决、待确认之一（也可以写 `pick`、`backup`、`excluded`、`pending`） |
| `buyLinks` | 是（结论类任务） | 恰好 3 条下单链接，每条 `{ role, channel, amount, url, spec, note }`。`role` 写首选、备选、稳妥（也可以写 `pick`、`backup`、`safe`）。`url` 必须是电脑端、**当前有货能下单**的 http(s)。已下架、售罄、无货的详情页和搜索页都不能当推荐链接；更便宜但无货的写覆盖表和改选。不是 3 条、手机站、下架/无货详情、或首选/备选用搜索页，会在「需要回头检查」里提示 |
| `platformCoverage` | 是（结论类任务） | 主流平台覆盖表，每行 `{ platform, status, net, reason, url, checkedAt, grade }`。`status` 只能是 `quoted`、`missed` 或 `n/a`。`net` 是该平台最低净支出，`reason` 是 missed / n/a 的原因。京东、天猫、淘宝、拼多多、品牌官网、苏宁、抖音电商、快手电商、唯品会缺一行就会提示。已有 `item.jd.com` / `goods_id` / `detail.tmall` 却标 `missed`，或某平台净支出比首选便宜超过 50 元或 2% 却没进 `buyLinks`，卡片脚本会在「需要回头检查」里提示 |
| `weights`、`names` | | 和决策矩阵一样，画成权重条 |
| `priceTable` | | 到手价表，每行 `{ candidate, channel, price, discounts, subsidy, tradeIn, fees, paid, net, installment, source, checkedAt, grade }` |
| `ownCost` | | `{ years, usageUnit, rows }`，每行 `{ name, purchase, energyTotal, recurringTotal, residualValue, total, annualized, costPerUse }` |
| `timing`、`risks` | | 字符串数组：时机的要点、渠道与风险 |
| `checklist` | | 字符串数组：下单前核对清单，可以勾选 |
| `sources` | | 每条 `{ label, url, at, grade }` |
| `subtitle`、`date`、`asOf`、`budget`、`currency`、`scaleMax` | | 副标题、日期、截至时间、预算、单位、满分 |

```json
{
  "title": "5000 元档手机怎么选",
  "asOf": "2026-12-13 21:00",
  "verdict": { "pick": "甲机", "amount": 4599, "channel": "京东自营", "when": "现在买", "confidence": "中", "why": ["到手价最低"] },
  "candidates": [{ "id": "a", "name": "甲机", "status": "推荐", "price": 4599, "total": 8.13 }],
  "buyLinks": [
    { "role": "首选", "channel": "京东自营", "amount": 4599, "url": "https://example.com/item/001", "spec": "甲机 12GB+256GB 国行全新" },
    { "role": "备选", "channel": "拼多多百亿补贴", "amount": 4679, "url": "https://example.com/item/002", "note": "第三方店" },
    { "role": "稳妥", "channel": "品牌官网", "amount": 5499, "url": "https://example.com/official/001" }
  ],
  "platformCoverage": [
    { "platform": "京东", "status": "quoted", "net": 4599, "url": "https://example.com/item/001", "checkedAt": "2026-12-13", "grade": "B" },
    { "platform": "天猫", "status": "quoted", "net": 4799, "url": "https://example.com/item/tmall", "checkedAt": "2026-12-13", "grade": "C" },
    { "platform": "淘宝", "status": "n/a", "reason": "与天猫同一商品页" },
    { "platform": "拼多多", "status": "quoted", "net": 4679, "url": "https://example.com/item/002", "grade": "A" },
    { "platform": "品牌官网", "status": "quoted", "net": 5499, "url": "https://example.com/official/001", "grade": "B" },
    { "platform": "苏宁", "status": "missed", "reason": "商品页打不开", "url": "https://search.suning.com/" },
    { "platform": "抖音电商", "status": "missed", "reason": "只有口播没有商品页" },
    { "platform": "快手电商", "status": "n/a", "reason": "该型号不在快手卖" },
    { "platform": "唯品会", "status": "n/a", "reason": "新品数码非常驻" }
  ],
  "checklist": ["核对型号"],
  "sources": [{ "label": "商品页", "url": "https://example.com/item/001", "at": "2026-12-13", "grade": "B" }]
}
```

所有文字都会转义，数据里夹带的网页代码不会被执行。链接只放 http 和 https。有到手价表却没有 `sources`、某一行没有 `source`、结论没有 `why`、`buyLinks` 不是 3 条、某条没有 https、`platformCoverage` 缺主流平台，都会在末尾提醒。清单的勾选状态只保存在打开这张卡片的设备浏览器里。

## 六、测试

改过脚本之后先跑冒烟测试，再交付：

```bash
node "<技能目录>/../../test/smoke.mjs"
```
