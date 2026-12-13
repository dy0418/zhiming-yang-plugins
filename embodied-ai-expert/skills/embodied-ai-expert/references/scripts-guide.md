# 脚本用法

五个脚本都在技能目录的 `scripts/` 下，只依赖 Node.js 18 及以上自带的能力，不用装任何包。路径里有空格就加引号：

```shell
node "<技能目录>/scripts/chain.mjs" ...
node "<技能目录>/scripts/products.mjs" ...
node "<技能目录>/scripts/calc.mjs" ...
node "<技能目录>/scripts/verify.mjs" ...
node "<技能目录>/scripts/build-docx.mjs" ...
```

自测：`node "<插件目录>/test/smoke.mjs"`，不联网。

没有 Node 时：项目目录手工建、`project.json` 手工改；表格和算术逐步列出来；覆盖卡用 `references/examples/coverage-card-example.json` 的样子手写并自己逐环核对。

脚本的输出是数据底稿，不是结论。读完输出后，结合你对项目的了解写判断；脚本提示「样本还少」「不够用」时不要硬下结论。

工作区：产物默认写到工作区的 `embodied-ai/` 下。工作区取宿主给的 `CLAUDE_PROJECT_DIR`，没有就取当前目录；可以用 `--root <工作区>` 指定。

路径怎么写：本文和各阶段手册的示例里，`01-form/…`、`02-design/chain.json` 这类相对路径都是相对**项目目录**（`embodied-ai/<项目>/`）的。命令在工作区根目录运行时，把它们写成 `embodied-ai/<项目>/01-form/…`。`chain.mjs` 的 `<项目目录>` 参数同理：在工作区根目录运行写 `embodied-ai/<项目>`，在项目目录里运行写 `.`。示例里出现的 `data-budget.json`、`candidates.json` 这类文件是自己按说明写好的输入文件，路径写对即可。

## 一、chain.mjs：项目进度与全链路覆盖

```shell
node chain.mjs init <项目目录> --name "<项目名称>" [--mode <路线>]     # 路线：self-develop、buy-integrate、hybrid、research、evaluate
node chain.mjs status [项目目录] [--root <工作区>]                      # 不带目录时列出全部项目
node chain.mjs done <项目目录> <阶段 id> [--allow-missing --note "<原因>"]
node chain.mjs skip <项目目录> <阶段 id> --note "<原因>"
node chain.mjs reopen <项目目录> <阶段 id>
node chain.mjs mode <项目目录> <路线 id>
node chain.mjs form <项目目录> <形态 id>
node chain.mjs decide <项目目录> --note "<决策>"
node chain.mjs assume <项目目录> --note "<假设>"
node chain.mjs template <项目目录> [--mode <路线>] [--form <形态>]       # 生成 02-design/chain.json 骨架
node chain.mjs cover <chain.json> [--md <输出文件>]                      # 检查覆盖卡
node chain.mjs asks [<段 id> | <环 id>]                                  # 列出每一环要回答的问题
```

- 阶段 id：`brief`、`form`、`design`、`data`、`model`、`integration`、`eval`、`safety`、`pilot`、`scale`、`report`。
- `done` 会检查必需产物，缺了拒绝标记完成；`design` 这一步还会检查覆盖卡，有待定的环同样拒绝。确实做不出来时用 `--allow-missing --note`。
- `skip` 必须写原因，状态里会留下记录。
- `reopen` 把某个阶段改回待办，并把它之后已完成的阶段标成「需重做」。
- 项目目录名只用小写字母、数字和连字符；中文名通过 `--name` 写进 `project.json`。

覆盖卡（`chain.json`）的写法：

| 字段 | 说明 |
|---|---|
| `project` | 项目目录名 |
| `mode` | 路线 |
| `form` | 产品形态 id（见 `products.mjs forms`），没定时写 `undecided` |
| `route` | 一句话说明总体路线 |
| `nodes` | 十八个环，键是环 id（`chain.mjs asks` 可查） |
| `nodes.<环>.approach` | `design` 自研、`buy` 外购、`reuse` 复用或开源、`na` 不涉及、`todo` 待定 |
| `nodes.<环>.decision` | 结论，带关键数字；除了「不涉及」和「待定」都要写 |
| `nodes.<环>.owner` | 负责人 |
| `nodes.<环>.open` | 未决事项；标「不涉及」时必须在这里或 `note` 里写理由 |

完整示例：`references/examples/coverage-card-example.json`。

## 二、products.mjs：产品登记表

