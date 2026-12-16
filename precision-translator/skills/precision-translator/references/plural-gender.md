# 复数与性别

英语的复数只有「一个」和「其他」两种，性别在名词上基本不体现。照搬英语的写法去译俄语、阿拉伯语、法语、德语，数量和性别都会出错。这一份讲两件事：带数量的句子怎么按目标语的习惯变形，指人的句子怎么处理性别。

## 一、复数：按目标语的分支来写

CLDR（Unicode 的通用区域数据仓库）把各语言的复数形式归成六个类别：zero、one、two、few、many、other。每种语言用其中几个，数字落到哪个类别有明确规则。

| 语言 | 复数分支 | 1 | 2 | 5 | 0 | 21 |
|---|---|---|---|---|---|---|
| 英语、德语、荷兰语、瑞典语、意大利语 | one / other | one | other | other | other | one |
| 法语 | one / many / other | one | other | other | **one** | one |
| 西班牙语 | one / many / other | one | other | other | other | one |
| 葡萄牙语（巴西） | one / many / other | one | other | other | **one** | one |
| 葡萄牙语（葡萄牙） | one / many / other | one | other | other | other | one |
| 俄语、乌克兰语、波兰语 | one / few / many / other | one | few | many | many | one |
| 捷克语、斯洛伐克语 | one / few / many / other | one | few | other | other | one |
| 克罗地亚语、塞尔维亚语 | one / few / other | one | few | other | other | one |
| 罗马尼亚语 | one / few / other | one | few | few | few | other |
| 阿拉伯语 | zero / one / two / few / many / other | one | two | few | zero | many |
| 希伯来语 | one / two / other | one | two | other | other | other |
| 威尔士语 | 六个全有 | one | two | other | zero | other |
| 中文、日语、韩语、泰语、印尼语、马来语 | other | other | other | other | other | other |

法语、西班牙语、意大利语、葡萄牙语的 many 只管「一百万」这种大数的紧凑写法，平时的数字用不到。越南语、印地语里 0 和 1 都算 one。

全部语言的分支见 `plural-rules.md`。查某种语言、查具体数字落在哪个分支：

```bash
node translation-guard.mjs plurals ru
node translation-guard.mjs plurals ru --for 0,1,2,5,21,1.5
node translation-guard.mjs plurals ru --range 3,5
```

## 二、ICU 的 plural 怎么改写

界面文案里常见这种写法，它叫 ICU MessageFormat：

```text
{count, plural, one {# item} other {# items}}
```

`count` 是变量，`#` 代表这个数字本身，花括号里是每个分支的写法。翻译时遵守四条：

1. **变量名和 `plural` 这个关键字不改。**它们是程序读的。
2. **`other` 必须保留。**所有分支都不命中时用它。
3. **分支按目标语增删。**英语的 one / other 搬到俄语就不够用；搬到中文、日语又用不上 one。
4. **只翻每个分支花括号里的文字。**`#` 的位置可以随语序移动。

例：`{count, plural, one {# item} other {# items}}`

| 目标语 | 写法 |
|---|---|
| 俄语 | `{count, plural, one {# элемент} few {# элемента} many {# элементов} other {# элемента}}` |
| 捷克语 | `{count, plural, one {# položka} few {# položky} many {# položky} other {# položek}}` |
| 阿拉伯语 | `{count, plural, zero {لا عناصر} one {عنصر واحد} two {عنصران} few {# عناصر} many {# عنصرًا} other {# عنصر}}` |
| 法语 | `{count, plural, one {# élément} other {# éléments}}` |
| 日语 | `{count, plural, other {# 件のアイテム}}` |
| 中文 | `{count, plural, other {# 个项目}}` |

注意两点：法语的 0 落在 one，所以 `{count, plural, one {# élément} other {# éléments}}` 在数量为 0 时显示「0 élément」，这是法语的习惯；阿拉伯语的 0、1、2 三个分支里没有 `#`，因为那里用的是「没有」「一个」「两个」这样的词，不再显示数字。

**数字区间**：说「3–5 天」时，名词用哪个形式，由起点和终点共同决定。俄语 `2–4 дня`、`3–5 дней`、`1–3 недели`，用 `plurals ru --range 3,5` 查。

**序数词**：`selectordinal` 处理「第 1、第 2、第 3」。英语是 one（1st、21st）、two（2nd）、few（3rd）、other（4th、11th）：

```text
{pos, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}
```

绝大多数语言的序数词只有 other 一种形式，译成中文、日语、俄语时全部写进 other 即可。

