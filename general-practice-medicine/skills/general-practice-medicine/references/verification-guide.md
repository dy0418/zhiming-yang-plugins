# 核验指南

## 一、核验什么

医学答复里每一处“依据”，都有几样东西可能出错。核验就是把它们都对一遍：

| 要核对的 | 常见的错 |
|---|---|
| 数值和单位 | 把 mmol/L 的血糖当成 mg/dL；肌酐的 µmol/L 和 mg/dL；诊室、家庭、动态血压的阈值混用；糖化血红蛋白的百分数和 mmol/mol |
| 公式和界值 | 用了旧版或别国的公式；把筛查的界值当成诊断的界值；分年龄、分性别的界值套错了人 |
| 指南的名称和版本 | 把同主题的两部指南混为一谈；用了已经被新版替代的版本；年份写错 |
| 文献是否存在 | 题名、作者、期刊、年份、DOI 记错；引了根本不存在的文章；引了已经撤稿的 |
| 限定条件 | 漏掉“非同日三次”“成人”“过去两周”“平均值”这类词 |
| 计算和计分 | 心算出错；量表的分数加错；分档对错 |

这些错不是小概率事件。编写这个插件时（2026-12-13），我凭记忆写下的几条引文被脚本逐一纠正：一篇文献的题名把 average 记成了 mean，同一个 PMID 记错了（18540086 实际是 18540046）；另一篇的 PMID 记错（OSTA 实际是 11580084）；一篇的题名记错（FRAIL 量表那篇的真实题名是……in middle aged African Americans）；一篇的 PMID 记错（Zhou 2002 实际是 12046553）。**五处引文，五处错。**所以规则是：引文一律用脚本取规范记录，不信记忆。

## 二、核对状态分三档，答复里如实标注

| 状态 | 标准 | 在答复里怎么写 |
|---|---|---|
| 〔核〕已核对原文 | 用脚本从 PubMed、Europe PMC 取到摘要或全文，读到了要引用的那一句；或者打开发布机构的原文读到了 | 正常引用，附文献的 DOI、PMID 或文件的名称和版本 |
| 〔转〕仅核对二手来源 | 只在搜索摘要、医学网站、科普文章里见到，没有读到原文；或者是通行的教科书常识但没有逐条核对 | 引用后注明“未核对原文”，写明依据的是哪一部指南 |
| 〔待核〕没核对 | 凭印象，或者知道有疑问 | **不能写成确定的事实。**要么核对，要么改成概括性的说法，要么删掉 |

脚本输出和参考文件里的〔核〕〔转〕标记，写进成稿时不能去掉。

## 三、引文核验：`lookup-evidence.mjs`

路径：本技能目录下的 `scripts/lookup-evidence.mjs`。零依赖，需要 Node.js 18 及以上。

### 常用命令

```bash
# 按 DOI 取规范记录（题名、作者、期刊、年份、卷期页）。可以给网址，可以一次给多个
node lookup-evidence.mjs doi 10.1056/NEJMoa2102953

# 按 PubMed 编号取规范记录
node lookup-evidence.mjs pmid 34554658

# 按题名找文献，核对一条引文是否存在、题名和年份写得对不对
node lookup-evidence.mjs title "Translating the A1C assay into estimated average glucose values" --year 2008

# 按关键词找文献；--from 限出版年份，用来找某部指南之后有没有新版本
node lookup-evidence.mjs search "KDIGO[Title] AND chronic kidney disease[Title]" --from 2023 --sort date

# 取摘要原文（可以给 PMID、DOI 或题名）
node lookup-evidence.mjs abstract 18540046

# 在开放获取的全文里按正则找原句（可以给 PMCID 或 PMID）
node lookup-evidence.mjs grep 34554658 "0\.9938|1\.012" --context 300 --max 4
```

公共参数：`--json` 输出 JSON；`--no-cache` 不用本地缓存。

### 输出怎么读

