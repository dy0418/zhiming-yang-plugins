# 脚本用法

六个脚本都在技能目录的 `scripts/` 下，只依赖 Node 自带模块，不用装任何包（需要 Node 20 及以上）。在项目的根目录运行，路径里有空格就加引号：

```shell
node "<技能目录>/scripts/ops.mjs" ...
```

脚本以工作区（`CLAUDE_PROJECT_DIR`，没有这个环境变量时是当前目录）为基准解析相对路径。自测：`node "<插件目录>/test/smoke.mjs"`。

没有 Node 时：工程手工建，算术逐步列出来，项目状态直接改 `project.json`。

| 脚本 | 做什么 | 产物 |
|---|---|---|
| `scaffold.mjs` | 生成一套代码三端可构建的小游戏工程 | `mini-games/<项目>/` |
| `preflight.mjs` | 提审前自检三端的构建目录 | `preflight-report.md`，可选 `.json` |
| `econ.mjs` | 算单个新用户的回本 | `econ.md`，可选 `econ.json` |
| `growth.mjs` | 推演日活和容量 | `growth.md`，可选 `growth.json` |
| `ops.mjs` | 管理项目的进度 | 改动 `project.json`，结果打印在屏幕上 |

脚本的输出是数据底稿，不是结论。写进用户文件之前，先读输出末尾的假设和提示。

## 一、scaffold.mjs：生成多端小游戏工程

```shell
node scaffold.mjs "mini-games/<项目>" --name "<游戏名>" [--orientation portrait|landscape]
                 [--appid-wx <appid>] [--appid-tt <appid>] [--appid-my <appid>]
                 [--ad-wx-rewarded <广告位>] [--ad-wx-interstitial <广告位>]
                 [--ad-tt-rewarded <广告位>] [--ad-tt-interstitial <广告位>]
                 [--ad-my-rewarded <广告位>] [--ad-my-interstitial <广告位>]
```

- 目标目录里已经有 `src/config.js` 时拒绝覆盖。
- appid 和广告位可以先不填，之后在 `src/config.js` 里改。
- 生成后：

```shell
node "mini-games/<项目>/test/run.js"     # 无头自测：三端的假宿主各跑一遍主流程
node "mini-games/<项目>/dev.js" [--port 7457]   # 本地预览：起一个只监听本机的服务，在浏览器里玩
node "mini-games/<项目>/build.js" [--platform wechat|douyin|alipay|all]   # 构建，默认三端
```

- 预览页面出错时会把脚本报错画在页面底部；浏览器控制台里可以用 `__MG_APP__` 拿到应用对象。
- 构建产物在 `dist/<平台>/`，包体超过该端上限时构建脚本报错退出。

工程里的文件：

| 文件 | 作用 |
|---|---|
| `src/config.js` | 全部配置：名称、方向、三端的 appid 和广告位、插屏节流局数、兜底分享页开关、服务端地址、分享文案、版号与软著登记号、适龄提示 |
| `src/platform.js` | 平台适配层：`wx`、`tt`、`my` 和浏览器的差异都在这里 |
| `src/services.js` | 能力封装：广告、分享、存档、埋点、登录、支付 |
| `src/game.js` | 玩法，可以整个换掉 |
| `src/main.js` | 入口：开始页、对局、结算页、按钮、前后台 |
| `web/` | 浏览器预览用的页面和假宿主，不进包 |
| `test/run.js` | 无头自测 |

## 二、preflight.mjs：提审自检

```shell
node preflight.mjs "mini-games/<项目>" [--platform wechat|douyin|alipay|all] [--out 输出文件] [--json]
```

- 传工程根目录（里面有 `dist/`），或者直接传某一端的构建目录并用 `--platform` 指明是哪一端。
- 默认输出到 `<工程目录>/preflight-report.md`；提审时用 `--out` 写到项目的 `05-launch/` 下。
- 有阻断项时退出码是 1。

检查项和依据：

