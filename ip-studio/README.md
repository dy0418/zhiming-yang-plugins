# 个人 IP 打造流水线（ip-studio）

把一个人从零打造成能涨粉、能变现的自媒体账号的 ZCode 插件。九个阶段依次是：建档与调研、定位、人设与账号搭建、内容体系、内容生产、分发运营、变现设计、数据复盘、方案汇总。面向抖音、小红书、视频号。

每个阶段的产物都写进工作区 `ip-studio/<项目>/` 下的文件，后一阶段只读磁盘上的前置产物，所以可以一次跑完整条链，也可以只做其中一段，中断后能接着跑。全链路跑完得到一份《IP 打造方案》（Markdown 加 PPT）。

## 组成

```text
ip-studio/
├── .zcode-plugin/plugin.json
├── package.json                    自测入口
├── test/ip.test.mjs                状态工具与 PPT 生成器的自测，不需要联网
└── skills/ip-studio/
    ├── SKILL.md                    总控：任务路由、流水线、检查点、底线
    ├── references/                 分阶段手册，用到哪份读哪份
    │   ├── 01-foundation.md        建档与调研
    │   ├── 02-positioning.md       定位
    │   ├── 03-persona.md           人设与账号搭建
    │   ├── 04-content-plan.md      内容支柱、选题库、内容日历
    │   ├── 05-production.md        单条内容的脚本、分镜、文案
    │   ├── 05b-media-assets.md     生成图片、视频、配音
    │   ├── 06-distribution.md      分发与冷启动
    │   ├── 07-monetization.md      变现设计
    │   ├── 08-review.md            指标体系与数据复盘
    │   ├── 09-plan.md              方案汇总
    │   ├── platform-rules.md       三个平台的写作限制与来源
    │   ├── project-layout.md       项目目录、状态文件字段
    │   ├── deck-guide.md           方案 PPT 的 deck JSON 字段
    │   └── deck-example.json       虚构示例
    └── scripts/
        ├── ip.mjs                  状态工具：init、status、done、reopen
        └── build-deck.mjs          方案 PPT 生成器
```

## 依赖

- 状态工具和生成器需要 Node 20 以上。没有 Node 时，技能会改为直接读写 `project.json`（字段见 `references/project-layout.md`）。
- PPT 生成器需要 `pptxgenjs`（`npm install -g pptxgenjs`），生成器会自动到全局 npm 目录里找。
- 图片、视频、配音的生成依赖环境里已有的生成类工具或插件（例如 image-generation、video-generation、role-voice-tts）。这些工具不存在时，技能只交付提示词清单和分镜，并如实说明。

生成类工具会消耗额度或产生费用。技能在生成前会先列出清单征得同意；真人出镜的画面始终需要本人拍摄。

## 自测

```shell
npm test
```

## 安装

通过本地插件市场安装（清单在本目录旁的 `plugins/marketplace.json`），或在 ZCode 里依次执行「插件市场 → 添加 → 添加插件市场 → 个人 → 安装」。安装后新建任务，选择本插件的技能，例如发送：

> 我想做一个帮职场人准备面试的账号，我自己做过八年 HR。帮我跑一遍 IP 打造流水线。

预期：工作区出现 `ip-studio/<项目>/`，里面的 `project.json` 记录九个阶段的进度，各阶段文件陆续写入，跑到定位结束时给出两三个方向等你选。