- **规范记录**里的题名、作者、期刊、年份，就是要照抄的版本。PubMed 的作者名是“姓加首字母”的写法，期刊用标准缩写。
- **开头的“注意”必须处理**：
  - “该文献已被撤稿”“这篇本身就是撤稿声明”：不要引用。确需提到时写明它已撤稿。
  - “该文献有勘误”“有后续更新”“发表过关注声明”：会给出勘误发表在哪里。去读更正的内容，确认要引用的那个数值有没有被改。读不到的，在答复里写明“该文献另有勘误，未核对勘误内容”。
  - “没有找到相符的文献”：这条引文很可能是记错或拼凑的。不要引用，改用 `search` 找一篇真实存在的。
  - “按输入的题名没有检索到，放宽关键词后找到……”：题名里有词记错了，照抄数据库里的题名。
- **`search` 会打印 PubMed 实际执行的检索式**。返回 0 条时先看它，多半是检索式写得让它没法匹配。

### 几个要知道的行为

- **PubMed 的引号短语检索，有时查不到确实存在的题名**，而且不给任何警告。所以 `title` 命令先按短语查，查不到自动去掉引号再查，还没有就放宽关键词。
- 三家接口的覆盖面：PubMed 和 Europe PMC 收录国际期刊；**中文期刊基本只有 Crossref 上有题录**，读不到内容。
- **退出码**：0 成功；1 用法错误；2 网络或接口故障；3 没有找到。查一条 DOI 时，如果有一家接口不可用，脚本返回 2 而不是 3：这时候下不了“没有收录”的结论。
- **访问频率**：PubMed 0.4 秒、Europe PMC 1 秒、Crossref 1.5 秒一次。遇到限流只会等待后重试，不做绕过。同一家的请求在脚本内自动排队；不要并行启动多个脚本。Europe PMC 偶尔超时或返回错误，脚本会自动换用 NCBI 的全文接口。
- **缓存**：取过的记录存在本机临时目录里，七天有效，可以随时删。
- **隐私**：只发送文献的 DOI、PMID、题名和检索词，不发送任何病情或个人信息。
- **走代理的网络**：设置环境变量 `NODE_USE_ENV_PROXY=1` 和 `HTTPS_PROXY`（Node.js 24 及以上支持）。可选的 `CROSSREF_MAILTO`（联系邮箱）能让 Crossref 的服务更稳定。
- **环境里没有 Node.js**：按 `sources.md` 的办法，在 PubMed 网页、期刊官网人工核对。核对不了的，不写具体的卷期页和 DOI。

## 四、指标计算：`clinical-calc.mjs`

用脚本算，不心算。输入超出可行范围时脚本直接报错、不给结果（多半是单位填错了）。

```bash
node clinical-calc.mjs bmi --height 172 --weight 78 --waist 92 --sex m
node clinical-calc.mjs egfr --age 58 --sex m --creatinine 96                       # 肌酐默认按 µmol/L
node clinical-calc.mjs egfr --age 70 --sex f --creatinine 1.1 --unit mgdl --formula cg --weight 60
node clinical-calc.mjs convert 5.6 血糖 --to mg/dl                                  # 必须给 --to
node clinical-calc.mjs a1c 7.0
node clinical-calc.mjs fib4 --age 55 --ast 40 --alt 60 --platelets 220
node clinical-calc.mjs osta --age 66 --weight 50
node clinical-calc.mjs ega --lmp 2026-08-01 --on 2026-12-14
node clinical-calc.mjs bp --sbp 135 --dbp 95                                        # 诊室；--setting home|day|night|24h
```

公共参数：`--json` 输出 JSON；`--md` 按 Markdown 输出，可以直接贴进稿子。

输出分三段：结果、“依据”、“提醒”。依据里带〔核〕〔转〕。把结果写进答复时：

