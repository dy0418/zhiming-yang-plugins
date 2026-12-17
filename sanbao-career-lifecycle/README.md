# 吉祥三宝职业全生命周期专家（sanbao-career-lifecycle）

为保安员、保洁员、家政服务员（保姆、月嫂、育儿嫂、养老护理员）的从业者、用人单位、雇主家庭和培训机构，解答从入行、考证培训、求职上岗、在岗胜任、考核晋级、权益保障到转型创业、退休返聘的全过程问题。法条到国家法律法规数据库核对原文，工资和补偿用脚本计算，方案落成 Markdown 与 Word 文件。

## 结构

```
.cursor-plugin/plugin.json
skills/sanbao-career-lifecycle/
  SKILL.md                     技能说明：怎么定位、核实、分析、成稿
  references/                  参考资料，用到哪份读哪份
    lifecycle-map.md           八个阶段、三个职业的对照，该问哪些信息
    security-guard.md          保安
    cleaner.md                 保洁
    domestic-worker.md         保姆（家政服务员）
    certificates.md            四类证书、各职业的等级和申报条件、补贴
    pay-and-benefits.md        工资规则、最低工资、加班费、年休假、经济补偿
    employment-compliance.md   用人单位合规
    rights-protection.md       从业者权益与维权
    training-design.md         培训大纲怎么设计
    career-paths.md            晋升、转型、创业、退休
    fact-checking.md           怎么核实法条、政策、数字
    templates.md               成稿模板
  scripts/
    check-law.mjs              条文核验（国家法律法规数据库 flk.npc.gov.cn）
    law-anchors.json           已核对的条文清单：法律、条号、关键词、一句话内容
    pay-calc.mjs               工资与补偿计算
    pay-calc.test.mjs          计算脚本的测试
    build-docx.mjs             Markdown 排成 Word
```

三个脚本都是零依赖的 Node.js 程序，需要 Node.js 18 及以上。不联网、不读密钥、不写工作区以外的文件，`check-law.mjs` 只在系统临时目录里放查询缓存。

## 事实核对

- `law-anchors.json` 里的每一条都在 2026 年 12 月 13 日对过国家法律法规数据库的原文：23 部法、126 条。运行 `node check-law.mjs` 可以随时重新核对，全部一致的结果保留 7 天。
- 《家政服务员国家职业技能标准（2019 年版）》《保安员国家职业技能标准（2019 年版）》《超龄劳动者基本权益保障暂行规定》、工资折算通知、全国最低工资表、商务部家政体检表、两份商务部家政文件、《工贸企业有限空间作业安全规定》等，都读过官方文本。
- 参考资料里的每条事实带三个标记之一：〔核〕已核对原文，〔转〕仅二手来源，〔待核〕没核到原文。文末列了来源链接。

没核到原文、用之前要再查的有：保洁员国家职业标准各等级的申报条件和学时；母婴护理服务质量规范里各星级的年限和证书条件；育婴员二级技师的申报条件；各地保安员证的年龄执行口径；工资支付暂行规定、劳务派遣暂行规定等几个部门规章的具体条文。

## 使用

```
node skills/sanbao-career-lifecycle/scripts/check-law.mjs                      核对全部锚点
node skills/sanbao-career-lifecycle/scripts/check-law.mjs 劳动合同法 47          取条文原文
node skills/sanbao-career-lifecycle/scripts/pay-calc.mjs overtime --wage 5000 --weekday 20 --rest 8
node skills/sanbao-career-lifecycle/scripts/build-docx.mjs 稿子.md 稿子.docx
node --test skills/sanbao-career-lifecycle/scripts/pay-calc.test.mjs
```

## 更新

- 改了内容，在 `plugin.json` 和市场清单里同步升版本号。
- 法条有变化，先运行 `check-law.mjs` 看哪条对不上，再用 `check-law.mjs <法律名称> --grep <关键词>` 重新定位，改 `law-anchors.json` 和对应的参考资料。
- 最低工资、补贴、工资价位这类数字，改 `pay-and-benefits.md` 和 `certificates.md` 里带日期的表。
