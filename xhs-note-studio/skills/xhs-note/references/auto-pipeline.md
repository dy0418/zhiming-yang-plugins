# 自动流水线

用户只确认两次：选题、发布。其余步骤按这份文件做，不要中途向用户要决定；拿不准就用这里的默认值，最后写进交付说明。

每套笔记的输出目录是 `<工作区>/xhs-notes/<年月日>-<主题简称>/`，里面是 `plan.json`、`deck.json`、`images/`、`文案.md`、`preview.html`、`report.json`。

这条流水线要保证三件事，每件都有一个工具兜底：

- **不重样**：`plan` 按发布历史换体裁、风格、封面、内页骨架、开头和结尾，上一篇用过的这次不用。
- **不像机器写的**：`lint` 给文案和版式打分，AI 味重的、和上一篇太像的、标题没钩子的都过不了。
- **说得是真的**：`research.md` 的查证规矩不变，另外标题里的数字必须兑现，检查器会查。

## 0 准备

1. 列任务清单：准备、选题、定方案、查证、成稿出图、上传填写、确认发布、收尾。每完成一项就更新。
2. 浏览器。按 control-browser 技能初始化后，导入发布库并打开创作服务平台：

```js
const lib = await import(pathToFileURL(join("<本技能目录>", "scripts", "xhs-publish.mjs")).href);
const tab = await lib.openCreatorHome(agent);      // 返回标签页，记下 tab.id
const login = await lib.loginState(tab);           // { loggedIn, url, account }
```

- `loggedIn` 为 `true`：继续。登录状态会留在这个内置浏览器里，通常下次不用再登录。
- `loggedIn` 为 `false`：页面已经停在登录页。告诉用户「请在右侧浏览器里用手机号验证码登录」，**同时继续做第 1 步**，把登录提醒和选题候选放进同一条消息。
- 之后每次操作浏览器都是一个全新的环境：重新初始化、重新导入库，再用 `browser.tabs.get(id)` 接回上一次的标签页。接回之前先按 control-browser 的要求列一次标签页，确认 id 没变。
3. 字体。手写体和展示体要先装一次可选字体：

```bash
zcode-python "<本技能目录>/scripts/fonts.py" list
```

`missing` 不为空就跑 `zcode-python "<本技能目录>/scripts/fonts.py" install`（约 50 MB，一两分钟，只做一次）。装不上也能继续：用到 `memo`、`paper`、`poster` 风格时会退到系统楷体，手写感弱一些，交付时说一句。

## 1 选题

```bash
node "<本技能目录>/scripts/pipeline.mjs" topics --n 6
```

读输出目录里的 `topics-<时间>.md`（屏幕上的中文乱码时读文件），里面是一张候选表：关键词、领域、倾向、来源和名次、热度值、命中词。

呈报之前逐条过一遍：

- 太本地、太琐碎、涉及他人隐私、明显是标题党的，划掉不要给用户。
- 候选不足 4 个：把 `--n` 调大重跑，或者去掉领域限制。
- 每个候选配一句「打算怎么写」：这个选题和读者有什么关系，是好处、提醒还是新鲜事。
- 推荐哪个：领域相关 > 多个平台同时上榜 > 正面 > 有官方一手信息可查 > 读者能对号入座。排在表第一的不一定是最好的，像「B站热门」里的一句话视频就不适合写。

让用户选：用选择题问一次，给 2–4 个选项，推荐项排第一个并注明推荐理由，每个选项写清来源和热度。用户可以自拟题目，自拟的照常走第 2 步。

选题的来源和筛选规则见 `topics.md`。

## 2 定方案

```bash
node "<本技能目录>/scripts/pipeline.mjs" plan --title "选题标题" --out "<笔记目录>"
```

先建好笔记目录再跑，方案会写成目录里的 `plan.json`。屏幕上是一张对照表：这一篇用什么体裁、风格、封面、内页顺序、页数、结尾，右边一列是上一篇用过的。下面还有每一页写什么、语气、标题钩子。

