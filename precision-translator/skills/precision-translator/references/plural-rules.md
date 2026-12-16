# 复数与序数词分支一览（CLDR 49）

本文件由 `tools/build-plural-table.mjs` 从 CLDR 数据生成，不要手工修改。

- **复数分支**：数名词时用哪几种形式。括号里是落入该分支的整数样例（每个取前几个）。没有列出的分支表示该语言不用。
- **序数词分支**：说第 1、第 2、第 3 时用哪几种形式，用于 ICU 的 `selectordinal`。
- 表里没有的语言，或者要看某个具体数字落在哪个分支，用 `node translation-guard.mjs plurals <语言> --for 1,2,5` 查。
- 样例完整的整数、小数列表用 `plurals <语言>` 查看。
- 样例里的 `1c6` 是紧凑写法，表示 1×10⁶（一百万）。法语、西班牙语、意大利语、葡萄牙语的 `many` 分支只管这种大数。

| 代码 | 语言 | 复数分支 | 序数词分支 |
|---|---|---|---|
| af | 南非荷兰语 | one（1）；other（0、2、3） | few（2、3、4）；other（0、1、20） |
| ak | ak | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| am | 阿姆哈拉语 | one（0、1）；other（2、3、4） | other（0、1、2） |
| an | an | one（1）；other（0、2、3） | other（0、1、2） |
| ar | 阿拉伯语 | zero（0）；one（1）；two（2）；few（3、4、5）；many（11、12、13）；other（100、101、102） | other（0、1、2） |
| ars | ars | zero（0）；one（1）；two（2）；few（3、4、5）；many（11、12、13）；other（100、101、102） | （无专门规则，只有 other） |
| as | as | one（0、1）；other（2、3、4） | one（1、5、7）；two（2、3）；few（4）；many（6）；other（0、11、12） |
| asa | asa | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ast | ast | one（1）；other（0、2、3） | other（0、1、2） |
| az | 阿塞拜疆语 | one（1）；other（0、2、3） | one（1、2、5）；few（3、4、13）；many（0、6、16）；other（9、10、19） |
| bal | bal | one（1）；other（0、2、3） | one（1）；other（0、2、3） |
| be | 白俄罗斯语 | one（1、21、31）；few（2、3、4）；many（0、5、6）；other（其余全部） | few（2、3、22）；other（0、1、4） |
| bem | bem | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| bez | bez | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| bg | 保加利亚语 | one（1）；other（0、2、3） | one（1、21、31）；two（2、22、32）；few（3、4、23）；other（0、5、6） |
| bho | bho | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| blo | blo | zero（0）；one（1）；other（2、3、4） | zero（0）；one（1）；few（2、3、4）；other（7、8、9） |
| bm | bm | other（0、1、2） | （无专门规则，只有 other） |
| bn | 孟加拉语 | one（0、1）；other（2、3、4） | one（1、5、7）；two（2、3）；few（4）；many（6）；other（0、11、12） |
| bo | bo | other（0、1、2） | （无专门规则，只有 other） |
| br | br | one（1、21、31）；two（2、22、32）；few（3、4、9）；many（1000000）；other（0、5、6） | （无专门规则，只有 other） |
| brx | brx | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| bs | 波斯尼亚语 | one（1、21、31）；few（2、3、4）；other（0、5、6） | other（0、1、2） |
| ca | 加泰罗尼亚语 | one（1）；many（1000000、1c6、2c6）；other（0、2、3） | one（1、3）；two（2）；few（4）；other（0、5、6） |
| ce | ce | one（1）；other（0、2、3） | other（0、1、2） |
| ceb | 宿务语 | one（0、1、2）；other（4、6、9） | （无专门规则，只有 other） |
| cgg | cgg | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| chr | chr | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ckb | ckb | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| cs | 捷克语 | one（1）；few（2、3、4）；many（其余全部）；other（0、5、6） | other（0、1、2） |
| csw | csw | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| cv | cv | zero（0）；one（1）；other（2、3、4） | other（0、1、2） |
| cy | 威尔士语 | zero（0）；one（1）；two（2）；few（3）；many（6）；other（4、5、7） | zero（0、7、8）；one（1）；two（2）；few（3、4）；many（5、6）；other（10、11、12） |
| da | 丹麦语 | one（1）；other（0、2、3） | other（0、1、2） |
| de | 德语 | one（1）；other（0、2、3） | other（0、1、2） |
| doi | doi | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| dsb | dsb | one（1、101、201）；two（2、102、202）；few（3、4、103）；other（0、5、6） | other（0、1、2） |
| dv | dv | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| dz | dz | other（0、1、2） | （无专门规则，只有 other） |
| ee | ee | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| el | 希腊语 | one（1）；other（0、2、3） | other（0、1、2） |
| en | 英语 | one（1）；other（0、2、3） | one（1、21、31）；two（2、22、32）；few（3、23、33）；other（0、4、5） |
| eo | 世界语 | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| es | 西班牙语 | one（1）；many（1000000、1c6、2c6）；other（0、2、3） | one（1、3、13）；other（0、2、4） |
| et | 爱沙尼亚语 | one（1）；other（0、2、3） | other（0、1、2） |
| eu | 巴斯克语 | one（1）；other（0、2、3） | other（0、1、2） |
| fa | 波斯语 | one（0、1）；other（2、3、4） | other（0、1、2） |
| ff | ff | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| fi | 芬兰语 | one（1）；other（0、2、3） | other（0、1、2） |
| fil | 菲律宾语 | one（0、1、2）；other（4、6、9） | one（1）；other（0、2、3） |
| fo | fo | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| fr | 法语 | one（0、1）；many（1000000、1c6、2c6）；other（2、3、4） | one（1）；other（0、2、3） |
| fur | fur | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| fy | fy | one（1）；other（0、2、3） | other（0、1、2） |
| ga | 爱尔兰语 | one（1）；two（2）；few（3、4、5）；many（7、8、9）；other（0、11、12） | one（1）；other（0、2、3） |
| gd | 苏格兰盖尔语 | one（1、11）；two（2、12）；few（3、4、5）；other（0、20、21） | one（1、11）；two（2、12）；few（3、13）；other（0、4、5） |
| gl | 加利西亚语 | one（1）；many（1000000、1c6、2c6）；other（0、2、3） | other（0、1、2） |
| gsw | gsw | one（1）；other（0、2、3） | other（0、1、2） |
| gu | 古吉拉特语 | one（0、1）；other（2、3、4） | one（1）；two（2、3）；few（4）；many（6）；other（0、5、7） |
| guw | guw | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| gv | gv | one（1、11、21）；two（2、12、22）；few（0、20、40）；many（其余全部）；other（3、4、5） | （无专门规则，只有 other） |
| ha | 豪萨语 | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| haw | haw | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| he | 希伯来语 | one（1）；two（2）；other（0、3、4） | other（0、1、2） |
| hi | 印地语 | one（0、1）；other（2、3、4） | one（1）；two（2、3）；few（4）；many（6）；other（0、5、7） |
| hnj | hnj | other（0、1、2） | （无专门规则，只有 other） |
| hr | 克罗地亚语 | one（1、21、31）；few（2、3、4）；other（0、5、6） | other（0、1、2） |
| hsb | hsb | one（1、101、201）；two（2、102、202）；few（3、4、103）；other（0、5、6） | other（0、1、2） |
| hu | 匈牙利语 | one（1）；other（0、2、3） | one（1、5）；other（0、2、3） |
| hy | 亚美尼亚语 | one（0、1）；other（2、3、4） | one（1）；other（0、2、3） |
| ia | ia | one（1）；other（0、2、3） | other（0、1、2） |
| id | 印度尼西亚语 | other（0、1、2） | other（0、1、2） |
| ie | ie | one（1）；other（0、2、3） | other（0、1、2） |
| ig | ig | other（0、1、2） | （无专门规则，只有 other） |
| ii | ii | other（0、1、2） | （无专门规则，只有 other） |
| io | io | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| is | 冰岛语 | one（1、21、31）；other（0、2、3） | other（0、1、2） |
| it | 意大利语 | one（1）；many（1000000、1c6、2c6）；other（0、2、3） | many（8、11、80）；other（0、1、2） |
| iu | iu | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| ja | 日语 | other（0、1、2） | other（0、1、2） |
| jbo | jbo | other（0、1、2） | （无专门规则，只有 other） |
| jgo | jgo | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| jmc | jmc | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| jv | 爪哇语 | other（0、1、2） | （无专门规则，只有 other） |
| jw | jw | other（0、1、2） | （无专门规则，只有 other） |
| ka | 格鲁吉亚语 | one（1）；other（0、2、3） | one（1）；many（0、2、3）；other（21、22、23） |
| kab | kab | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| kaj | kaj | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| kcg | kcg | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| kde | kde | other（0、1、2） | （无专门规则，只有 other） |
| kea | kea | other（0、1、2） | （无专门规则，只有 other） |
| kk | 哈萨克语 | one（1）；other（0、2、3） | many（6、9、10）；other（0、1、2） |
| kkj | kkj | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| kl | kl | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| km | 高棉语 | other（0、1、2） | other（0、1、2） |
| kn | 卡纳达语 | one（0、1）；other（2、3、4） | other（0、1、2） |
| ko | 韩语（朝鲜语） | other（0、1、2） | other（0、1、2） |
| kok | kok | one（0、1）；other（2、3、4） | one（1）；two（2、3）；few（4）；other（0、5、6） |
| kok-Latn | kok-Latn | one（0、1）；other（2、3、4） | one（1）；two（2、3）；few（4）；other（0、5、6） |
| ks | ks | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ksb | ksb | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ksh | ksh | zero（0）；one（1）；other（2、3、4） | （无专门规则，只有 other） |
| ku | ku | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| kw | kw | zero（0）；one（1）；two（2、22、42）；few（3、23、43）；many（21、41、61）；other（4、5、6） | one（1、2、3）；many（5、105、205）；other（0、6、7） |
| ky | 吉尔吉斯语 | one（1）；other（0、2、3） | other（0、1、2） |
| lag | lag | zero（0）；one（1）；other（2、3、4） | （无专门规则，只有 other） |
| lb | lb | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| lg | lg | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| lij | lij | one（1）；other（0、2、3） | many（8、11、80）；other（0、1、2） |
| lkt | lkt | other（0、1、2） | （无专门规则，只有 other） |
| lld | lld | one（1）；many（1000000、1c6、2c6）；other（0、2、3） | many（8、11、80）；other（0、1、2） |
| ln | ln | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| lo | 老挝语 | other（0、1、2） | one（1）；other（0、2、3） |
| lt | 立陶宛语 | one（1、21、31）；few（2、3、4）；many（其余全部）；other（0、10、11） | other（0、1、2） |
| lv | 拉脱维亚语 | zero（0、10、11）；one（1、21、31）；other（2、3、4） | other（0、1、2） |
| mas | mas | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| mg | mg | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| mgo | mgo | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| mk | 马其顿语 | one（1、21、31）；other（0、2、3） | one（1、21、31）；two（2、22、32）；many（7、8、27）；other（0、3、4） |
| ml | 马拉雅拉姆语 | one（1）；other（0、2、3） | other（0、1、2） |
| mn | 蒙古语 | one（1）；other（0、2、3） | other（0、1、2） |
| mo | mo | one（1）；few（0、2、3）；other（20、21、22） | one（1）；other（0、2、3） |
| mr | 马拉地语 | one（1）；other（0、2、3） | one（1）；two（2、3）；few（4）；other（0、5、6） |
| ms | 马来语 | other（0、1、2） | one（1）；other（0、2、3） |
| mt | mt | one（1）；two（2）；few（0、3、4）；many（11、12、13）；other（20、21、22） | （无专门规则，只有 other） |
| my | 缅甸语 | other（0、1、2） | other（0、1、2） |
| nah | nah | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| naq | naq | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| nb | 挪威语（博克马尔） | one（1）；other（0、2、3） | other（0、1、2） |
| nd | nd | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ne | 尼泊尔语 | one（1）；other（0、2、3） | one（1、2、3）；other（0、5、6） |
| nl | 荷兰语 | one（1）；other（0、2、3） | other（0、1、2） |
| nn | 挪威语（尼诺斯克） | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| nnh | nnh | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| no | 挪威语 | one（1）；other（0、2、3） | other（0、1、2） |
| nqo | nqo | other（0、1、2） | （无专门规则，只有 other） |
| nr | nr | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| nso | nso | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| ny | ny | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| nyn | nyn | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| om | om | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| or | or | one（1）；other（0、2、3） | one（1、5、7）；two（2、3）；few（4）；many（6）；other（0、10、11） |
| os | os | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| osa | osa | other（0、1、2） | （无专门规则，只有 other） |
| pa | 旁遮普语 | one（0、1）；other（2、3、4） | other（0、1、2） |
| pap | pap | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| pcm | pcm | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| pl | 波兰语 | one（1）；few（2、3、4）；many（0、5、6）；other（其余全部） | other（0、1、2） |
| prg | prg | zero（0、10、11）；one（1、21、31）；other（2、3、4） | other（0、1、2） |
| ps | 普什图语 | one（1）；other（0、2、3） | other（0、1、2） |
| pt | 葡萄牙语 | one（0、1）；many（1000000、1c6、2c6）；other（2、3、4） | other（0、1、2） |
| pt-PT | 欧洲葡萄牙语 | one（1）；many（1000000、1c6、2c6）；other（0、2、3） | （无专门规则，只有 other） |
| rm | rm | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ro | 罗马尼亚语 | one（1）；few（0、2、3）；other（20、21、22） | one（1）；other（0、2、3） |
| rof | rof | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ru | 俄语 | one（1、21、31）；few（2、3、4）；many（0、5、6）；other（其余全部） | other（0、1、2） |
| rwk | rwk | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| sah | sah | other（0、1、2） | （无专门规则，只有 other） |
| saq | saq | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| sat | sat | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| sc | sc | one（1）；other（0、2、3） | many（8、11、80）；other（0、1、2） |
| scn | scn | one（1）；many（1000000、1c6、2c6）；other（0、2、3） | many（8、11、80）；other（0、1、2） |
| sd | sd | one（1）；other（0、2、3） | other（0、1、2） |
| sdh | sdh | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| se | se | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| seh | seh | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ses | ses | other（0、1、2） | （无专门规则，只有 other） |
| sg | sg | other（0、1、2） | （无专门规则，只有 other） |
| sgs | sgs | one（1、21、31）；two（2）；few（3、4、5）；many（其余全部）；other（0、10、11） | （无专门规则，只有 other） |
| sh | sh | one（1、21、31）；few（2、3、4）；other（0、5、6） | other（0、1、2） |
| shi | shi | one（0、1）；few（2、3、4）；other（11、12、13） | （无专门规则，只有 other） |
| si | 僧伽罗语 | one（0、1）；other（2、3、4） | other（0、1、2） |
| sk | 斯洛伐克语 | one（1）；few（2、3、4）；many（其余全部）；other（0、5、6） | other（0、1、2） |
| sl | 斯洛文尼亚语 | one（1、101、201）；two（2、102、202）；few（3、4、103）；other（0、5、6） | other（0、1、2） |
| sma | sma | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| smi | smi | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| smj | smj | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| smn | smn | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| sms | sms | one（1）；two（2）；other（0、3、4） | （无专门规则，只有 other） |
| sn | sn | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| so | so | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| sq | 阿尔巴尼亚语 | one（1）；other（0、2、3） | one（1）；many（4、24、34）；other（0、2、3） |
| sr | 塞尔维亚语 | one（1、21、31）；few（2、3、4）；other（0、5、6） | other（0、1、2） |
| ss | ss | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ssy | ssy | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| st | st | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| su | su | other（0、1、2） | （无专门规则，只有 other） |
| sv | 瑞典语 | one（1）；other（0、2、3） | one（1、2、21）；other（0、3、4） |
| sw | 斯瓦希里语 | one（1）；other（0、2、3） | other（0、1、2） |
| syr | syr | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| ta | 泰米尔语 | one（1）；other（0、2、3） | other（0、1、2） |
| te | 泰卢固语 | one（1）；other（0、2、3） | other（0、1、2） |
| teo | teo | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| tg | 塔吉克语 | one（0、1）；other（2、3、4） | other（0、1、2） |
| th | 泰语 | other（0、1、2） | other（0、1、2） |
| ti | ti | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| tig | tig | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| tk | tk | one（1）；other（0、2、3） | few（6、9、10）；other（0、1、2） |
| tl | tl | one（0、1、2）；other（4、6、9） | one（1）；other（0、2、3） |
| tn | tn | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| to | to | other（0、1、2） | （无专门规则，只有 other） |
| tpi | tpi | other（0、1、2） | other（0、1、2） |
| tr | 土耳其语 | one（1）；other（0、2、3） | other（0、1、2） |
| ts | ts | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| tzm | tzm | one（0、1、11）；other（2、3、4） | （无专门规则，只有 other） |
| ug | ug | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| uk | 乌克兰语 | one（1、21、31）；few（2、3、4）；many（0、5、6）；other（其余全部） | few（3、23、33）；other（0、1、2） |
| und | und | other（0、1、2） | other（0、1、2） |
| ur | 乌尔都语 | one（1）；other（0、2、3） | other（0、1、2） |
| uz | 乌兹别克语 | one（1）；other（0、2、3） | other（0、1、2） |
| ve | ve | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| vec | vec | one（1）；many（1000000、1c6、2c6）；other（0、2、3） | many（8、11、80）；other（0、1、2） |
| vi | 越南语 | one（0、1）；other（2、3、4） | one（1）；other（0、2、3） |
| vo | vo | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| vun | vun | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| wa | wa | one（0、1）；other（2、3、4） | （无专门规则，只有 other） |
| wae | wae | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| wo | wo | other（0、1、2） | （无专门规则，只有 other） |
| xh | xh | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| xog | xog | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| yi | yi | one（1）；other（0、2、3） | （无专门规则，只有 other） |
| yo | yo | other（0、1、2） | （无专门规则，只有 other） |
| yue | 粤语 | other（0、1、2） | other（0、1、2） |
| zh | 中文 | other（0、1、2） | other（0、1、2） |
| zu | 祖鲁语 | one（0、1）；other（2、3、4） | other（0、1、2） |
