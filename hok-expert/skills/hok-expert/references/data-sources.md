# 数据来源与脚本手册

本技能的数值纪律：能现取的不背。这份文件记录官方数据通道的地址、字段、覆盖范围和已验证的坑，脚本坏了或者接口变了，先看这里。

## 一、脚本清单

都在本技能目录 `scripts/` 下，零依赖，需要 Node.js 18 及以上。

### hok-data.mjs —— 官方数据取数

```bash
node <技能目录>/scripts/hok-data.mjs heroes --role 游走          # 英雄注册表（可按职业/分路/关键词筛）
node <技能目录>/scripts/hok-data.mjs hero 吕布                  # 单英雄全资料（技能原文+铭文出装建议+克制关系）
node <技能目录>/scripts/hok-data.mjs hero 索文                   # 没有详情页的新英雄：只给注册表+皮肤，并提示怎么补
node <技能目录>/scripts/hok-data.mjs items --type 攻击 --kw 暴击 # 装备列表
node <技能目录>/scripts/hok-data.mjs build 无尽战刃,影刃,急速战靴 # 检查名称并合计价格（估算口径）
node <技能目录>/scripts/hok-data.mjs mings --type 黄 --grade 5   # 铭文（红蓝绿黄四色）
node <技能目录>/scripts/hok-data.mjs summoners                   # 召唤师技能
node <技能目录>/scripts/hok-data.mjs skins 云中君                # 皮肤全集（名称/上线日期）
node <技能目录>/scripts/hok-data.mjs news --chan 公告 --limit 20 # 官网公告列表（版本解读必用）
```

所有命令都支持 `--json`（结构化输出）和 `--fresh`（跳过缓存强制重取）。错误码：1 用法错误、2 网络故障、3 没找到。

### build-guide-docx.mjs —— Markdown 转 Word

```bash
node <技能目录>/scripts/build-guide-docx.mjs hok-reports/2026-12-14-laixi-guide.md hok-reports/2026-12-14-laixi-guide.docx --title 莱西奥上分攻略
```

支持标题/段落/加粗/列表/引用/表格/分隔线（与 templates.md 的模板对应）。生成时自动检查核心 XML 标签成对；结尾提示缺来源日期之类的问题。

## 二、数据通道（2026-12-14 逐个实测）

| 数据 | 地址 | 格式 | 说明 |
|---|---|---|---|
| 英雄注册表 | `https://pvp.qq.com/web201605/js/herolist.json` | UTF-8 JSON | 140 个英雄：ename/cname/title/hero_type/skin_name。官网 PC 列表页只渲染 92 个旧英雄，**以这个 JSON 为准** |
| 英雄与皮肤库 | `https://pvp.qq.com/zlkdatasys/heroskinlist.json` | UTF-8 JSON | 143 个英雄 + 837 款皮肤。英雄行带上线/重做日期与官方分路标签；皮肤行带日期。字段名是乱码式的（如 `yxmclb_9965`=英雄名），脚本已映射 |
| 英雄详情页 | `https://pvp.qq.com/web201605/herodetail/<id>.shtml` | **GBK HTML** | 技能原文、铭文建议、出装建议、英雄关系。约 117/140 覆盖；2024 后的新英雄多缺页 |
| 局内道具 | `https://pvp.qq.com/web201605/js/item.json` | UTF-8 JSON | 115 件：item_id/item_name/item_type/price/total_price/des1 |
| 铭文 | `https://pvp.qq.com/web201605/js/ming.json` | UTF-8 JSON | 含颜色/等级/属性。**有红蓝绿黄四色**，狩猎/调和/隐匿是黄色（黄铭文是后加的功能向铭文） |
| 召唤师技能 | `https://pvp.qq.com/web201605/js/summoner.json` | UTF-8 JSON | 12 个，带解锁等级与描述 |
| 官网资讯列表 | `https://apps.game.qq.com/cmc/cross` | JSON | 频道：1760 热门/1761 新闻/1762 公告/1763 活动/1764 赛事。需要 MD5 签名（算法来自官网 api.js，脚本已实现） |

抓取礼仪：脚本每次请求至少间隔 300 ms（环境变量 `HOK_DATA_MIN_INTERVAL_MS` 只能调得更慢），带浏览器 UA 与 Referer。这些是官网前台公开数据，不是正式第三方服务——接口变更时脚本会明确报错，此时改用联网检索官方来源并如实标注。

