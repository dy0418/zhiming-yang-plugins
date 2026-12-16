# 脚本使用指南

所有脚本零依赖，需要 Node.js ≥ 18。都在本技能的 `scripts/` 下。脚本的输出是数据底稿，不是结论——读完输出要结合场景写判断；样本不足的提示出现时不要下结论。

## chain.mjs — 项目状态与环节门禁

```shell
node chain.mjs init "smart-driving/<项目>" --name "城市NOA SUV" --role pm
node chain.mjs status "smart-driving/<项目>"       # 看进度（缺目录列出全部项目）
node chain.mjs done "smart-driving/<项目> <环节id>"  # 产物齐才放行
node chain.mjs reopen "smart-driving/<项目> <环节id>"
node chain.mjs role "smart-driving/<项目> safety"   # pm|system|algorithm|test|safety|ops|investor|learner
node chain.mjs stage "smart-driving/<项目> development"  # concept|development|sop|in-service
node chain.mjs decide/assume "smart-driving/<项目> <内容>" --note "<理由>"
```

环节 id：definition, architecture, perception, planning, data-sim, safety, security, validation, production, operations, incident, business, plan。

## asil.mjs — 功能安全

```shell
node asil.mjs hara 06-safety/hara.csv --md 06-safety/hara.md --csv 06-safety/hara-rated.csv
node asil.mjs level 3 4 3          # 单条 S/E/C → ASIL
node asil.mjs decompose D          # 分解方案候选
node asil.mjs metrics D            # SPFM/LFM/PMHF 目标
node asil.mjs road 06-safety/hara.csv   # 附加控制方向提示
```

hara.csv 列：`id,situation,hazard,s1,e1,c1,note`（s1/e1/c1 取 1–4）。定级表与指标是 ISO 26262 通用口径〔转〕。

## odd.mjs — ODD 描述与检查

```shell
node odd.mjs template > odd.json   # 模板起步
node odd.mjs check odd.json --md 01-definition/odd-check.md
```

十个字段：level, road, area, speed, weather, lighting, infrastructure, traffic, takeover, exclusions。L3+ 必须给 takeover 数值；L2 文案出现「自动驾驶」会被提示违规。退出码 3 = 有缺项。

## metrics.mjs — 车队指标

```shell
node metrics.mjs analyze events.csv --md 10-operations/metrics-report.md --baseline 3.1
node metrics.mjs estimate --mpi 2 --speed 30 --hours 8 --fleet 10
```

events.csv 列：`date,mileage_km,event_type,severity,note`。event_type 常用：takeover/disengage/mrc/collision。纯里程行 event_type 留空、只填里程。输出 MPI（每千公里）、接管间隔、碰撞率（每百万公里）+ Wilson 95% 区间 + 样本量提示。

## trace.mjs — 需求追溯

```shell
node trace.mjs template            # 打印表头示例
node trace.mjs check requirements.csv --md 08-validation/trace-report.md
```

CSV 列：`id,level,upstream,verify,title`。level 默认层级 scene,sys,lsw,sw,hw,ts,vr（可 `--levels` 自定义）。检查孤儿、断链、无验证、不可达顶层；退出码 3 = 有问题。

## cost.mjs — 成本与商业测算

```shell
node cost.mjs template-bom > bom.csv
node cost.mjs bom bom.csv --md 12-business/cost.md
node cost.mjs robotaxi --price 20 --daily-km 300 --fare 2 --days 350 --ops 400 --insurance 15000 --conversion 10 --md 12-business/robotaxi.md
node cost.mjs subscription --cars 200000 --attach 0.3 --monthly 60 --md 12-business/sub.md
```

bom.csv 列：`item,qty,unit_cost,note`；note 里写「假设」的行会在汇总里单列。所有价格是输入假设，输出只做算术。

## check-std.mjs — 国标在线复核

```shell
node check-std.mjs list [关键词]        # 内置清单（43 条，2026-12-13 核验）
node check-std.mjs query <关键词>       # 平台实时检索
node check-std.mjs check [--md 报告.md] [--force]   # 全量复核（当日缓存）
node check-std.mjs check GB47955-2026 GB44721-2026  # 指定条目
```

数据源：全国标准信息公共服务平台（std.samr.gov.cn）。逐条比对 nature/issue/act/state，不一致标 ⚠；查询失败标 ？，**不是废止**。退出码 3 = 有不一致。

## check-policy.mjs — 政策与地方条例复核

```shell
node check-policy.mjs list              # 9 条部委政策 + 未核条目
node check-policy.mjs local [关键词]    # 11 部地方条例 + 深圳修订版要点
node check-policy.mjs check [--md 报告.md] [--force]        # gov.cn 原文可达性
node check-policy.mjs localcheck [--md 报告.md] [--force]   # flk 条例状态
node check-policy.mjs search <关键词>   # gov.cn 标题检索新文件
```

数据源：中国政府网 + 国家法律法规数据库。gov.cn 检索 recipe：`searchfield=title&sort=score`（改其他参数会返回未过滤列表）。

## 限流与礼仪

三个数据源（std.samr / gov.cn / flk）都有限流：脚本已内置节奏（1.4–1.6 秒/请求）与重试；不要并行跑多个核验命令；同一天重复跑有缓存，`--force` 才重查。