```shell
node products.mjs forms
node products.mjs list [--form <形态>] [--kind <类别>] [--evidence verified] [--country CN] [--max-usd 13500] [--q <关键词>] [--json]
node products.mjs show <产品 id>
node products.mjs compare <产品 id> [<产品 id>...] [--out 文件.md] [--strict] [--stale-days 90]
node products.mjs add <products.json> [--replace] [--root <工作区>]
node products.mjs check [--root <工作区>] [--stale-days 90]
```

- 类别：`robot` 整机、`component` 零部件、`software` 软件平台、`model` 模型、`benchmark` 基准与数据集。
- 证据标记：`verified` 核、`secondary` 转、`lead` 线。
- `compare` 的输出自带核验清单；`--strict` 时只要有未核验或过期的条目就退出 1。
- 内置登记表在 `data/seed-products.json`；工作区 `embodied-ai/registry/products.json` 里的同名条目优先。

登记文件（给 `add` 用）的写法：

```json
{
  "products": [
    {
      "id": "vendor-model-x",
      "name": "厂商 型号 X",
      "vendor": "厂商",
      "country": "CN",
      "form": "humanoid-full",
      "kind": "robot",
      "summary": "一句话定位",
      "specs": { "身高": "170 cm", "负载": "5 kg", "价格": "面议" },
      "num": { "heightCm": 170, "weightKg": 60, "payloadKg": 5, "enduranceH": 4, "priceUsd": 0, "priceCny": 0 },
      "status": "on-sale",
      "openness": "SDK、ROS 2 接口等情况",
      "evidence": "verified",
      "source": "https://厂商官网/产品页",
      "verified": "2026-12-13"
    }
  ]
}
```

- `id` 只用小写字母、数字和连字符。
- `num` 里只认 `heightCm`、`weightKg`、`dof`、`dofMax`、`payloadKg`、`enduranceH`、`priceUsd`、`priceCny`；不确定的就不填。
- `evidence` 是 `verified` 时必须给 `source`（或 `sourceId`）和 `verified`（日期，不能晚于今天）；其他标记不能带核验日期。
- `status`：`on-sale`、`available`、`pilot`、`announced`、`research`、`discontinued`、`unknown`。
- 只知道名字、没有核过的，`evidence` 写 `lead`，可以给 `checkUrl` 写上去哪核。

## 三、calc.mjs：工程估算

```shell
node calc.mjs <子命令> --参数 值 ... [--in 输入.json] [--out 输出.md] [--json]
node calc.mjs --list
node calc.mjs <子命令> --help
```

参数直接写在命令行上；清单类的参数（负载、热源、相机、物料）放进 JSON 文件用 `--in` 传入。比例可以写 `85%`、`85` 或 `0.85`；写成大于 1 的数时按百分数理解，并写进假设。没提供的可选参数用默认值，输出里标「默认值」。全部参数和默认值用 `--help` 看。

| 子命令 | 算什么 | 必填 | 清单类参数 |
|---|---|---|---|
| `joint` | 旋转关节的峰值与均方根力矩、电机选型要求 | `--mass`（kg）`--com`（m）`--maxSpeed`（rad/s）`--accel`（rad/s²）`--ratio` | — |
| `battery` | 续航、换电次数、放电倍率 | `--batteryWh`，再加负载清单或 `--avgPower` | `loads`：`name`、`power`（W）、`duty`（%） |
| `thermal` | 散热余量、需要哪种散热 | `--surfaceM2`，再加热源清单或 `--heatW` | `heatSources`：`name`、`power`（W）、`toHeat`（%，默认 100） |
| `stability` | 负载前伸时的抗倾覆裕度 | `--robotMass` `--footLength`（m）`--payloadMass` `--reach`（m） | — |
| `latency` | 端到端时延、断流时长、指令年龄 | `--actionTokens` `--decodeTps` `--actionsPerChunk` `--actionHz`，预填充用 `--prefillTokens` 加 `--prefillTps` 或直接 `--prefillMs` | — |
| `train` | 训练需要的 GPU 时和墙钟时间 | `--paramsB` `--hours` `--fps` `--tokensPerFrame` `--gpus` `--achievedTflops` | — |
| `data` | 遥操作数据体积、采集工位与人员 | `--hoursTarget`，再加相机清单；`--weeks` 和 `--stations` 至少一个 | `cameras`：`name`、`width`、`height`、`fps`、`bpp`（可选）；`streams`：`name`、`mbps` |
| `sim` | 仿真吞吐：每天仿真时长与回合数 | `--gpus` `--envsPerGpu` `--stepsPerSec` `--controlHz` `--episodeSec` | — |
| `ci` | 成功率的 Wilson 置信区间 | `--n` `--k` | — |
| `sample` | 把区间半宽压到目标所需的试验次数 | `--halfWidth` | — |
| `zero-failure` | 无失败验证所需的试验次数 | `--reliability` | — |
| `detect` | 检出两组成功率差异所需的每组次数 | `--p1` `--p2` | — |
| `compare` | 两组成功率的差异、置信区间与检验 | `--n1` `--k1` `--n2` `--k2` | — |
| `reliability` | 平均无故障时间及其置信下限、干预频率 | `--hours` 或 `--mtbfH` | — |
| `fleet` | 远程接管需要的操作员数量 | `--robots` `--interventionsPerHour` `--minutesPerIntervention` | — |
| `bom` | 物料成本、成本大头、售价参考区间 | 物料清单 | `items`：`name`、`cost`（单价）、`qty`（默认 1） |
| `tco` | 总拥有成本与每个有效工作小时的成本 | `--price` | — |
| `roi` | 相对人力的回本周期、净现值、回报率 | `--capex` `--laborCostPerMonth` `--laborEquivalent` | — |

