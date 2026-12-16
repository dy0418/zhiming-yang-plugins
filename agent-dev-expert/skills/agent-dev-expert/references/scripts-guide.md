# 脚本用法

五个脚本都在本技能目录的 `scripts/` 下，零依赖，需要 Node.js 18+。命令在工作区根目录运行；测试或临时演练时用 `--root <目录>` 把产物指到别处，别写进真实工作区。

## chain.mjs — 项目进度与覆盖门

```shell
node scripts/chain.mjs init "agent-dev/support-ticket-agent" --name "智能客服工单" --mode hybrid
node scripts/chain.mjs status                                    # 列出全部项目
node scripts/chain.mjs status "agent-dev/support-ticket-agent"   # 单项目详情
node scripts/chain.mjs template "agent-dev/support-ticket-agent" # 生成 02-design/chain.json 骨架
node scripts/chain.mjs cover "agent-dev/support-ticket-agent/02-design/chain.json" [--md 覆盖报告.md]
node scripts/chain.mjs done "agent-dev/support-ticket-agent" design
node scripts/chain.mjs skip "agent-dev/support-ticket-agent" launch --note "评估项目，不部署"
node scripts/chain.mjs reopen "agent-dev/support-ticket-agent" decision
node scripts/chain.mjs mode "agent-dev/support-ticket-agent" self-develop
node scripts/chain.mjs form "agent-dev/support-ticket-agent" task-autonomous
node scripts/chain.mjs decide "agent-dev/support-ticket-agent" --note "中文场景为主，GLM 与 DeepSeek 双供应商"
node scripts/chain.mjs assume "agent-dev/support-ticket-agent" --note "日请求 5000，来自客户口头估计"
node scripts/chain.mjs asks            # 十八环每环要回答的问题
node scripts/chain.mjs asks design     # 只看一段或一环
```

- `--mode` 路线：`self-develop`（自研）、`lowcode`（低代码平台）、`buy`（采购现成）、`hybrid`（混合）、`evaluate`（只评估）。
- `--form` 形态：`copilot`、`task-autonomous`、`background-flow`、`voice-agent`、`embedded-agent`、`multi-agent`、`deep-research`、`agent-platform`。
- `done design` 会被覆盖门拦下：十八环里每环要么有 `decision`，要么标 `na` 并写理由；`todo`、空结论、做法不认识都算未决。

## products.mjs — 产品登记表

```shell
node scripts/products.mjs categories
node scripts/products.mjs list --category framework
node scripts/products.mjs list --evidence verified --q 语音
node scripts/products.mjs show langgraph
node scripts/products.mjs compare langgraph openai-agents-sdk microsoft-agent-framework --out "agent-dev/<项目>/01-decision/selection-table.md"
node scripts/products.mjs add 新条目.json [--replace]
node scripts/products.mjs check
```

- 证据标记：verified（核）/ secondary（转）/ lead（线）。`compare` 末尾的核验清单告诉你哪些只能列为待核候选。
- 核验新条目：打开官方页 → 写成 JSON（id/name/vendor/category/summary/specs/status/evidence/verified/sourceId 或 source）→ `add`。sourceId 必须在 sources.json 里存在且不是 manual。
- 登记写进工作区 `agent-dev/registry/products.json`，同名条目覆盖内置。

## calc.mjs — 计算器（16 个子命令）

```shell
node scripts/calc.mjs --list
node scripts/calc.mjs cost --help
node scripts/calc.mjs cost --in-tokens 6000 --out-tokens 1200 --in-price 4 --out-price 16 --cached-share 0.6 --rpd 8000 --out "agent-dev/<项目>/07-ops/cost-估算.md"
node scripts/calc.mjs route --cheap-cost 0.02 --premium-cost 0.15 --escalate-rate 0.15 --retry retry
node scripts/calc.mjs reliability --steps 8 --success 0.95 --target 0.9
node scripts/calc.mjs eval-sample --mode detect --baseline 0.9 --drop 0.03
node scripts/calc.mjs capacity --rps 2 --service-sec 5 --servers 10
node scripts/calc.mjs roi --tasks-month 30000 --minutes-per-task 5 --hourly-cost 45 --automate-rate 0.6 --agent-cost-per-task 0.25 --build-cost 200000
```

全部子命令：成本 `cost` `cache` `batch` `route`；设计 `context` `latency` `rag` `reliability`；评测 `eval-sample` `ab` `hitl`；运行 `capacity` `quota` `sandbox` `trace`；商业化 `roi`。`--json` 输出机器可读；`--in 输入.json` 传参数清单（命令行值优先）。比例类参数填 `0.6` 或 `60` 等价。

## verify.mjs — 来源复核

```shell
node scripts/verify.mjs --list
node scripts/verify.mjs                                    # 全量复核，报告写 agent-dev/verification/<日期>-sources.md
node scripts/verify.mjs --only mcp-spec-releases,langgraph-repo
node scripts/verify.mjs --offline                          # 不联网，列出清单
```

- 快照日期超过 30 天，或任何选型/合规决定之前跑一遍。有来源异常时退出码 1，报告里「要处理」的条目人工重读。
- `--gap` 请求间隔毫秒（默认 1500，别调小）；`--out` 自定义报告路径。

## build-docx.mjs — Markdown 转 Word

```shell
node scripts/build-docx.mjs "agent-dev/<项目>/09-report/plan.md" "agent-dev/<项目>/09-report/plan.docx" --title "智能客服工单 Agent 技术方案"
```

认识的写法：一至六级标题、表格、引用块、列表、粗斜体、等宽、链接、`---` 分页。生成后用 Word/LibreOffice 打开过一眼版式；表格过宽时回头精简。