## 三、字段口径（实测确认）

- **职业 hero_type**：1 战士 / 2 法师 / 3 坦克 / 4 刺客 / 5 射手 / 6 辅助。
- **分路 roles**：1 对抗路 / 2 打野 / 3 中路 / 4 发育路 / 5 游走（抽查孙尚香=4、李白=2、张良=3|5、蔡文姬=5 证实）。`extra_cold_lane` 字段含义官方未说明，脚本不解释它。
- **道具 item_type**：1 攻击 / 2 法术 / 3 防御 / 4 鞋 / 5 打野 / 7 游走（6 缺失）。
- **price 与 total_price**：官方未给口径定义。实测铁剑 price=165/total=275、无尽战刃 price=1224/total=2060。`total_price` 是含小件的合成总价，六神装直接合计会重复计入已持有小件——脚本输出两种合计并注明「实际金币需求介于两者之间」。
- **详情页日期字段**：皮肤库英雄行的日期对老英雄是「重做/最近皮肤」日期（廉颇 2020-04-29 是重做），不是首发日期，所以输出文案写「上线/重做」。

## 四、详情页解析要点（脚本已处理，改代码前必读）

1. 页面 GBK 编码，必须按 GBK 解码再解析。
2. 章节锚点必须从 `<body>` 之后找——`<head>` 的 meta description 里有同样的字样（「技能介绍」「出装建议」等），从 `html.indexOf` 直接找会命中 meta。
3. 页面里有**注释掉的旧版推荐数据**，先剥掉 `<!-- -->` 再找属性，否则铭文/出装会取到废弃组合。
4. 技能文字在 `<div class="skill-show">` 的 `show-list` 块里：`skill-name` 带名称/冷却值/消耗三个字段，`skill-desc` 是描述。最后一个 show-list 可能是空模板块，脚本会跳过。
5. 铭文建议属性是 `data-ming="1519|2520|3514"`（竖线分隔铭文 id），出装建议是 `data-item="..."`（每个属性一组六件）。id 用 ming.json / item.json 映射成名称。
6. 英雄关系是三个 `hero-f1` 标签（最佳搭档/压制英雄/被压制英雄），每个后面跟头像链接（`<a href="id.shtml">`，id 要用注册表映射成名字）和 `hero-list-desc` 的描述段落；有的描述只有五六个字，过滤下限不能太长；第三个标签之后是出装建议/英雄故事，段落边界必须截断，否则会把整篇英雄故事吞进来。
7. **官方页面的「技能加点建议」「召唤师技能推荐」是模板数据，很多英雄没有同步**（已验证云中君、莱西奥两例显示的都是哪吒的「火焰三尖枪」）。脚本不输出这两个字段；给加点/召唤师建议时基于技能机制自己推，并标〔分析师建议〕。

## 五、详情页覆盖范围

2026-12-14 扫描：117/140 有详情页。缺页的 23 个 id：549 519 517 582 581 577 558 550 584 151 172 585 188 583 547 138 646 632 648 633 652 630 649——除少数老英雄（138 雅典娜等）外，主要是 2024 年后的新英雄（646 刀锋宝贝、652 索文、648 星葵、633 卡芬妮、630 莉莉安、649 皮皮、632 绯泪）。新英雄的技能与数值改走「公告 + 联网检索」通道（hero 命令会明确提示）。

## 六、资讯接口细节

签名参数：`exclusiveChannelSign = md5(token + "web_pc" + 18 + 时间戳)`，token 取官网 `api.js` 中的 `234ce0aef3020cb83887883877b64869`，`exclusiveChannel=4`。列表接口只给标题/时间/标签/id，**正文不在列表里**（`sURL` 为空；`cmc/news_detail` 实测 p0 error）。正文获取：联网检索「公告标题 + 王者营地」，或用户提供。引用公告数字时注明公告日期。

## 七、缓存

本机临时目录 `hok-expert-cache/`（`%TEMP%/hok-expert-cache/`），七天生效，`--fresh` 绕过。缓存的是官方公开数据原文，可随时整目录删除。分析任务建议先常规跑（吃缓存），明显过期再 `--fresh`。