- 觉得方案不合适（比如这个选题更需要一张表格）：加 `--pick 1`、`--pick 2` 换一套，不要在同一套方案里硬改。
- 选题类型猜错了：加 `--kind news|howto|list|opinion|compare`。
- 方案就是这一篇的写法依据：风格写进 `meta.style`，体裁写进 `meta.recipe`，种子写进 `meta.seed`，封面和内页的 `layout` 照方案的顺序。`lint` 会照 `plan.json` 核对。

规则和体裁库见 `recipes.md`。

## 3 查证

按 `research.md` 做。要点：每个数字都要在官方页面或一手报道里找到原句；核不了的细节删掉；把用到的网址记下来，最后放进置顶评论。

查到官方原话、而且字数不长的，抄下来：方案的 `clip` 网页摘录卡要用逐字原话。

## 4 成稿出图

按方案写 `deck.json`，然后**先过检查，再渲染**。

写的时候：

- `meta`：`style`、`recipe`、`seed` 照方案。大字报把 `plan.json` 的 `styleOverride`（底色）写进 `meta.style.palette.bg`。
- 封面：`layout` 照方案；方案说 `stickers: false` 就不放贴纸，风格自带贴纸的（奶油风、干货卡、手账贴纸）要在封面页写 `"stickers": []` 关掉。不放「一次讲清」这类胶囊标签。
- 内页：`layout` 顺序照方案，每页写方案 `roles` 里说的那件事。`note` 和 `chat` 页面必须写 `type`。
- 字段和容量见 `deck-format.md`。
- 文案：照 `copywriting.md` 的九条写法和方案的 `voice`；标题照 `hooks.md`，用方案给的钩子类型；开头用方案的 `opening`，结尾互动用方案的 `ending`。标题里的数字，图里或正文里要兑现。
- 结尾页的标题每篇换一句。

写完跑检查：

```bash
node "<本技能目录>/scripts/lint.mjs" "<笔记目录>/deck.json"
```

**通过了才渲染**（没有「必须改」的项，得分不低于 75）。没通过就照着表里的「怎么改」改，改完再跑，最多改三轮；三轮还不过，看剩下的是哪一类：合规和标题数字没兑现的必须改到过，其余「建议改」的凑够 75 分也行。

然后渲染：

```bash
zcode-python "<本技能目录>/scripts/render.py" "<笔记目录>/deck.json"
```

渲染后 `report.json` 的 `warnings` 清零、`suggestions` 里的「孤字行」处理掉，再逐张看图，按主文档「看图质检」的清单走，重点看：

- 有没有词被换行切开（表格表头、对话的大气泡、步骤和清单的说明、备忘录的长行）。报告会报「孤字行」；切开但没留孤字的要靠看。在词与词之间加 `\n` 手动断行，表头写成 `"新版\n1214"`。
- 手写体的页面：字够不够大，涂黄的地方是不是要记的词。
- 封面缩到 240 像素宽：一眼能不能读出标题。
- 风格自带的贴纸和装饰没压到字。

改完重渲染，再看一次。最多改三轮。

## 5 上传填写

```js
const lib = await import(pathToFileURL(join("<本技能目录>", "scripts", "xhs-publish.mjs")).href);
const tab = await browser.tabs.get("<tab.id>");
await lib.openUploadPage(tab);
await lib.uploadImages(tab, ["<笔记目录>/images/01-封面.png", "<按顺序的其余图片>"]);
await lib.fillTitle(tab, "标题");
await lib.typeBody(tab, "正文");                     // 用 \n 分段，空行会保留
const topics = await lib.addTopics(tab, ["AI工具", "ChatGPT"]);   // 返回 { inserted, failed }
const form = await lib.inspectForm(tab, {
  title: "标题",
  bodyLines: "正文".split("\n"),
  topics: topics.inserted.map((t) => t.tag),
  imageCount: 7,
});
```