**撇号**：法语、意大利语里 `l'{nom}`、un'{altro} 这种省音，会让 ICU 把撇号当成引号的开头，占位符就失效了。写成两个撇号 `l''{nom}`，或换一种不带省音的说法。

**嵌套**：分支里还可以套别的参数，变量名都要原样保留：

```text
{count, plural, one {# item for {name}} other {# items for {name}}}
```

回填时脚本会核对上面这些：缺 `other`、分支名不合法、变量对不上、撇号吞掉占位符都会报错；复数分支和目标语对不上（给了 `--target`）会给提醒。

## 三、没有复数机制的文案怎么写

文案里带着数量，字符串却只是一种写法（没有用 ICU），这是最常见的坑：「You have %d new messages」在数量是 1 的时候显示「1 new messages」。

先在翻译说明里建议开发方改用 ICU。改不了的时候，按下面的优先级处理：

1. **用对所有数量都成立的说法。**

   | 语言 | 写法 |
   |---|---|
   | 中文 | 「新消息：%d」或「您有 %d 条新消息」（中文本来就不分单复数） |
   | 日语 | 「新着メッセージ：%d 件」 |
   | 韩语 | 「새 메시지 %d개」 |
   | 德语 | „Neue Nachrichten: %d"；避免 „%d neue Nachricht(en)" |
   | 法语 | « Nouveaux messages : %d » |
   | 俄语 | «Новые сообщения: %d»，或用「数量 + 复数二格」的结构 «Выбрано файлов: %d»，这个结构对 1 也成立 |
   | 捷克语、波兰语 | 同俄语，用「复数二格」的计数结构 |

2. **实在绕不开的，用括号或斜线。**„%d Datei(en)"、« %d fichier(s) »、„%d archivo(s)"。能用就不算错，但读起来像没做完，只在没有别的办法时用。

3. **不要只按「多于一个」来译。**「%d new messages」直接译成「%d 条新消息」没问题，因为中文不分；但译成德语 „%d neue Nachrichten" 在数量为 1 时就是错的。

**量词。**中文、日语、韩语数东西要用量词，量词要跟名词搭配：

| 语言 | 要点 | 例子 |
|---|---|---|
| 中文 | 量词跟名词的形状、类别走 | 三个文件、两条消息、四台服务器、五张图片、六位用户 |
| 日语 | 助数词，读法常不规则 | 3つのファイル、3件のメッセージ、3人のユーザー、3枚の画像、3台のサーバー |
| 韩语 | 分类词；数词有固有词和汉字词两套，配不同的分类词用不同的套 | 파일 3개、메시지 3건、사용자 3명、이미지 3장、서버 3대；분（尊称） |

原文里的量词不必硬找对应：英语的「three files」译成「三个文件」，不用把「个」译回去。

## 四、性别

性别问题分三种：名词自己的性别、指人时的性别、说话人的性别。

### 1. 名词的性别决定别的词

法语、西班牙语、意大利语、葡萄牙语、德语、俄语、波兰语、阿拉伯语、希伯来语、印地语里，名词有性的分别，冠词、形容词、分词、代词要跟着变。译文里换了名词，相关的词都要跟着变。代词指代东西的时候也一样：法语的 table 是阴性，说它要用 elle；德语的 Tisch 是阳性，说它要用 er。

### 2. 指人的时候，原文没说性别

英文的 user、friend、customer、they 都不标性别，译成上面那些语言就得选。按这个顺序选办法：

1. **换成不分性别的说法。**用不分性的名词（法语的 personne、compte、profil，德语的 Person、Mitglied，意大利语的 utente、cliente），用复数，用名词化（「登录用户」而不是「已登录的他/她」），或者用不分性的时态。

   | 语言 | 不分性别的写法 | 会分性别的写法 |
   |---|---|---|
   | 德语 | 表语形容词和 du/Sie 都不分：„Du bist angemeldet"；中性复数 „Alle Mitglieder" | „ein neuer Nutzer / eine neue Nutzerin" |
   | 俄语 | 现在时、将来时、名词句不分：«Вы вошли»、«Добро пожаловать» | 过去时和短尾形容词分：«он вошёл / она вошла»、«готов / готова» |
   | 波兰语 | 无人称形式不分：„Zalogowano pomyślnie" | 过去时动词分：„zalogowany / zalogowana" |
   | 希伯来语 | 现在时不分 | 过去时、将来时、形容词分 |
   | 阿拉伯语 | 名词句、问候语不分：«السلام عليكم» | 过去时动词、形容词分；复数还分阳性复数和阴性复数 |
   | 法语、西班牙语、意大利语、葡萄牙语 | 不分性的名词；改写句子 | «Bienvenido / Bienvenida»、«Bienvenido/a» |

