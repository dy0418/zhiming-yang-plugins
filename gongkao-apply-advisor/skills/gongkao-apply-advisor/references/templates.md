# 产物模板与档案字段

工作区目录固定为 `gongkao-apply/`。文件命名：`<YYYY-MM-DD>-<slug>-<类型>.md`，类型取 `eligibility`（资格体检）/ `shortlist`（选岗短名单）/ `compare`（比选）/ `decision`（报考决策报告）/ `calendar`（报名日历）。同名 `.docx` 用 build-report-docx.mjs 生成；短名单另有 `.xlsx`。

## 一、报考档案 profile.json（filter-positions.mjs profile 生成模板）

| 字段 | 类型 | 说明 |
|---|---|---|
| 称呼 | string | 报告抬头用 |
| exam | string | `guokao2027` 或 `custom`（省考/事业单位） |
| birthDate | string | `YYYY-MM` 或 `YYYY-MM-DD` |
| gender | string | 男/女；不填则不做性别硬判 |
| degree | string | 大专/本科/硕士/博士（以最高学历报） |
| hasDegree | boolean | 是否有学位 |
| majors | string[] | 全部可报专业名（毕业证/学位证写法） |
| politics | string | 中共党员/中共预备党员/共青团员/群众 |
| isFresh | boolean | 应届高校毕业生（含择业期内按应届对待） |
| freshMasterDegree | boolean | 本年度应届硕士/博士（年龄放宽用） |
| baseWorkYears | number | 基层工作经历年限（截止报名当月） |
| serviceProjectOk | boolean | 服务基层项目期满且考核合格 |
| veteran5y | boolean | 服役 5 年以上高校毕业生退役士兵 |
| civilServantStatus | string | `无` 或 `在职公务员或参公`（后者全部禁报） |
| disqualified | string[] | 红线勾选：刑事处罚/开除党籍/开除公职/失信联合惩戒/舞弊/辞退未满5年 |
| acceptPolice | boolean | 偏好开关：是否接受人民警察岗位 |
| acceptRemote | boolean | 偏好开关：是否接受艰苦边远地区 |
| homeCity | string | 比选 location 自动补分用 |
| preferredProvinces | string[] | 比选 location 自动补分用 |
| healthNotes | string[] | 健康自查提示，逐条进报告 |
| ageMax / ageAnchor | number / string | custom 考试的年龄口径 |

## 二、资格体检报告（eligibility）

```markdown
# 报考资格体检：<称呼>（<考试名>）

**体检日期：** <date>　**依据：** <公告/指南标题及链接>（<核验日期>）
**结论：** 可以报考 / 有条件报考（列出待办）/ 不能报考（红线，逐条引用原文）

## 红线核对
| 项目 | 结论 | 依据（原文摘句+出处） |

## 年龄窗口
（出生年月、适用窗口、警察职位细分口径）

## 资格条件逐条
| 条件 | 你的情况 | 判定 | 依据 |

## 待办清单
- 电话确认专业目录归属（招录机关电话 <电话>）
- 体能自测（若报公安岗，附标准表）
- 体检自查（对照 health-standards.md 的现行标准）
- 回避自查（家庭亲属任职情况）

## 证据清单
（每条结论的官方来源链接 + 核验日期）
```

## 三、选岗短名单（shortlist）

```markdown
# 选岗短名单：<称呼>（<考试名>）

**职位表：** <文件名>（<表头行号>，共 N 个职位）
**筛选口径：** <列出各条件>；符合 X，需核对 Y，不符合 Z

## 短名单（含需核对）
（filter 的 Markdown 表 + 每岗 2-4 行深读小结：职责/地点/强度信号/服务年限）

## 落选统计
（规则 → 数量 → 示例；给出放宽建议）

## 待核对事项
（专业大类目录、电话确认清单）

## 提醒
（回避、报名窗口、资质截止、体检、体能——filter 输出的 remind 列表）
```

## 四、比选报告（compare）

```markdown
# 岗位比选：<title>

**比选日期：** <date>　**候选：** N 个（来自 <短名单文件>）

## 维度与权重
（criteria 表，注明哪些分数自动补、哪些考生手填）

## 排名与稳健性
（score-positions 的两张表 + 扰动结论 + 反超条件）

## 概率口径
（每个候选的进面概率估算及输入）

## 深读依据
（unit-research.md 的小结，标注〔经验〕）

## 结论与下一步
（候选顺序 + 改报窗口内的决策节点；固定一句：决定留给考生）
```

## 五、报考决策报告（decision）

资格体检 + 短名单 + 比选 + 日历的合稿。结构：结论页（推荐顺序与理由 3-5 句）→ 资格体检摘要 → 比选正文 → 概率附录 → 报名日历 → 证据清单。Word 用 `--landscape`（宽表多时）。

## 六、报名日历（calendar）

exam-calendar.mjs plan / timeline 输出 + 报名决策窗口建议 + 冲突检查结果。落成 `<date>-<slug>-calendar.md`。

## 七、事件文件（events.json）

```json
[
  { "name": "2027国考笔试", "date": "2026-11-29", "kind": "考试", "note": "准考证 11-23 起" },
  { "name": "某省省考笔试", "date": "2027-03-14", "kind": "考试" }
]
```

date 支持 `YYYY-MM-DD`、`YYYY-MM-DD HH:MM`、`YYYY-MM`（月份级预计，倒计时显示"预计"）。

## 八、交付纪律

- 报告、短名单、日历一律落文件；对话里给链接 + 三五句结论。
- 每份报告尾部附证据清单（官方来源链接 + 核验日期），未联网核验的条目标〔转〕或〔经验〕。
- 脚本输出里的"提示"（未识别列、需核对专业、默认中间分）都要处理进报告，不能静默丢弃。