- 数值后面写单位和公式。eGFR 写“CKD-EPI 2021”，肌酐清除率写“Cockcroft-Gault”，两者不混称。
- 脚本的提醒要带进答复，尤其是：单次读数不能诊断高血压；单次 eGFR 偏低不能诊断慢性肾脏病；血压 ≥180/110 时的急症提示。
- `convert` 的目标单位必须给。同一个数 5.6，按 mmol/L 理解是正常血糖，按 mg/dL 理解是严重的低血糖。

**这个脚本不做什么**：处方药的剂量、儿童的剂量和生长发育评估、心血管风险的积分（需要查表或专门的计算器）。

## 五、量表计分：`screening-score.mjs`

```bash
node screening-score.mjs --list phq9                                      # 列出题目和选项
node screening-score.mjs phq9 1 1 2 1 0 0 1 0 1                            # 按题目顺序
node screening-score.mjs stopbang --answers 是,是,否,是,否,是,否,是          # 是否题
node screening-score.mjs auditc 3 2 1 --sex m                              # AUDIT-C 必须给性别
```

输出里有总分、分档、依据（带〔核〕〔转〕）、注意和提醒。PHQ-9 第 9 题得分大于 0 时，“注意”里给出危机处理的步骤，按 `mental-health.md` 第四节执行。

## 六、国内指南里的数值怎么核

脚本管不了这一块。做法是：

1. 按 `sources.md` 找到这个主题该查的指南（名称、发布机构）。
2. 联网检索，打开发布机构官网或期刊上的原文。只看得到搜索摘要的，状态只能标〔转〕。
3. 按 `sources.md` 第四节的七项逐个核对。
4. 核对到的数值写进答复时附“指南全称加年份”；核对不到的，改成概括性的说法，或者写“具体标准请以接诊医生的意见为准”，并标〔待核〕。

## 七、成稿：`build-health-docx.mjs`

```bash
node build-health-docx.mjs <稿子.md> <稿子.docx>
node build-health-docx.mjs <稿子.md> <稿子.docx> --landscape        # 表格列多时用横向
node build-health-docx.mjs <稿子.md> <稿子.docx> --blocks            # 只看稿子被识别成了哪些块
```

把 Markdown 稿排成 Word：A4、宋体小四、黑体标题、页眉是文档标题、页脚页码。认识的 Markdown 写法见脚本开头的说明。

脚本生成后会提示几件要回头检查的事：全文没有“不能替代医生面诊”一类的声明；全文没有出现核验字样；稿子里出现了具体剂量（处方药的剂量不能由本插件给出，确认有说明书或医嘱依据并写明来源，否则删掉）；血糖的单位可能混用。文字放不下、表格过宽时精简 Markdown，不要删来源和依据。

## 八、编写时的核对记录

写清楚哪些是我（编写者）在 2026-12-13 到 14 日真的打开原文读过的，哪些不是。以后改这个插件时，这张表要跟着更新。

**〔核〕用 `lookup-evidence.mjs` 读到原文的**：

