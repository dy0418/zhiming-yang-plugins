# 精准翻译（precision-translator）

Cursor 插件：把文档、界面文案、代码说明、字幕、网页、多语言资源文件译成另一种语言。译文读起来像目标语的母语者写的，同时代码、占位符、标签、链接一个字符都不会被改动——后者不靠自觉，靠脚本核对。

## 能做什么

- **保护再翻译**：翻译前把代码块、行内代码、各种写法的占位符、HTML 标签、链接换成标记，生成骨架；译完回填，脚本逐项核对，有问题就不写出文件
- **与原文逐项比对**：占位符、代码块、链接有没有被动过，段落、标题、列表、表格的结构有没有走样，有没有整段漏译、某段过短过长
- **ICU 复数与性别**：`{count, plural, …}`、`{gender, select, …}` 的结构校验；复数分支按目标语言提示（数据来自 CLDR 49，225 种语言）
- **JSON 资源文件**：只抽出字符串值，回写时按原文位置替换，缩进、键序、数字写法逐字符保留
- **多格式**：Markdown、纯文本、HTML、字幕（SRT、VTT）、CSV，各有一套识别规则
- **翻译方法**：准确与流畅、复数与性别、语域（你和您、du 和 Sie、敬语）、文化适配、分语言要点、各格式处理、通读清单

## 结构

```text
precision-translator/
├── .cursor-plugin/plugin.json       清单
├── skills/precision-translator/
│   ├── SKILL.md                    工作流程与规则
│   ├── references/                 翻译方法与脚本用法（9 份）
│   │   └── plural-rules.md         全部语言的复数分支表（由 CLDR 数据生成）
│   └── scripts/
│       ├── translation-guard.mjs   命令行：protect / restore / verify / extract / plurals
│       ├── lib/                    识别、比对、ICU 解析、JSON 扫描、CLDR 复数求值
│       └── data/cldr-plurals.json  CLDR 复数数据（Unicode License，见同目录 LICENSE-CLDR.txt）
├── test/                           node:test 测试
└── tools/                          开发用：生成数据表、变异检查
```

## 环境与配置

脚本零依赖，需要 Node.js 18 及以上，运行时不联网，不需要任何密钥。翻译本身由模型完成，不调用外部翻译服务。

## 自测

```bash
node --test "test/*.test.mjs"       # 63 条测试
node tools/mutation-check.mjs       # 变异检查：逐个改坏关键逻辑，确认测试能抓到
```

## 说明

- 脚本只核对结构和受保护内容；译文准不准、顺不顺，要按 `qa-checklist.md` 通读。
- 缩进式代码块、代码块内部、LaTeX 公式不在自动保护范围内，见 `references/guard-scripts.md` 第六节。
- JSON 只支持严格格式（无注释、无尾逗号）。