| 类别 | 查什么 |
|---|---|
| 结构 | `game.js`、`game.json`、微信的 `project.config.json` 和 `compileType` |
| 配置 | appid（微信的还是不是测试号）、广告位、这一端的包里有没有带进其它端的配置、服务端地址 |
| 包体 | 主包（4 M）和合计（微信 30 M，抖音和支付宝 20 M）；主包超过上限七成时提示 |
| 代码 | `eval`、`new Function`；`window`、`document`、`localStorage`、`navigator`；绕过适配层直接调 `wx.`、`tt.`、`my.`；`require` 了非相对路径；`http` 地址 |
| 合规 | 《健康游戏忠告》全文、软著登记号、支付宝的适龄提示、个人信息接口 |
| 验收 | 提醒真机上要验的项（始终列出） |

它查不出「诱导分享」这类要看界面和文案的问题，那些对照 `compliance.md` 人工过。

## 三、econ.mjs：回本测算

```shell
node econ.mjs <econ.json> [--out 输出前缀] [--json]
```

```json
{
  "currency": "¥",
  "horizon_days": 180,
  "retention": { "d1": 0.40, "d3": 0.22, "d7": 0.14, "d30": 0.06 },
  "ad_fill_rate": 0.9,
  "ads": [
    { "type": "激励视频", "views_per_dau": 3.2, "views_day0": 2.0, "ecpm": 70 },
    { "type": "插屏", "views_per_dau": 1.2, "ecpm": 25 }
  ],
  "ua": { "cpi": [0.5, 1.0] },
  "ad_credit": { "rate": 0.4, "days": 30 },
  "daily_installs": 20000,
  "targets": { "roi_d0": 0.3, "roi_d7": 0.6, "payback_days": 30 }
}
```

| 字段 | 说明 | 默认 |
|---|---|---|
| `currency` | 币种符号 | `¥` |
| `horizon_days` | 推演多少天 | 180 |
| `retention` | 留存点，`d1` 必填，可用 `d1` 到 `d7`、`d14`、`d21`、`d30`、`d60`、`d90` | — |
| `ad_fill_rate` | 广告填充率 | 1 |
| `ad_dev_share` | 广告开发者分成比例。后台的 eCPM 已是到手收入时不填 | 不填，按到手算 |
| `ads` | 广告位列表。每一项：`type`、`views_per_dau`（每个活跃用户每天看几次）、`ecpm`（千次展示收入，必填）、`views_day0`（新增当天看几次） | `views_day0` 同 `views_per_dau` |
| `iap` | 内购（只有内购游戏填）：`payers_per_1000_new`（每千个新用户里几个人付费）、`arppu`（每个付费用户的累计付费）、`dev_share`（开发者分成比例）、`realize_days`（累计付费在多少天内实现） | 不填 |
| `ua.cpi` | 单用户获取成本，写一个数或 `[低, 高]`（必填） | — |
| `ad_credit` | 广告金：`rate`（比例）、`days`（覆盖买量用户的前几天） | 0 |
| `daily_installs` | 日新增（买了算稳态收支） | 不算 |
| `targets` | 过线门槛：`roi_d0`（当日 ROI）、`roi_d7`（到第 7 天的累计 ROI）、`payback_days`（回本天数上限） | 不给则只出数字不下结论 |

**比例类的参数**（留存、填充率、分成比例、涨幅、裂变系数）写成 0.9 或 90 都行，脚本会把 90 当成 90% 并在假设里说明；超出合理范围的取值会被丢掉并提示。

**输出。** 留存与生命周期；每个活跃用户每天的收入（新增当天和之后分开）；逐个时间点的累计收入和 ROI；回本天数（只算现金，和算上广告金两种）；按日新增的稳态收支；结论（两档都过线 / 只有低成本档过线 / 都不过线）；假设与提示。

完整示例：`examples/econ-example.json`。

## 四、growth.mjs：日活推演

```shell
node growth.mjs <growth.json> [--out 输出前缀] [--json]
```

