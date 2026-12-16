# 翻译守卫脚本

路径：本技能目录下的 `scripts/translation-guard.mjs`。零依赖，需要 Node.js 18 及以上，运行时不联网。

## 一、五个命令

| 命令 | 做什么 | 什么时候用 |
|---|---|---|
| `protect` | 找出必须原样保留的内容，换成标记，生成骨架和清单 | 翻译文档、字幕、表格、网页之前 |
| `restore` | 核对标记、还原、与原文逐项比对，通过后写出文件 | 译完骨架之后 |
| `verify` | 把一份最终译文与原文逐项比对 | 没走骨架、直接在副本上改写的时候 |
| `extract` | 从 JSON 资源文件里抽出字符串值，生成清单；`restore` 负责回写 | 翻译多语言资源文件 |
| `plurals` | 查某种语言的复数分支，判断具体数字落在哪个分支 | 涉及数量、复数的时候 |

```bash
# 文档、字幕、表格、网页：保护
node translation-guard.mjs protect --in README.md --out translations/_work/readme --target ja
node translation-guard.mjs protect --in guide.md --out translations/_work/guide --target de --parts 6

# 回填并核对。骨架分了几部分，就按顺序写几个 --translated
node translation-guard.mjs restore --manifest translations/_work/readme.manifest.json --translated translations/_work/readme.ja.skeleton.md --out translations/README.ja.md --target ja

# 直接改写出来的译文
node translation-guard.mjs verify --in README.md --translated translations/README.ja.md --target ja

# JSON 资源文件
node translation-guard.mjs extract --in locales/en.json --out translations/_work/strings --target ko --keep code,url
node translation-guard.mjs restore --manifest translations/_work/strings.manifest.json --translated translations/_work/strings.ko.txt --out locales/ko.json --target ko

# 复数
node translation-guard.mjs plurals ru
node translation-guard.mjs plurals ru --for 0,1,2,5,21,1.5 --range 3,5
node translation-guard.mjs plurals all
```

## 二、protect

| 参数 | 说明 |
|---|---|
| `--in <文件>` | 原文。扩展名是 `.json`、`.arb` 时自动改走 `extract`；要整篇保护就加 `--preset plain` |
| `--out <前缀>` | 输出前缀。生成 `<前缀>.skeleton.<扩展名>` 和 `<前缀>.manifest.json` |
| `--preset` | `auto`（默认，按扩展名选）、`doc`、`plain`、`html`、`subtitles`、`csv` |
| `--parts N` | 把骨架按空行切成至多 N 部分，生成 `<前缀>.partNN.skeleton.<扩展名>`，每部分带自己的说明 |
| `--target <语言>` | 目标语代码，写进骨架说明；写上它，回填时的检查更准 |
| `--skip a,b` | 关掉某类识别，见第四节 |
| `--extra a,b` | 打开可选的占位符写法：`rails`（`:name`）、`django`（`@name@`）、`symfony`（`%name%`）、`vars`（`$HOME`、`$(cmd)`） |
| `--encoding <编码>` | 原文不是 UTF-8 时指定，如 `gb18030`、`shift_jis`、`utf-16le`。骨架和输出一律是 UTF-8 |
| `--no-legend` | 骨架里不写说明块 |
| `--report <文件>`、`--json` | 报告另存为 UTF-8 文件；输出机器可读的 JSON |

按扩展名自动选的预设：`.md .markdown .mdx` 取 `doc`；`.txt .eml .po .yaml .yml .properties .ini` 取 `plain`；`.html .htm .xml .svg .vue` 取 `html`；`.srt .vtt` 取 `subtitles`；`.csv .tsv` 取 `csv`。拿不准就显式写 `--preset`。

**骨架文件**最前面是一段说明：源文件、目标语、四条翻译规则、标记清单（每个标记是什么）。翻译时把骨架另存为新文件，说明块原样留着或整段删掉都行，不要改写它。

**标记**：`⟦n⟧` 是第 n 个受保护的内容，两个字符是 U+27E6 和 U+27E7。手打不出来，从骨架里复制。`⟦n⟧…⟦/n⟧` 成对出现时，只翻两个标记之间的文字。

## 三、restore 与 verify

| 参数 | 说明 |
|---|---|
| `--manifest <清单>` | protect 或 extract 生成的 `.manifest.json` |
| `--translated <文件>` | 译文骨架，可以写多个，按顺序合并。verify 只接受一个，指向最终译文 |
| `--out <文件>` | 输出文件。有错误时不写出，加 `--force` 才写 |
| `--target <语言>` | 目标语。启用 ICU 复数类别检查和「目标语不用的文字残留」检查 |
| `--glossary <文件>` | 术语表，格式见第七节 |
| `--allow-code-changes` | 代码块的改动降为提示。用户要求翻译代码里的注释时才用 |
| `--allow-url-changes` | 链接的改动降为提示。做多语言站点、要换本地化链接时才用 |
| `--bom` | 输出文件带上 UTF-8 BOM。原文带 BOM 时输出自动带；中文 Windows 上的 Excel 只认带 BOM 的 UTF-8，译 CSV 时加上 |
| `--encoding` | 只对 verify 的 `--in` 有效 |
| `--report`、`--json` | 同上 |