| 用在哪里 | 文献 | 读到的内容 |
|---|---|---|
| eGFR 的公式 | Inker LA, et al. N Engl J Med. 2021;385(19):1737-1749. PMID 34554658 | 表 2 和表注：2021 版的 142、α、−1.200、0.9938、1.012；2009 版的 141、α、−1.209、0.9929、1.018；肌酐参照值 0.7 和 0.9 |
| 平均血糖 | Nathan DM, et al. Diabetes Care. 2008;31(8):1473-8. PMID 18540046 | 全文：AG (mg/dl) = 28.7 × A1C − 46.7，AG (mmol/l) = 1.59 × A1C − 2.59。**PubMed 标明这篇有勘误（Diabetes Care. 2009 Jan;32(1):207），勘误的内容我没有读到** |
| FIB-4 | Shah AG, et al. Clin Gastroenterol Hepatol. 2009;7(10):1104-12. PMID 19523535 | 全文的表：公式；摘要：≥2.67 的阳性预测值 80%，≤1.30 的阴性预测值 90% |
| OSTA | Koh LK, et al. Osteoporos Int. 2001;12(8):699-705. PMID 11580084 | 摘要：只含年龄和体重；敏感度 91%、特异度 45%；分三类 |
| PHQ-9 | Kroenke K, Spitzer RL, Williams JB. J Gen Intern Med. 2001;16(9):606-13. PMID 11556941 | 全文：5、10、15、20 对应轻、中、中重、重度；≥10 分的敏感度和特异度都是 88% |
| GAD-7 | Spitzer RL, et al. Arch Intern Med. 2006;166(10):1092-7. PMID 16717171 | 摘要：最佳界值的敏感度 89%、特异度 82%。分档不在摘要里 |
| ISI | Bastien CH, Vallières A, Morin CM. Sleep Med. 2001;2(4):297-307. PMID 11438246 | 只核对了引文。摘要里没有分档 |
| AUDIT-C | Bush K, et al. Arch Intern Med. 1998;158(16):1789-95. PMID 9738608 | 摘要：是 AUDIT 里关于饮酒量的三道题。界值不在摘要里 |
| STOP-Bang | Chung F, Abdullah HR, Liao P. Chest. 2016;149(3):631-8. PMID 26378880 | 摘要：0 到 2 低危、3 到 4 中间、5 到 8 高危；≥3 分的敏感度。题目里的界值不在摘要里 |
| FRAIL | Morley JE, Malmstrom TK, Miller DK. J Nutr Health Aging. 2012;16(7):601-8. PMID 22836700 | 全文：五个成分和各自的判定标准；0、1 到 2、3 到 5 的分档 |
| 中国成人体重界值 | Zhou BF. Biomed Environ Sci. 2002;15(1):83-96. PMID 12046553 | 摘要：BMI 24 为超重、28 为肥胖；当年建议的腰围界值是男 85、女 80 厘米 |
| 慢性肾脏病指南 | KDIGO 2024 CKD 指南. Kidney Int. 2024;105(4S):S117-S314. PMID 38490803 | 只核对了引文 |

**〔转〕没有读到原文的**（脚本和参考文件里都这样标着）：

- 《中国高血压防治指南（2024年修订版）》的全部数值，来自 2026-12-13 的检索摘要。
- KDIGO 的 G、A 分期的分界。
- GAD-7 的 5、10、15 分档；ISI 的分档；AUDIT-C 分性别的界值和各题的选项。
- STOP-Bang 题目里的 35、50 岁、40 厘米。
- OSTA 的公式、取整规则和 −1、−4 两个界值（只在一篇应用文献里读到取整的规则和一个例子）。
- FIB-4 在 65 岁及以上用 2.0 作低危界值。
- Cockcroft-Gault 的公式和女性的 0.85（只在一篇综述的表格里读到分子和分母）。
- 糖化血红蛋白换算成 mmol/mol 的公式；各项检验的单位换算系数（按相对分子质量算的）。
- 体重四档的名称和 18.5 的下界、腰围的中心性肥胖界值（《体重管理指导原则（2024年版）》，据同一工作区另一个插件的阅读记录，本次没有重新打开）。
- 孕期的 280 天和三个孕期的分界。
- `red-flags.md`、`symptoms.md`、`chronic-disease.md`、`lab-tests.md`、`prevention.md`、`mental-health.md`、`special-populations.md`、`sources.md` 里除上表以外的全部内容：通行的临床常识，没有逐条核对。
- 所有量表题目的中文表述。

**〔待核〕知道有疑问、没有核对的**：心理援助热线的号码；用糖化血红蛋白界定糖尿病前期的界值；几种疫苗的起始年龄；几项癌症筛查的起始年龄和间隔。

## 九、核验记录写进文件

文件末尾放一张“依据与核对状态”表（格式见 `templates.md`），每一条依据占一行，写明名称、版本、核对状态、来源和核对日期。只核对到二手来源、或者没来得及核对的，再单列一张“待确认事项”。