2. **并列两种写法。**«cher client, chère cliente»、„Nutzerinnen und Nutzer"。企业软件、正式信函里常用这种。

3. **跟随产品已有的做法。**包容性写法各家不一样：德语有 Nutzer:innen、Nutzer*innen、NutzerInnen 几种，法语有 écriture inclusive。同一份产品里只能有一种。

4. **性别确实未知、又必须选一种的时候**，按目标语的惯例处理，并在翻译说明里标出来让用户决定。

**单数的 they**（指一个性别不明的人）：中文用「他/她」、改用复数「他们」或干脆省掉；日语省掉，或用「その人」「相手」；德语、法语、西班牙语不要写 „er oder sie"、« il ou elle »，改成复数或被动。

**混合性别的群体**：男女都有的时候，多数有语法性别的语言（法语、西班牙语、意大利语、俄语、波兰语、阿拉伯语、希伯来语等）和中文一样用阳性形式：中文的「他们」，法语的 ils，西班牙语的 ellos。希腊语、冰岛语用中性。英语、德语、日语、韩语的复数不体现性别。

### 3. ICU 的 select 怎么译

```text
{gender, select, male {He is ready} female {She is ready} other {They are ready}}
```

`select` 的分支名（male、female、other）是程序传进来的取值，**不能翻译，不能删，也不能自己加**。只翻每个分支花括号里的文字：

| 目标语 | 写法 |
|---|---|
| 德语 | `{gender, select, male {Er ist bereit} female {Sie ist bereit} other {Die Person ist bereit}}` |
| 俄语 | `{gender, select, male {Он готов} female {Она готова} other {Они готовы}}` |
| 中文 | `{gender, select, male {他已就绪} female {她已就绪} other {已就绪}}` |

目标语不需要分性别时，几个分支可以译成一样的，但分支本身要留着。

### 4. 性别未知的称呼

| 语言 | 写法 |
|---|---|
| 英语 | Dear + 全名；Dear customer；避免未加说明就用 Mr./Ms. |
| 中文 | 您好；尊敬的用户 |
| 日语 | お客様；名字 + 様 |
| 韩语 | 고객님 |
| 法语 | Bonjour + 全名；Madame, Monsieur |
| 德语 | Guten Tag + 全名；Sehr geehrte Damen und Herren |
| 西班牙语 | Hola；Apreciado cliente（或不加称谓） |
| 意大利语 | Gentile cliente（不分性别） |
| 葡萄牙语 | Olá；Prezado(a) cliente |
| 俄语 | Здравствуйте + 名字和父称；Уважаемые дамы и господа |
| 阿拉伯语 | السلام عليكم |

### 5. 说话人的性别

日语里第一人称（僕、俺、私）和句末助词（わ、ぞ、ぜ、かしら）带说话人的性别色彩。产品界面用中性的：私、です・ます，不用句末助词。泰语的礼貌词 ครับ（男）、ค่ะ（女）也分说话人性别，产品得先定下自己用什么声音跟人说话。韩语、中文基本没有这个问题。

## 五、带数量或性别的占位符

占位符本身带着数量或性别的信息，而译文里看不出来：

| 原文 | 直接译的毛病 | 怎么改 |
|---|---|---|
| `{name} has finished` | 德语、俄语、法语的动词过去式要分性别 | 用不分性别的结构：德语 „Die Aufgabe von {name} ist abgeschlossen"，俄语 «Задача выполнена: {name}» |
| `{count} new files` | 数量是 1 时英文单复数都不对，其他语言更乱 | 用第三节的办法，或建议开发方改成 ICU |
| `Welcome, {name}!` | 法语 Bienvenue 要分性别 | «Bonjour {name}!» |
| `Dear {name}` | 德语、俄语、法语的形容词分性别 | 用 Guten Tag、Здравствуйте、Bonjour 加名字 |
| 韩语 `{name}이`、土耳其语 `{name}'in` | 名字后面的助词、后缀要看名字最后一个音 | 韩语在名字后面加 님，님 收尾是辅音，后面一律接 이：`{name}님이`；土耳其语用撇号隔开（专有名词本来就要加），能避开就改写句子 |

回填时这类问题脚本查不出来，要自己通读时留意。