示例文件在 `references/examples/`：`battery-example.json`、`data-budget-example.json`、`bom-example.json`。

例：

```shell
node calc.mjs joint --mass 3 --com 0.3 --maxSpeed 3 --accel 15 --ratio 100
node calc.mjs battery --in references/examples/battery-example.json --out "02-design/battery-estimate.md"
node calc.mjs latency --prefillTokens 480 --prefillTps 2400 --actionTokens 40 --decodeTps 40 --actionsPerChunk 8 --actionHz 20 --targetSpeed 0.2
node calc.mjs ci --n 100 --k 87
node calc.mjs sample --halfWidth 5% --tasks 4
node calc.mjs roi --capex 300000 --laborCostPerMonth 10000 --laborEquivalent 1 --robotsPerOperator 5 --operatorSalaryPerMonth 10000
```

输出是 Markdown（`--json` 输出数据）。`--out` 指定的文件已存在时会拒绝覆盖。每个输出末尾有「口径与假设」，写进方案时一起带上。

## 四、verify.mjs：来源复核

```shell
node verify.mjs                              # 全部来源，需要联网，几分钟
node verify.mjs --only unitree-g1,std-embodied-data
node verify.mjs --list                       # 列出来源清单
node verify.mjs --offline                    # 只列清单，不联网
node verify.mjs --refresh-baseline           # 把当前国标检索结果收进工作区的基线（只跑国标部分，约一分钟）
```

- 按 `data/sources.json` 和 `data/standards.json` 重新抓取：期望的内容还在不在、软件的新版本、国标的状态有没有变。
- 国标检索有一份基线（`data/standards-known.json`）：检索结果里一直都有、但不重点跟踪的其他标准，比如同号的别的部分、已废止的旧版。只有基线之外的标准号才算「新出现」；基线里的标准状态变了也会报。确认新出现的标准无误后，用 `--refresh-baseline` 把它收进工作区 `embodied-ai/verification/standards-baseline.json`（工作区的基线优先于内置的）。
- 报告写到工作区 `embodied-ai/verification/<日期>-sources.md`；有来源出问题时退出 1。
- 请求之间有间隔（默认 1.5 秒，`--gap` 可调，不能低于 200 毫秒），不要频繁跑。
- 抓取失败会自动重试一次（排除偶发的网络错误）；仍失败的在报告里标「已重试一次仍然失败」。用别的工具核验同一个地址却得到不同结果时，先怀疑请求头：有的厂商站点会按请求头里的字样拦截并返回 404（优必选官网会拦截 UA 里含 `verification` 的请求），脚本用的请求头已避开。先换请求头再判断页面是不是真的没了。
- 抓不到的来源（iso.org 等）在报告里列为「需人工核对」。
- 这是插件里唯一联网的脚本，其余脚本都不发网络请求。

## 五、build-docx.mjs：Markdown 排成 Word

```shell
node build-docx.mjs <输入.md> <输出.docx> [--title "文档标题"] [--no-header]
```

认识的写法：`#` 到 `####` 标题、`**粗体**`、`*斜体*`、`` `等宽` ``、链接、`>` 引用、`-` 和 `1.` 列表、`| 表格 |`（第二行写 `|---|---|`）、单独一行的 `---` 分页、标题后面的「**标签：** 内容」信息块。其余按普通段落处理，不会丢字。输出文件已存在时拒绝覆盖。生成后打开看一眼版式，表格过宽时回头精简 Markdown。
