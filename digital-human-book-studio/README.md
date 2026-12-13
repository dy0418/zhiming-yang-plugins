# 数字人读书号流水线（digital-human-book-studio）

把一本书深度拆解，做成数字人出镜解说的系列短视频的 ZCode 插件。十三个阶段分成三级：账号（定位、数字人、栏目与视觉、节奏与变现），书（导入原文、深度拆解、素材库、系列规划），期（稿件、配音、画面、合成、发布包）。出的是 1080×1920 的竖屏成片，面向抖音、小红书、视频号。

每个阶段的产物都写进工作区 `book-studio/<账号>/` 下，后一阶段只读磁盘上的前置产物，所以可以一次跑完整条链，也可以只做其中一段，中断后能接着跑。

## 组成

```text
digital-human-book-studio/
├── .zcode-plugin/plugin.json
├── package.json                    自测入口
├── test/                           自测，不需要联网
└── skills/digital-human-book-studio/
    ├── SKILL.md                    总控：任务路由、十三个阶段、检查点、底线
    ├── references/                 分阶段手册，用到哪份读哪份
    │   ├── 01-account.md           定位、数字人角色卡、栏目与视觉、节奏与变现
    │   ├── 02-import-and-reading.md  导入原文、逐块精读、引文核验
    │   ├── 03-breakdown.md         深度拆解的写法
    │   ├── 04-library-and-series.md  素材库与系列规划
    │   ├── 05-episode-script.md    单期口播稿
    │   ├── edit-format.md          edit.json 的字段速查和完整示例
    │   ├── 06-voice.md             配音的三种来源与核对
    │   ├── 07-host-footage.md      数字人画面的三种做法与插图
    │   ├── 08-compose-and-publish.md  合成、复看、封面、发布包
    │   └── boundaries.md           版权、事实、肖像、AI 标识
    └── scripts/
        ├── book.mjs                命令行入口
        └── lib/
            ├── bookimport.mjs      txt、md、html、epub、docx、pdf 抽正文、分章、切块
            ├── state.mjs           账号、书、期三级的进度
            ├── edit.mjs            edit.json 的校验、编号、时间轴
            ├── ass.mjs             屏幕文字与字幕的排版
            ├── compose.mjs         用 ffmpeg 合成成片、封面、抽帧
            ├── draftvoice.mjs      用系统自带的离线语音做草稿配音
            ├── verify.mjs          引文回到原文核验
            ├── text.mjs            编码识别、折行、字数与估时
            └── zip.mjs             读 EPUB 和 DOCX 用的极简 ZIP
```

## 依赖

- **Node 20 以上。** 状态工具和合成器需要。
- **ffmpeg 和 ffprobe。** 合成和测配音时长需要，带 libass 才能烧中文字幕。导入、拆解、写稿不需要它。
- **pdftotext（poppler）。** 只在导入 PDF 时需要。
- **系统自带的中文语音。** 只影响草稿配音：Windows 自带中文语音（比如 Microsoft Huihui）或 macOS 的 `say`。没有它，草稿配音不可用。
- **数字人画面、插图、正式配音**依赖环境里已有的生成类工具或插件（image-generation、video-generation、角色配音等），或者用户自己的素材。这些不在本插件里。

运行 `node skills/digital-human-book-studio/scripts/book.mjs doctor` 可以查出这台机器上哪些齐了。

生成类工具会消耗额度或产生费用。技能在生成前会先列清单征得同意。数字人默认是虚拟形象，不用真人的脸和声音。

## 自测

```shell
npm test
```

不需要联网和密钥。需要 ffmpeg 的测试在没有 ffmpeg 的机器上自动跳过；用到系统语音的断言，在没有离线中文语音的机器上只做到稿件。其中一项是文档同步测试：手册里的 JSON 示例要能解析、能过校验，提到的命令、阶段和文件要真实存在。

## 安装

通过本地插件市场安装（清单在本目录旁的 `plugins/marketplace.json`），或在 ZCode 里依次执行「插件市场 → 添加 → 添加插件市场 → 个人 → 安装」。安装后新建任务，选择本插件的技能，例如发送：

> 我想做一个用数字人讲书的账号。先拆《某本书》，原文在 books/某本书.epub，跑到系列规划给我看。

预期：工作区出现 `book-studio/<账号>/`，先给出两三个定位方向等你选；选定后 `account/` 下的文件陆续写入，`books/<slug>/` 下有切好的块、逐块的阅读笔记、`breakdown.md`、`library.md`，最后停在 `series-plan.md` 等你确认每期的题目。

## 已知的边界

- 画面只支持 1080×1920、每秒 30 帧。
- 合成只用硬切，没有转场和文字动画。
- 数字人画面不是本插件生成的。「逐句对口型」在 ZCode 官方的生视频通道上没有验证过，技能要求先试一句，成了再批量做；默认做法是循环画面配旁白。
- 草稿配音是系统语音，只用来试节奏。工具会登记它并在状态、合成时提醒，不能直接发布。
- 合成器只做技术检查（分辨率、帧数、音画时长、有没有音轨）。排版的观感和听感要靠复看，技能里把它写成了必做的一步。
