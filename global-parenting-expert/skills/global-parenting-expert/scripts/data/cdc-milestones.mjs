// 美国疾病预防控制中心（CDC）“Learn the Signs. Act Early.” 发育里程碑清单。
// 取自 https://www.cdc.gov/act-early/milestones/index.html 各月龄页，取用日期 2026-12-13（页面更新于 2026-05-16）。
// 每条是 [中文翻译, 英文原文]；两者有出入时以英文原文为准。
// 里程碑指“多数（75% 以上）孩子到这个月龄已经会做”的事，用来提醒家长何时该找医生，不是筛查或诊断工具。
// 语言类条目是按说英语的儿童编写的，说中文或其他语言的孩子怎样算对应，请由专业人员判断。

export const ABOUT = {
  source: "美国疾病预防控制中心（CDC）“Learn the Signs. Act Early.”",
  url: "https://www.cdc.gov/act-early/milestones/index.html",
  retrieved: "2026-12-13",
  pageUpdated: "2026-05-16",
};

export const SECTIONS = [
  ["social", "社交与情感", "Social/Emotional"],
  ["language", "语言与沟通", "Language/Communication"],
  ["cognitive", "认知（学习、思考、解决问题）", "Cognitive"],
  ["movement", "运动与身体发育", "Movement/Physical Development"],
];

