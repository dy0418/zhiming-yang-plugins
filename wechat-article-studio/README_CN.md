# wechat-article-studio（公众号内容创作专家）

一站式公众号内容创作：用 10w+ 标题样本做调研，标题打分、写正文、改写、审核、可粘贴的排版稿和封面渲染。

## 能做什么

插件只有一个技能 `wechat-article-studio`，背后是零依赖的 Node 脚本：

| 步骤 | 脚本 | 产物 |
|---|---|---|
| 找样本 | `gzh.mjs corpus stats / add / add-file` | 同类爆款标题画像，样本库在 `<工作区>/gzh/corpus.jsonl` |
| 标题 | `gzh.mjs titles` | 候选排序、0—100 的启发式指数、像哪种公式、风险；同类爆款和非爆款各满 20 条时做数据校正 |
| 正文 | 无 | 按八种结构原型之一写 `article.md` |
| 改写 | `gzh.mjs audit --against <原稿>` | 与原稿的重合度和连续 10 字以上相同的片段 |
| 审核 | `gzh.mjs audit` | 违禁词命中、指标对照、需核实的事实性断言；需修改时退出码为 3 |
| 排版 | `gzh.mjs format` | 只有行内样式的 `article.html`，图片以 data URI 嵌入 |
| 封面 | `gzh.mjs cover build` | 900×383 或 900×900 的 PNG，七种版式，带字号缩放、溢出、安全区和对比度检查 |

## 目录

```text
.cursor-plugin/plugin.json
skills/wechat-article-studio/
  SKILL.md                 流程编排
  references/              01-research 到 07-publish，以及 cli
  assets/                  library.json、lexicon.json、themes.json、covers.json、cover.css、fit.js
  scripts/gzh.mjs          命令入口
  scripts/lib/             cli、text、markdown、features、corpus、score、audit、format、browser、cover
test/                      单元测试、端到端冒烟测试和夹具
```

## 运行条件

- Node.js 18 以上（测试需要 22 以上，因为用 `zlib.crc32` 生成夹具图片）。
- 渲染封面需要本机有 Chrome、Edge 或 Chromium；不在常见位置时设置环境变量 `GZH_BROWSER` 或传 `--browser`。

## 测试

```shell
node test/summary.mjs     # 单元测试，只打印失败项
node test/smoke.mjs       # 在临时工作区里跑一遍端到端
```

## 说明

- **联网**：脚本不联网。技能会指示代理用宿主的检索工具去找公开的 10w+ 标题盘点。
- **依赖**：没有。不安装也不打包任何 npm 包。
- **写文件**：`<工作区>/gzh/`（每篇文章一个目录，加共用的 `corpus.jsonl`），以及系统临时目录下的浏览器配置目录，渲染完即删。
- **执行命令**：`node scripts/gzh.mjs <命令>`；渲染封面时以无头模式启动本机的 Chromium 内核浏览器。
- **钩子与 MCP**：没有。
- **副作用**：只有运行 `corpus add` 或 `corpus add-file` 时才往 `gzh/corpus.jsonl` 追加记录。不发布、不上传、不外传任何内容。
- **数据来源**：内置标题库在 `assets/library.json` 里注明了公开来源和日期。评分权重是经验值，不是统计结论，技能里也是这么写的。