**输出**分三级，每条一行：

- `[错误]`：必须改。标记丢失、重复、写坏；代码块、占位符、链接、脚注被改动；printf 占位符顺序变了；ICU 结构坏了；行内标签不配对；译文里一个字都没有。退出码 1，不写出文件。
- `[提醒]`：逐条看。段落数、标题数、列表项数、表格列数变了；有段落一字未改；某段长度不到原文的 30% 或超过 3.2 倍；目标语不用的文字还留在译文里；ICU 的复数分支与目标语对不上；原文的 `#` 在译文里没了；术语表定的译法没出现。
- `[提示]`：看一眼。行数变了；`<html lang>` 没跟着改；原文术语原样留在译文里。

最后一行是结论：`[通过] 0 个错误，N 个提醒` 或 `[未通过] N 个错误，M 个提醒`。退出码：0 通过，1 有错误，2 参数不对。

**定位问题的办法**：每条结论都带位置。标记类的问题写出标记是什么、在原文第几行；比对类的问题写译文第几行；代码块写出第几块的第几行被改动，只差空白时会标「只差空白字符」。

## 四、哪些内容会被保护

所有预设都保护的：

| 写法 | 例子 |
|---|---|
| 模板插值 | `{{name}}`、`{{{raw}}}`、`{{- x -}}` |
| 模板语句 | `{% if x %}`、`{%- endif -%}` |
| 花括号占位符 | `{name}`、`{0}`、`{name!r}`、`{0:N2}`、`{}`、`{n, number}`、`{d, date, yMMMd}` |
| `${…}` | `${a.b[0]}`、`${x ?? 'y'}`、`${VAR:-default}` |
| printf 风格 | `%s`、`%d`、`%.2f`、`%05d`、`%1$s`、`%(count)s`；iOS、macOS 的 `%@`、`%1$@` |
| `%{name}` | Rails、systemd 的写法 |
| 裸链接 | `https://…`、`www.…`，结尾的标点和不成对的右括号不算 |

按预设追加的：

| 预设 | 追加保护 |
|---|---|
| `doc` | YAML 文件头（整块）、围栏代码块（列表里、引用里的也算）、行内代码、HTML 注释和声明、常见 HTML 标签、链接地址 `[文字](地址)`、引用式链接的定义和标签、脚注标记 `[^1]`、`<https://…>` |
| `plain` | HTML 注释和声明、常见 HTML 标签。反引号按字面处理，不当成代码 |
| `html` | 注释、声明、整个 `<script>` `<style>` `<pre>`、`<code>` 等行内代码元素、任何标签名（含自定义组件和 SVG）。`alt`、`title`、`placeholder`、`aria-label`、`label` 等属性的值拆成 `⟦n⟧…⟦/n⟧`，可以翻译 |
| `subtitles` | 序号行、时间轴、`<i>` 这类行内标签、`{\an8}` 这类特效标记 |
| `csv` | 不保护标签；回填时逐行核对分隔符个数 |

`--skip` 可以关掉的有：`code`、`inline`、`frontmatter`、`comment`、`tag`、`attr`、`url`、`footnote`，以及占位符的几类 `mustache`、`template`、`dollar`、`brace`、`printf`、`pctbrace`。

## 五、ICU 结构检查

`{count, plural, one {…} other {…}}` 这类分支参数不会被整个保护：它的花括号要留给译者改。脚本在回填时检查它的结构：

| 情况 | 级别 |
|---|---|
| 原文的分支参数在译文里找不到对应：整段丢了，或者变量名、关键字被改 | 错误 |
| 译文里多出原文没有的分支参数 | 错误 |
| `plural`、`selectordinal` 缺 `other` | 错误（`select` 缺 `other` 是提醒） |
| `select` 少了分支 | 错误。分支名是程序传入的取值，不能删也不能翻译 |
| 分支名不合法（只能是 zero、one、two、few、many、other，或 `=数字`） | 错误 |
| 分支重复 | 错误 |
| 分支里用到的变量与原文不一致 | 错误 |
| 撇号紧挨着 `{` 或 `}`（法语 `l'{nom}` 这类省音） | 错误。标准 ICU 把它当成引号的开头，要写成 `l''{nom}` |
| `select` 多出分支 | 提醒 |
| 给了 `--target`：用了目标语没有的分支，或目标语有的分支没写 | 提醒，并附上会落到 `other` 的数字样例 |
| 原文分支里有 `#`，译文里没有 | 提醒 |