export const AGES = [
  {
    months: 2,
    slug: "2-months",
    social: [
      ["跟他说话或把他抱起来时会安静下来", "Calms down when spoken to or picked up"],
      ["会看着你的脸", "Looks at your face"],
      ["你走近时显得很高兴见到你", "Seems happy to see you when you walk up to her"],
      ["你对他说话或对他笑时，他会笑", "Smiles when you talk to or smile at her"],
    ],
    language: [
      ["会发出哭以外的声音", "Makes sounds other than crying"],
      ["对很大的声音有反应", "Reacts to loud sounds"],
    ],
    cognitive: [
      ["你走动时，他的眼睛会跟着看", "Watches you as you move"],
      ["会盯着一个玩具看上几秒钟", "Looks at a toy for several seconds"],
    ],
    movement: [
      ["趴着时能抬起头", "Holds head up when on tummy"],
      ["双臂和双腿都会动", "Moves both arms and both legs"],
      ["会短暂地张开手", "Opens hands briefly"],
    ],
  },
  {
    months: 4,
    slug: "4-months",
    social: [
      ["会自己露出笑容来引起你的注意", "Smiles on his own to get your attention"],
      ["你逗他时会咯咯笑（还不会大笑）", "Chuckles (not yet a full laugh) when you try to make him laugh"],
      ["会看着你、扭动身体或发出声音，来引起或保住你的注意", "Looks at you, moves, or makes sounds to get or keep your attention"],
    ],
    language: [
      ["会发出“哦哦”“啊”这样的咕咕声", "Makes sounds like “oooo”, “aahh” (cooing)"],
      ["你对他说话时，他会用声音回应", "Makes sounds back when you talk to him"],
      ["听到你的声音会把头转过来", "Turns head towards the sound of your voice"],
    ],
    cognitive: [
      ["饿的时候看到乳房或奶瓶会张嘴", "If hungry, opens mouth when he sees breast or bottle"],
      ["会饶有兴趣地看自己的手", "Looks at her hands with interest"],
    ],
    movement: [
      ["被抱着时，不用扶着头也能保持稳定", "Holds head steady without support when you are holding him"],
      ["把玩具放到他手里，他会握住", "Holds a toy when you put it in his hand"],
      ["会挥动手臂去够玩具、拍玩具", "Uses his arm to swing at toys"],
      ["会把手放到嘴边", "Brings hands to mouth"],
      ["趴着时能用肘部或前臂把上身撑起来", "Pushes up onto elbows/forearms when on tummy"],
    ],
  },
  {
    months: 6,
    slug: "6-months",
    social: [
      ["认得熟悉的人", "Knows familiar people"],
      ["喜欢照镜子看自己", "Likes to look at self in a mirror"],
      ["会大笑", "Laughs"],
    ],
    language: [
      ["会和你轮流发出声音", "Takes turns making sounds with you"],
      ["会吐着舌头喷口水泡泡", "Blows “raspberries” (sticks tongue out and blows)"],
      ["会尖声叫", "Makes squealing noises"],
    ],
    cognitive: [
      ["会把东西放进嘴里来探索", "Puts things in her mouth to explore them"],
      ["会伸手去抓想要的玩具", "Reaches to grab a toy she wants"],
      ["会闭紧嘴唇表示不想再吃了", "Closes lips to show she doesn’t want more food"],
    ],
    movement: [
      ["会从趴着翻成仰躺", "Rolls from tummy to back"],
      ["趴着时能伸直手臂把自己撑起来", "Pushes up with straight arms when on tummy"],
      ["坐着时会用手撑住身体", "Leans on hands to support herself when sitting"],
    ],
  },
  {
    months: 9,
    slug: "9-months",
    social: [
      ["见到陌生人会害羞、黏人或害怕", "Is shy, clingy, or fearful around strangers"],
      ["会做出高兴、难过、生气、惊讶等多种表情", "Shows several facial expressions, like happy, sad, angry, and surprised"],
      ["叫他的名字时，他会看过来", "Looks when you call her name"],
      ["你离开时会有反应（看着你、伸手要你，或哭）", "Reacts when you leave (looks, reaches for you, or cries)"],
      ["玩躲猫猫时会笑", "Smiles or laughs when you play peek-a-boo"],
    ],
    language: [
      ["会发出“妈妈妈妈”“爸爸爸爸”等很多不同的声音", "Makes a lot of different sounds like “mamamama” and “bababababa”"],
      ["会举起手臂要人抱", "Lifts arms up to be picked up"],
    ],
    cognitive: [
      ["东西掉到看不见的地方时，会去找（比如勺子或玩具）", "Looks for objects when dropped out of sight (like his spoon or toy)"],
      ["会把两样东西敲到一起", "Bangs two things together"],
    ],
    movement: [
      ["自己能坐起来", "Gets to a sitting position by herself"],
      ["会把东西从一只手换到另一只手", "Moves things from one hand to her other hand"],
      ["会用手指把食物耙向自己", "Uses fingers to “rake” food towards himself"],
      ["不用支撑能坐稳", "Sits without support"],
    ],
  },
  {
    months: 12,
    slug: "1-year",
    social: [["会和你玩拍手之类的游戏", "Plays games with you, like pat-a-cake"]],
    language: [
      ["会挥手表示“再见”", "Waves “bye-bye”"],
      ["会叫“妈妈”“爸爸”或别的专门称呼", "Calls a parent “mama” or “dada” or another special name"],
      ["听得懂“不”（你说的时候会短暂停顿或停下来）", "Understands “no” (pauses briefly or stops when you say it)"],
    ],
    cognitive: [
      ["会把东西放进容器，比如把积木放进杯子", "Puts something in a container, like a block in a cup"],
      ["会找你当着他的面藏起来的东西，比如毯子下面的玩具", "Looks for things he sees you hide, like a toy under a blanket"],
    ],
    movement: [
      ["会扶着东西站起来", "Pulls up to stand"],
      ["会扶着家具走", "Walks, holding on to furniture"],
      ["你扶着敞口杯时，他会用杯子喝", "Drinks from a cup without a lid, as you hold it"],
      ["会用拇指和食指捏起小东西，比如小粒的食物", "Picks things up between thumb and pointer finger, like small bits of food"],
    ],
  },
  {
    months: 15,
    slug: "15-months",
    social: [
      ["玩的时候会模仿别的孩子，比如别的孩子把玩具从容器里拿出来，他也跟着做", "Copies other children while playing, like taking toys out of a container when another child does"],
      ["会把她喜欢的东西拿给你看", "Shows you an object she likes"],
      ["兴奋时会拍手", "Claps when excited"],
      ["会抱毛绒玩偶或其他玩具", "Hugs stuffed doll or other toy"],
      ["会对你表达喜爱（拥抱、依偎或亲你）", "Shows you affection (hugs, cuddles, or kisses you)"],
    ],
    language: [
      ["除了“爸爸”“妈妈”，会试着说一两个词，比如用“球”指球、用“狗狗”指狗", "Tries to say one or two words besides “mama” or “dada,” like “ba” for ball or “da” for dog"],
      ["你说出熟悉物品的名字时，他会看过去", "Looks at a familiar object when you name it"],
      ["能听懂带手势的指令，比如你伸出手说“把玩具给我”，他会把玩具递给你", "Follows directions given with both a gesture and words. For example, he gives you a toy when you hold out your hand and say, “Give me the toy.”"],
      ["会用手指东西来提要求或寻求帮助", "Points to ask for something or to get help"],
    ],
    cognitive: [
      ["会试着按用途使用物品，比如电话、杯子、书", "Tries to use things the right way, like a phone, cup, or book"],
      ["会把至少两样小东西叠起来，比如积木", "Stacks at least two small objects, like blocks"],
    ],
    movement: [
      ["会自己走上几步", "Takes a few steps on his own"],
      ["会用手指抓着东西吃", "Uses fingers to feed herself some food"],
    ],
  },
  {
    months: 18,
    slug: "18-months",
    social: [
      ["会离开你走开，但会回头看，确认你在附近", "Moves away from you, but looks to make sure you are close by"],
      ["会指给你看有意思的东西", "Points to show you something interesting"],
      ["会伸出手让你给他洗手", "Puts hands out for you to wash them"],
      ["会和你一起看几页书", "Looks at a few pages in a book with you"],
      ["穿衣服时会配合，比如把胳膊伸进袖子或抬起脚", "Helps you dress him by pushing arm through sleeve or lifting up foot"],
    ],
    language: [
      ["除了“爸爸”“妈妈”，会试着说三个或更多的词", "Tries to say three or more words besides “mama” or “dada”"],
      ["不用手势提示也能听懂一步指令，比如你说“把它给我”，他会把玩具给你", "Follows one-step directions without any gestures, like giving you the toy when you say, “Give it to me.”"],
    ],
    cognitive: [
      ["会模仿你做家务，比如拿扫帚扫地", "Copies you doing chores, like sweeping with a broom"],
      ["会简单地玩玩具，比如推玩具车", "Plays with toys in a simple way, like pushing a toy car"],
    ],
    movement: [
      ["不用扶任何人或东西，自己会走", "Walks without holding on to anyone or anything"],
      ["会涂鸦", "Scribbles"],
      ["会用敞口杯喝水，有时会洒出来", "Drinks from a cup without a lid and may spill sometimes"],
      ["会用手指自己吃东西", "Feeds himself with his fingers"],
      ["会试着用勺子", "Tries to use a spoon"],
      ["不用帮忙，能自己爬上爬下沙发或椅子", "Climbs on and off a couch or chair without help"],
    ],
  },
  {
    months: 24,
    slug: "2-years",
    social: [
      ["会注意到别人受伤或难过，比如有人哭时会停下来，或露出难过的样子", "Notices when others are hurt or upset, like pausing or looking sad when someone is crying"],
      ["遇到新情况时，会看你的脸色来决定怎么反应", "Looks at your face to see how to react in a new situation"],
    ],
    language: [
      ["你问“小熊在哪里”时，他会指出书里的东西", "Points to things in a book when you ask, like “Where is the bear?”"],
      ["会把至少两个词连在一起说，比如“还要奶”", "Says at least two words together, like “More milk.”"],
      ["你让他指时，他能指出至少两个身体部位", "Points to at least two body parts when you ask him to show you"],
      ["除了挥手和用手指，还会用别的手势，比如飞吻或点头", "Uses more gestures than just waving and pointing, like blowing a kiss or nodding yes"],
    ],
    cognitive: [
      ["一只手拿着东西时，另一只手也能做事，比如拿着盒子，另一只手把盖子打开", "Holds something in one hand while using the other hand; for example, holding a container and taking the lid off"],
      ["会试着摆弄玩具上的开关、旋钮或按钮", "Tries to use switches, knobs, or buttons on a toy"],
      ["会同时玩不止一个玩具，比如把玩具食物放到玩具盘子上", "Plays with more than one toy at the same time, like putting toy food on a toy plate"],
    ],
    movement: [
      ["会踢球", "Kicks a ball"],
      ["会跑", "Runs"],
      ["会走上几级台阶（不是爬着上），扶或不扶都算", "Walks (not climbs) up a few stairs with or without help"],
      ["会用勺子吃饭", "Eats with a spoon"],
    ],
  },
  {
    months: 30,
    slug: "30-months",
    social: [
      ["会在别的孩子旁边玩，有时也会和他们一起玩", "Plays next to other children and sometimes plays with them"],
      ["会说“看我！”来向你展示她会的本领", "Shows you what she can do by saying, “Look at me!”"],
      ["说一声就会照简单的惯例去做，比如你说“该收玩具了”，他会帮忙收", "Follows simple routines when told, like helping to pick up toys when you say, “It’s clean-up time.”"],
    ],
    language: [
      ["大约会说 50 个词", "Says about 50 words"],
      ["会把两个或更多的词连起来说，其中有动词，比如“狗狗跑”", "Says two or more words together, with one action word, like “Doggie run”"],
      ["你指着书里的东西问“这是什么”，他会说出名字", "Names things in a book when you point and ask, “What is this?”"],
      ["会用“我”“我们”这样的词", "Says words like “I,” “me,” or “we”"],
    ],
    cognitive: [
      ["会拿东西做假想游戏，比如把积木当食物喂给娃娃", "Uses things to pretend, like feeding a block to a doll as if it were food"],
      ["会解决简单的问题，比如踩到小凳子上去够东西", "Shows simple problem-solving skills, like standing on a small stool to reach something"],
      ["能听懂两步指令，比如“把玩具放下，把门关上”", "Follows two-step instructions like “Put the toy down and close the door.”"],
      ["认得至少一种颜色，比如你问“哪个是红的”，他会指出红蜡笔", "Shows he knows at least one color, like pointing to a red crayon when you ask, “Which one is red?”"],
    ],
    movement: [
      ["会用手拧东西，比如转门把手、拧开盖子", "Uses hands to twist things, like turning doorknobs or unscrewing lids"],
      ["会自己脱掉一些衣服，比如松紧裤或敞开的外套", "Takes some clothes off by himself, like loose pants or an open jacket"],
      ["会双脚离地跳", "Jumps off the ground with both feet"],
      ["你给他读书时，他会一页一页地翻", "Turns book pages, one at a time, when you read to her"],
    ],
  },
  {
    months: 36,
    slug: "3-years",
    social: [
      ["你离开后 10 分钟内能平静下来，比如送托育机构时", "Calms down within 10 minutes after you leave her, like at a childcare drop off"],
      ["会注意到别的孩子，并加入他们一起玩", "Notices other children and joins them to play"],
    ],
    language: [
      ["能和你对话，至少一来一回两轮", "Talks with you in conversation using at least two back-and-forth exchanges"],
      ["会问“谁”“什么”“哪里”“为什么”，比如“妈妈／爸爸在哪里？”", "Asks “who,” “what,” “where,” or “why” questions, like “Where is mommy/daddy?”"],
      ["被问到时，能说出图画或书里在做的动作，比如“在跑”“在吃”“在玩”", "Says what action is happening in a picture or book when asked, like “running,” “eating,” or “playing”"],
      ["被问到时，会说自己的名字", "Says first name, when asked"],
      ["大多数时候，说话能让别人听懂", "Talks well enough for others to understand, most of the time"],
    ],
    cognitive: [
      ["你示范后，他会画圆形", "Draws a circle, when you show him how"],
      ["你提醒后，他会不去碰烫的东西，比如炉子", "Avoids touching hot objects, like a stove, when you warn her"],
    ],
    movement: [
      ["会把东西串起来，比如大珠子或通心粉", "Strings items together, like large beads or macaroni"],
      ["会自己穿一些衣服，比如松紧裤或外套", "Puts on some clothes by himself, like loose pants or a jacket"],
      ["会用叉子", "Uses a fork"],
    ],
  },
  {
    months: 48,
    slug: "4-years",
    social: [
      ["玩的时候会假装成别的角色（老师、超级英雄、小狗）", "Pretends to be something else during play (teacher, superhero, dog)"],
      ["周围没有小朋友时，会要求去找人玩，比如“我能去找某某玩吗？”", "Asks to go play with children if none are around, like “Can I play with Alex?”"],
      ["会安慰受伤或难过的人，比如抱抱在哭的朋友", "Comforts others who are hurt or sad, like hugging a crying friend"],
      ["会避开危险，比如不从游乐场很高的地方往下跳", "Avoids danger, like not jumping from tall heights at the playground"],
      ["喜欢当“小帮手”", "Likes to be a “helper”"],
      ["会根据所在的场合调整自己的行为（宗教场所、图书馆、游乐场）", "Changes behavior based on where she is (place of worship, library, playground)"],
    ],
    language: [
      ["会说四个或更多词的句子", "Says sentences with four or more words"],
      ["会念出儿歌、故事或童谣里的一些词", "Says some words from a song, story, or nursery rhyme"],
      ["会讲当天发生的至少一件事，比如“我踢球了”", "Talks about at least one thing that happened during her day, like “I played soccer.”"],
      ["会回答简单的问题，比如“外套是干什么用的？”“蜡笔是干什么用的？”", "Answers simple questions like “What is a coat for?” or “What is a crayon for?”"],
    ],
    cognitive: [
      ["能说出几样东西的颜色", "Names a few colors of items"],
      ["能说出熟悉的故事接下来会发生什么", "Tells what comes next in a well-known story"],
      ["画的人有三个或更多身体部位", "Draws a person with three or more body parts"],
    ],
    movement: [
      ["多数时候能接住大球", "Catches a large ball most of the time"],
      ["在大人看护下，会自己盛食物或倒水", "Serves herself food or pours water, with adult supervision"],
      ["会解开一些扣子", "Unbuttons some buttons"],
      ["会用手指和拇指握蜡笔或铅笔（不再整只手攥着）", "Holds crayon or pencil between fingers and thumb (not a fist)"],
    ],
  },
  {
    months: 60,
    slug: "5-years",
    social: [
      ["和别的孩子玩游戏时，会遵守规则或轮流", "Follows rules or takes turns when playing games with other children"],
      ["会为你唱歌、跳舞或表演", "Sings, dances, or acts for you"],
      ["在家会做简单的家务，比如配对袜子、饭后收拾桌子", "Does simple chores at home, like matching socks or clearing the table after eating"],
    ],
    language: [
      ["会讲听来的或自己编的、至少包含两件事的故事，比如“小猫卡在树上，消防员救了它”", "Tells a story she heard or made up with at least two events. For example, a cat was stuck in a tree and a firefighter saved it"],
      ["你读完或讲完一个故事后，他能回答关于这本书或故事的简单问题", "Answers simple questions about a book or story after you read or tell it to him"],
      ["能让对话一来回超过三轮", "Keeps a conversation going with more than three back-and-forth exchanges"],
      ["会用或能听出简单的押韵", "Uses or recognizes simple rhymes (bat-cat, ball-tall)"],
    ],
    cognitive: [
      ["会数到 10", "Counts to 10"],
      ["你指着 1 到 5 的数字时，他能认出一些", "Names some numbers between 1 and 5 when you point to them"],
      ["会用表示时间的词，比如“昨天”“明天”“早上”“晚上”", "Uses words about time, like “yesterday,” “tomorrow,” “morning,” or “night”"],
      ["做事情时能专心 5 到 10 分钟，比如听故事或做手工（看屏幕不算）", "Pays attention for 5 to 10 minutes during activities. For example, during story time or making arts and crafts (screen time does not count)"],
      ["会写自己名字里的一些字（字母）", "Writes some letters in her name"],
      ["你指着字母时，他能说出一些", "Names some letters when you point to them"],
    ],
    movement: [
      ["会扣上一些扣子", "Buttons some buttons"],
      ["会单脚跳", "Hops on one foot"],
    ],
  },
];

// 任何年龄出现都要尽快找医生的信号。来源：AAP 发育筛查与孤独症相关临床报告里通行的“红旗”清单
// （如 Filipek 等 2000 年实践参数、AAP 2020 年孤独症识别与管理临床报告），以及各国指南的共识。
export const RED_FLAGS = [
  "任何年龄：已经学会的技能又丢了（比如会说的词不说了、会做的动作不做了）",
  "12 月龄：还不会咿呀学语，或还不会用手势（指、挥、摇头、点头）",
  "16 月龄：还没有任何有意义的单词",
  "24 月龄：还不会自发地把两个词连起来说",
  "18 月龄：还不会独走",
  "任何年龄：叫名字没反应、不看人、听不到或看不到的样子（比如对大声音没反应、不追视移动的物体）",
];
