# xhs-note-studio 小红书图文笔记：自动选题、成稿、发布

说一句「自动发一篇」，从热点里选题目、定做法、查证、成稿、出图、填进小红书创作服务平台，你只确认选题和发布。也可以给一个主题，直接产出整套配图和文案。

## 能做什么

- **自动选题**：从百度热搜、抖音、知乎、头条、B站、36氪、豆瓣、东方财富、IT之家等十四个热榜和资讯源聚合热点，按科技、AI、智驾、具身智能、互联网、金融、热播剧打标，剔除负面和时政，给出带来源名次和角度的候选。
- **每篇不重样**：按发布历史轮换体裁、风格、封面、内页骨架、结尾、开头写法和标题钩子，上一篇用过的这次不用。八个体裁（快讯拆解、问答体、备忘录体、便签清单、数据对比、观点体、教程体、手账体），十七套风格，封面十一种版式、内页十五种、结尾两种。
- **像人写的**：成稿先过一道检查，给 AI 味、同质化、标题钩子、合规用词打分，不通过不渲染。规则来自九条写法（不写新闻导语、不用 emoji 当小标题、句子有长有短、该判断就判断）和一份对照真实笔记校准过的词表。
- **自动成稿出图**：查官方原文核对事实，写成 `deck.json`，渲染成 1242×1660 的图（小红书 3:4 推荐尺寸）。手写便签、横线手账、大字报用开源的手写体和展示体。
- **自动上传填写**：在 ZCode 内置浏览器里打开创作服务平台，按顺序传图、填标题正文、插入话题，读回核对。
- **发布**：停下来等你确认，再点发布；也可以存草稿。发布历史会记下这一篇的样子，下一篇轮换和查重都靠它。
- **手动模式**：给主题就出图，也能按一句话描述或参考图定制风格。

## 用法

安装后在对话里直接说：

```
自动发一篇小红书
```

你会先看到一张热点候选表，选一个题目；之后它自己定做法、查证、写稿、过检查、出图、填好页面，再问一次是否发布。没登录的时候会在同一轮提醒你登录。

给主题的时候照旧：

```
用 xhs-note 做一套「新手养猫避坑指南」的小红书，奶油风，6 张，再给我两个备选封面
```

```
照这张图的风格，给「周末 city walk 路线」出封面和配图，文案也要
```

产物在一个输出目录里：`plan.json`（这一篇的做法）、`images/`（按文件名顺序上传）、`文案.md`、`preview.html`、`deck.json`、`report.json`。要调整就改 `deck.json` 再重渲染。

## 环境要求

- Python 3.8 或更高（ZCode 自带的 `zcode-python` 即可），渲染脚本和字体脚本只用标准库。
- Node.js 18 或更高（选题、方案、检查、查证脚本只用内置模块）。
- 本机装有 Chrome、Edge 或其他 Chromium 内核浏览器。渲染用无头模式，使用独立的临时配置目录。
- 自动发布要用 ZCode 的内置浏览器，第一次需要你登录一次小红书创作服务平台。
- 中文字体默认用系统自带的。手写体和展示体是可选的：`zcode-python skills/xhs-note/scripts/fonts.py install` 下载三款开源字体（约 50 MB）到 `xhs-notes/_fonts/`，不装也能用，手写感弱一些。

## 联网、写文件和副作用

- `pipeline.mjs topics` 会请求各平台的公开热榜接口，不带任何账号信息。`web.mjs` 会请求你指定的网址和百度搜索。
- `fonts.py install` 会从 GitHub 的发布页下载三款字体（霞鹜文楷、小赖字体、得意黑，都是 SIL Open Font License 1.1），请求里带一个说明用途的 User-Agent。只在你运行它的时候下载。
- `render.py` 本身不联网，只有 `deck.json` 里写了 `http(s)` 图片地址时浏览器才会去取这张图。
- `pipeline.mjs plan` 和 `lint.mjs` 不联网，只读本地的发布历史和之前笔记的 `deck.json`。
- 写文件的位置：`deck.json` 所在目录（或 `--out` 指定的目录）、工作区的 `xhs-notes/_topics/`（选题结果）、`xhs-notes/_research/`（抓下来的网页）、`xhs-notes/_fonts/`（可选字体）、`xhs-notes/publish-log.jsonl`（发布历史），以及系统临时目录。
- 发布步骤通过浏览器操作你自己的小红书账号：上传图片、填写内容、插入话题，并在你确认后点击发布。没确认不会发布。平台会自动把没发完的内容存成本地草稿，也会自动给笔记关联平台活动。