```json
{
  "currency": "¥",
  "target_dau": 10000000,
  "horizon_days": 365,
  "start_dau": 0,
  "retention": { "d1": 0.40, "d3": 0.22, "d7": 0.14, "d30": 0.06 },
  "cpi": 0.8,
  "cpi_weekly_drift": 0.02,
  "cpi_max": 1.2,
  "budget": [ { "from_day": 1, "daily": 40000 }, { "from_day": 8, "daily": 60000 } ],
  "organic_daily": 3000,
  "organic_weekly_growth": 0.02,
  "viral_coef": 0.05,
  "arpdau_ads": 0.2286,
  "arpdau_ads_day0": 0.153,
  "arpdau_iap": 0,
  "ad_credit": { "rate": 0.4, "days": 30 },
  "capacity": { "peak_concurrency_ratio": 0.1, "requests_per_session": 30, "session_minutes": 5, "sessions_per_day": 1.5 }
}
```

| 字段 | 说明 | 默认 |
|---|---|---|
| `target_dau` | 目标日活 | 1000 万 |
| `horizon_days` | 推演多少天 | 365 |
| `start_dau` | 起始日活（已经有存量的游戏填） | 0 |
| `retention` | 同上 | — |
| `cpi` | 起始的单用户成本（必填） | — |
| `cpi_weekly_drift` | CPI 每周涨多少 | 0 |
| `cpi_max` | CPI 涨到多少封顶 | 不封顶 |
| `budget` | 每日买量预算：一个数（每天固定），或 `[{ from_day, daily }]` 分段 | — |
| `organic_daily` | 每天的自然新增 | 0 |
| `organic_weekly_growth` | 自然新增每周涨多少 | 0 |
| `viral_coef` | 裂变系数：每个新用户再带来几个新用户 | 0；没有真实的分享回流数据就填 0 |
| `arpdau_ads` | 每个活跃用户每天的到手广告收入 | 0 |
| `arpdau_ads_day0` | 新增当天的广告收入 | 同 `arpdau_ads` |
| `arpdau_iap` | 每个活跃用户每天的到手内购收入 | 0 |
| `ad_credit` | 同上 | 0 |
| `capacity` | 容量估算用的四个数：高峰同时在线占日活的比例、每次会话的请求数、平均会话时长（分钟）、每个日活用户每天打开几次 | 0.1、30、5、1.5 |

**输出。** 第几天达到目标日活、到那天累计花了多少、现金最紧时要垫多少；三个里程碑（100 万、500 万、目标）；守住目标每天要多少新增和买量花费；服务端容量量级；逐日推演表；假设与提示。

留存和 ARPDAU 要和同一项目的 `econ.md` 一致（ARPDAU 取「之后每天」的合计）。

完整示例：`examples/growth-example.json`。

## 五、ops.mjs：项目进度

| 命令 | 作用 |
|---|---|
| `init <项目目录> --name "<名称>" [--platforms wechat,douyin,alipay]` | 新建项目和全部子目录 |
| `status [项目目录]` | 看某个项目的进度和下一步的过线条件；不带目录时列出所有项目 |
| `done <项目目录> <环节 id>` | 标记完成，会检查必需的产物；缺时用 `--allow-missing --note "<原因>"` |
| `reopen <项目目录> <环节 id>` | 改回待办，后面已完成的环节标成需重做 |
| `lifecycle <项目目录> <阶段>` | 记录周期阶段 |
| `decide`、`assume <项目目录> --note "<内容>"` | 记录用户拍板的决策和你的假设 |
| `code <项目目录> <代码目录>` | 记下代码放在哪 |
| `gate <项目目录> <环节 id>` | 看这个环节的过线条件和产物 |
| `--root <目录>` | `init` 和不带目录的 `status` 用的根目录，默认是工作区下的 `mini-game-ops/` |

环节的 id：`concept`、`prototype`、`build`、`integrate`、`launch`、`test`、`scale`、`operate`。

周期阶段：`idea`、`prototype`、`pre-launch`、`testing`、`scaling`、`stable`、`decline`。

没有 Node 时，手工建目录，`project.json` 照这个样子写：

```json
{
  "name": "<游戏名>",
  "lifecycle": "idea",
  "platforms": ["wechat", "douyin", "alipay"],
  "code_dir": "",
  "created": "2026-12-13 10:00",
  "stages": { "concept": { "state": "todo", "at": "", "note": "" } },
  "decisions": [],
  "assumptions": []
}
```

`state` 用 `todo`、`done`、`stale`、`skipped`。
