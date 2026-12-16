# 脚本用法

五个脚本都在本技能目录 `scripts/` 下，零依赖，Node.js ≥ 18。产物默认落在工作区 `uav/` 下；测试或试跑时给 `--root <临时目录>`，免得污染真实工作区。

## chain.mjs —— 项目状态与覆盖卡

```shell
node scripts/chain.mjs init "uav/<项目>" --name "中文名" --mode fly-ops   # 建项目（fly-ops|develop|integrate|research|evaluate）
node scripts/chain.mjs status ["uav/<项目>"]                             # 看进度；不带目录列出所有项目
node scripts/chain.mjs form "uav/<项目>" industry-multi                  # 记形态
node scripts/chain.mjs mode "uav/<项目>" develop                         # 记路线
node scripts/chain.mjs decide "uav/<项目>" --note "…"; assume … --note "…"
node scripts/chain.mjs template "uav/<项目>"                             # 生成 02-design/chain.json 覆盖卡骨架
node scripts/chain.mjs cover "uav/<项目>/02-design/chain.json" [--md 输出.md]   # 检查覆盖卡（退出码 1 = 有待定）
node scripts/chain.mjs done "uav/<项目>" select [--allow-missing --note "…"]
node scripts/chain.mjs skip "uav/<项目>" design --note "外购整机"
node scripts/chain.mjs reopen "uav/<项目>" select
node scripts/chain.mjs asks [段 id | 环 id]                              # 列出每环要回答的问题
```

阶段 id：brief、select、design、sim、flighttest、compliance、opssystem、pilot、fleet、dataproduct、report。done 会查必需产物；design 还会查覆盖卡。

## calc.mjs —— 16 个子命令

```shell
node scripts/calc.mjs --list                 # 列表
node scripts/calc.mjs <子命令> --help        # 参数表
# 法规合规
calc.mjs classify --emptyKg 0.249 --mtowKg 0.249 --speedKmh 35 --maxHeightM 30
calc.mjs flightCheck --className 轻型 --who 单位 --zone 适飞空域 --purpose 经营 --crowd 1
calc.mjs deadline --takeoff "2026-12-20 09:00" [--mode 紧急]
# 飞行性能
calc.mjs hover --mtowKg 1.4 --rotors 4 --propDiaM 0.19 --batteryWh 50
calc.mjs battery --cellsS 6 --cellsP 1 --cellAh 5 --cellWeightG 300 [--maxCurrentA 60]
calc.mjs endurance --batteryWh 300 --powerW 180 [--speedKmh 40]
calc.mjs fwRange --weightKg 6 --speedMs 24 --batteryWh 800 [--liftDrag 12 --vtolPenaltyMin 3]
calc.mjs payloadRange --emptyKg 3 --batteryWh 240 --rotors 4 --propDiaM 0.35 --payloadKg 1
calc.mjs link --freqMhz 5800 --eirpDbm 30 --rxSensDbm -85
# 作业测算
calc.mjs gsd --altitudeM 100 --focalMm 24 --pixelPitchUm 3.3 --imgWpx 5280 --imgHpx 3956
calc.mjs survey --areaMu 500 --gsdCm 5 --imgWpx 5280 --imgHpx 3956 --enduranceMin 25
calc.mjs agri --areaMu 2000 --doseLPerMu 2 --tankL 50 --swathM 7 [--pricePerMu 8 --costPerDay 600]
calc.mjs patrol --routeKm 40 --cruiseKmh 40 --points 30 --enduranceMin 40
# 商业测算
calc.mjs tco --priceCny 45000 --sortiesPerYear 300 [--insuranceCnyYear 600 --batteryCnyYear 4000]
calc.mjs roi --capexCny 60000 --annualRevenue 90000 --annualCost 50000
calc.mjs fleet --sortiesPerDay 40 --sortieMin 6 --chargeMin 12 [--batteriesPerCraft 4]
```

通用参数：`--in 输入.json`（清单类输入）、`--out 输出.md`、`--json`。输出末尾的「口径与假设」要读；标了「默认值」的输入写进方案时注明。

## products.mjs —— 产品登记表

```shell
node scripts/products.mjs forms
node scripts/products.mjs list [--form agri] [--evidence verified] [--q 关键词]
node scripts/products.mjs show dji-matrice-400
node scripts/products.mjs compare dji-agras-t100 xag-p150-ultra-2026 --out uav/<项目>/01-select/selection-table.md [--strict]
node scripts/products.mjs add <登记.json> [--replace]
node scripts/products.mjs check [--stale-days 90]
```

证据标记：核（verified，带核验日期）/ 转（secondary）/ 线（lead）。compare 的末尾有核验清单；`--strict` 下有未核机型直接判不通过。

## verify.mjs —— 来源复核（唯一联网脚本）

```shell
node scripts/verify.mjs [--only id,id,…] [--gap 1500] [--out 报告.md] [--offline] [--root <工作区>]
node scripts/verify.mjs --list
```

类型：page（厂商页面，比对 expect 字符串）、openstd（国标检索，比对标准号与状态）、flk-law（条例原文重抓，核对 27 个条号锚点；请求间隔 ≥1.2 秒、按 bbbs 缓存 30 天）、release（GitHub 最新版本）、manual（只列出，不去抓）。默认报告写到 `uav/verification/<日期>-sources.md`（同天重跑覆盖）。有变化或失败时退出码 1。

## build-docx.mjs —— Markdown 转 Word

```shell
node scripts/build-docx.mjs uav/<项目>/10-report/plan.md uav/<项目>/10-report/plan.docx --title "无人机作业方案"
```

认识 `#` 标题、`**标签：**` 信息块、表格、引用块、有序列表、`---` 分页。生成后用 LibreOffice/Word 打开看一眼版式；表格过宽时精简 Markdown，不要删口径与来源。