怎么改写见 `plural-gender.md`。

## 六、识别不了，或者可能误判的情况

脚本宁可少保护，也不乱保护。下面这些它不管，要自己盯着：

- **缩进式代码块**（Markdown 里用四个空格缩进的代码）。列表项里缩进四格的续段很常见，分不清，所以一律不保护。原文有这种代码块时，自己照抄并在通读时核对。
- **代码块里面的东西**。整个代码块是一个标记，里面的占位符不单独列出来。
- **HTML 属性值里面的占位符**（如 `alt="{count} items"`）。属性值只保护外框，里面的 `{count}` 由回填后的比对把关。
- **LaTeX 公式**、wiki 链接 `[[页面]]`、引用式链接的简写 `[标签]`。
- **`.po`、`.yaml` 文件**：整篇当纯文本处理，键名和 `msgid` 要自己保证不动，见 `format-handling.md`。

可能误判的，判断办法是看清单：

| 现象 | 原因 | 处理 |
|---|---|---|
| 行文里的花括号被当成了占位符，如 `{ type: button }` | 它长得像格式化占位符 | 影响不大：被保护的内容原样保留。不想它出现就 `--skip brace`，改为自己核对 |
| `50%` 后面紧跟字母的句子被当成占位符 | `%s`、`%d` 后面紧跟英文字母的不算，其他写法（如 `%.2f`）一律算 | 确属行文的，`--skip printf` |
| Markdown 里的 `<单词 …>` 被当成 HTML 标签 | Markdown 本来就把它当原始 HTML 标签处理 | 确属行文的，`--skip tag` |
| `www.` 开头的词被当成链接 | 它就是链接的写法 | `--skip url` |
| 开头是 `---` 的文档被当成了 YAML 文件头 | 只有中间内容像键值对才算，单独一行的分隔线不算 | `--skip frontmatter` |
| Rails 的 `:name` 没被保护 | 它和「注意:文件」这类写法分不清，所以默认不开 | 加 `--extra rails` |

每次 protect 之后看一眼输出里的「受保护 N 项」和骨架说明里的标记清单，数量和内容对不上就调参数重跑。

## 七、术语表

制表符或逗号分隔的 UTF-8 文本，第一行可以是表头，`#` 开头的行是注释：

```text
源词	译法	语言	备注
cloud	云	zh	统一说法
LLM	大模型	*	中文优先用「大模型」，不用「大型语言模型」
```

语言列写目标语代码（`zh`、`ja`、`en`），`*` 或留空表示不限。回填和 verify 时加 `--glossary <文件>`：原文某段里出现了源词，而对应译文段里没有出现译法，就给一条提醒；译法有了、但源词也原样留在译文里，给一条提示。

## 八、extract 与资源文件

`extract` 只认严格的 JSON：不能有注释，不能有尾逗号。JSON5、JSONC 先转成标准 JSON。Flutter 的 ARB 文件（扩展名 `.arb`）同样处理，`@` 开头的元数据条目用 `--keep "@*"` 整批排除。

抽出来的清单长这样：

```text
@@[1] $.app.name
Tasks
@@[2] $.errors.network
Network error (⟦1⟧)
@@[3] $.list[0]
One
```

每个条目以「`@@[编号] 路径`」开头，翻译它下面到下一个条目之间的全部文字。编号、路径行、条目顺序都不要改，不要增删条目。多行字符串在清单里就是多行。空串和 `--keep` 指定的键不抽出来。

| 参数 | 说明 |
|---|---|
| `--keep a,b` | 不翻译的键。写键名（`code`、`url`）、完整路径（`app.name`），或带通配的前缀（`@*`、`meta*`） |
| `--preset doc`、`--preset html` | 字符串值本身是 Markdown 或 HTML 时加上，启用相应的识别 |

回写时脚本按原文里的位置替换，缩进、键的顺序、数字的写法（`1.50` 不会被改成 `1.5`）、空串和空对象，除了翻译过的字符串值，逐字符保持原样。写完会再扫一遍，结构对不上就不写出文件。

## 九、plurals

```bash
node translation-guard.mjs plurals ru                      # 分支、规则、整数和小数样例
node translation-guard.mjs plurals ru --for 0,1,2,5,21,1.5  # 这些数字各落在哪个分支
node translation-guard.mjs plurals ru --range 3,5           # "3–5 天"里的名词用哪个分支的形式
node translation-guard.mjs plurals en --type ordinal        # 序数词：第 1、第 2、第 3
node translation-guard.mjs plurals all                      # 全部语言
```

数字照原样写就行，`1.0`、`1.50`、`1000000` 都可以；`1c6` 是 CLDR 的紧凑写法，表示一百万。

数据来自 CLDR 49，覆盖 225 种语言的复数规则、109 种语言的序数词规则。全部语言的速查表在 `plural-rules.md`。