## 目录结构

```
skills/xhs-note/
  SKILL.md              工作流程与规则
  references/
    auto-pipeline.md    自动流水线每一步怎么做，遇到状况怎么处理
    recipes.md          八个体裁，plan 怎么轮换，怎么加体裁
    hooks.md            封面、标题钩子、开场、互动的做法和合规护栏
    topics.md           选题的来源、筛选规则和调法
    publish.md          浏览器里发布的步骤和实测结论
    research.md         查证的方法
    deck-format.md      deck.json 的全部字段与各版式容量
    styles.md           十七套风格、定制方法、覆盖项一览、可选字体
    copywriting.md      文案的九条写法（带新旧对照）与用词自查
  assets/
    styles.json         十七套内置风格的定义
    layouts.json        封面、内页、结尾的全部版式
    recipes.json        体裁库
    lint-rules.json     检查规则：合规词、AI 腔词表、钩子词表（渲染器、plan、lint 共用）
    topics-lexicon.json 自动选题用的词典：领域词、正面词、负面词、时政词
    template.html       页面骨架
    card.css            版式与样式
    card.js             生成页面、自动适配、溢出检测
  scripts/
    render.py           deck.json → PNG + 文案 + 报告
    fonts.py            可选字体的查看与下载
    pipeline.mjs        自动选题（topics）、创作方案（plan）、发布历史（log）
    lint.mjs            成稿后的检查与打分
    web.mjs             查证用的网页工具
    xhs-publish.mjs     浏览器里的发布步骤
    lib/                上面几个脚本的核心逻辑
test/                   回归测试和离线样本
```

脚本单独调用的方法：

```
zcode-python skills/xhs-note/scripts/render.py <输出目录>/deck.json [--only 3,5] [--scale 2]
zcode-python skills/xhs-note/scripts/fonts.py list
node skills/xhs-note/scripts/pipeline.mjs topics [--n 6] [--domains ai,smart-driving]
node skills/xhs-note/scripts/pipeline.mjs plan --title "选题" --out <笔记目录>
node skills/xhs-note/scripts/lint.mjs <笔记目录>/deck.json
node skills/xhs-note/scripts/pipeline.mjs log --list
node skills/xhs-note/scripts/web.mjs fetch <网址>
```

退出码：`render.py` 0 全部出图，2 `deck.json` 写错或找不到浏览器，3 有页面渲染失败；`pipeline.mjs` 0 正常，2 参数错误，3 所有来源都失败；`lint.mjs` 0 通过，1 不通过，2 参数错误；`fonts.py install` 3 有字体没装上。

## 测试

```
node --test "test/*.test.mjs"
```

147 个测试。选题、方案、检查、查证、发布步骤的纯逻辑全部离线，榜单解析用的是从真实响应裁出来的样本；资源对账（样式表、风格库、版式清单之间是否一致）也离线；字体工具的测试要本机能跑 `zcode-python`，找不到会跳过。渲染冒烟测试默认跳过，设 `XHS_RENDER_SMOKE=1` 才跑（要启动浏览器，把全部 28 种版式各渲染一遍，约半分钟）。

## 说明

- 检查器看的是「样子」，看不出对错：分数过了，还要自己读一遍正文。
- 热榜接口的结构随时可能变，变了解析器会报错，不会悄悄返回空结果。候选表下面有每个来源的状态。
- 选题的「正面 / 负面」是按关键词判断的，会有漏网和误伤，候选只是起点。
- 微博热搜、猫眼、财联社这几个来源被对方拦截，普通请求读不到。
- 小红书是否介意浏览器自动化操作没有核实过，所以默认停在发布前，由你点最后一下确认。
- 平台对 AI 生成内容要不要声明、怎么声明，没有核实过规则原文；发布前看一眼创作服务平台上当页的提示。
- 没装可选字体时手写体退到系统的楷体，同一套风格在 Windows 和 macOS 上字形略有差别。
- `hooks.md` 里的做法是内容制作的通用经验，不是平台数据。平台的推荐机制、最佳发布时间没有一手资料，插件里不写。