- `uploadImages` 按数组顺序传，每传一张核对一次计数。
- `addTopics` 里每项是话题名。平台上的话题名和你的标签写法不一样时（平台上是 `AIAgent`，不是 `AI Agent`；GPT-6.3 的话题叫 `GPT63`），写成 `{ query: "GPT6", pick: "GPT63" }`。第二次调用 `addTopics` 补话题时加 `{ sameLine: true }`，否则会多出一个空行。
- `failed` 里带着平台上相近的话题：换一个重试失败的几项，或者放弃这个标签，在交付说明里写明。话题和 `deck.json` 的标签表不一致时，改掉标签表再渲染一次，保证文案和页面一致。
- `form.problems` 必须是空数组才能往下走。不是的话按提示修正，重新读一次。
- 截一张图自己看一眼页面。
- `form.activities` 里 `linked: true` 的是平台自动关联的活动，不是你点的。记下来，确认发布时告诉用户。

## 6 确认发布

用选择题问一次，选项：「发布」「存草稿，稍后我自己发」「先改一下」（用户在自填里说明改什么）。

问之前把要点摆出来：标题、封面缩略图、话题、平台自动关联的活动、哪些事实核到了一手来源、哪些没核到、检查器得分、这一篇和上一篇比换了什么（体裁、风格、封面）。

用户选「先改一下」就改完重新核对，再问一次。

## 7 收尾

发布：

```js
const result = await lib.clickPublish(tab);   // { outcome, message, url }
```

- `success`、`reviewing`、`navigated`：到「笔记管理」看一眼这篇在「已发布」还是「审核中」，把链接记下来，告诉用户。
- `failed`、`unknown`：看页面，可能有验证码或提示框。把看到的情况告诉用户，不要重复点发布。

存草稿：`await lib.saveDraft(tab)`。告诉用户草稿只存在这个内置浏览器里，清除浏览器数据会丢，而且不会同步到手机 App。

记发布历史（给了 `--dir`，风格、封面、结尾、体裁会从 `deck.json` 自动记下，下一篇 `plan` 才避得开）：

```bash
node "<本技能目录>/scripts/pipeline.mjs" log --status published --title "标题" --dir "<笔记目录>" --url "笔记链接"
```

`--status` 取 `published`、`draft`、`failed`、`skipped` 之一；`--note "备注"` 可以补一句。看历史：`pipeline.mjs log --list`。

置顶评论发布后手动贴，文案在 `文案.md` 里。

## 会遇到的状况

| 状况 | 怎么办 |
|---|---|
| 所有热榜都抓不到（退出码 3） | 检查网络和代理，重跑一次。还不行就告诉用户，请用户直接给题目 |
| 百度搜索弹出了安全验证 | 搜得太频繁了。过几分钟再搜，一次查证少搜几次；改用 `fetch` 直接抓已知的来源页 |
| 用户没登录 | 提醒一次，和选题候选放在同一条消息里；到了第 5 步仍然没登录就停下等用户 |
| 可选字体没装 | 跑 `fonts.py install`。装不上就继续，用到手写体的风格会退到系统楷体，交付时说一句 |
| `plan` 给的方案不合这个选题 | 加 `--pick` 换一套。实在不合适就照自己的写，检查器会把「没按方案」列为建议改 |
| `lint` 三轮还不过 | 合规词、标题数字没兑现的必须改到过；其余「建议改」凑够 75 分也行；「可以改」可以留着 |
| 标题里的数字在图里数不出来 | 要么改标题，要么让正文或配图里真有这个数。不要为了过检查硬凑 |
| 平台上没有同名话题 | 用 `failed` 里的候选换一个；都没有就少一个标签 |
| 某个话题被加成了别的 | 立刻用退格删掉，重新加。不要用回车选话题，回车选中的是列表里高亮的第一行 |
| 页面上有一篇没发完的旧内容 | 平台会自动把没发完的内容存成本地草稿。先告诉用户，再从首页重新进上传页 |
| 放弃了一次填写 | 它会留在草稿箱里。告诉用户去草稿箱删，或者看着截图帮用户删 |
| 发布后页面要求安全验证 | 停下，请用户在浏览器里完成验证，不要尝试绕过 |
