# intelligent-driving-expert 智驾全链路技术专家

Cursor 插件：面向智能驾驶领域的全链路、全流程、全产品技术专家。覆盖乘用车 L2/L2+/L3、Robotaxi、自动驾驶卡车、无人配送等场景的从需求定义到商业化十二个环节，内置已核验的国家标准/部委政策/地方条例事实库，并可对全国标准信息公共服务平台、中国政府网、国家法律法规数据库做在线复核。

## 结构

```text
intelligent-driving-expert/
├── .cursor-plugin/plugin.json
├── skills/intelligent-driving-expert/
│   ├── SKILL.md                    技能入口（十二环节 + 五条规矩）
│   ├── references/                 16 份手册（导览×2、环节手册×11、产品矩阵、标准事实库、脚本指南、模板）
│   └── scripts/                    8 个零依赖脚本 + 3 个 lib + 3 个核验清单 JSON
└── test/                           node:test 测试 + 变异验证
```

## 脚本

| 脚本 | 用途 |
|---|---|
| chain.mjs | 项目状态与环节门禁（init/status/done/reopen/role/stage/decide/assume） |
| asil.mjs | HARA 定级（S/E/C→ASIL）、ASIL 分解、SPFM/LFM/PMHF 目标 |
| odd.mjs | ODD 描述完备性检查与声明生成 |
| metrics.mjs | 接管/事故/里程指标（MPI、Wilson 区间）、样本量论证 |
| trace.mjs | 需求追溯检查（孤儿/断链/无验证/不可达） |
| cost.mjs | BOM 成本、Robotaxi 回本、订阅收入测算 |
| check-std.mjs | 国标清单查询与在线复核（std.samr.gov.cn） |
| check-policy.mjs | 部委政策与地方条例在线复核（gov.cn、flk.npc.gov.cn） |

## 核验数据（2026-12-13 全量核验）

- `standards-watchlist.json`：43 条智驾相关国标（含 GB 47955-2026 组合驾驶辅助 2027-01-01 实施、GB 44721-2026 自动驾驶系统 2027-07-01 实施等新强标）
- `policy-watchlist.json`：9 条部委政策（含工信部联通装〔2023〕217号准入试点、〔2025〕45号 OTA 双备案、五部门令第7号汽车数据规定）
- `local-regulations.json`：11 部地方条例 + 深圳修订版责任条款要点（第五十三条：L3 激活状态事故驾驶人担责，L4/L5 由车辆所有人管理人承担）

## 测试

```shell
node --test "test/*.test.mjs"     # 68 项测试
node test/mutation.mjs            # 变异验证（10 处破坏均应被捕获）
```

## 边界

- 企业/型号级竞争格局信息按〔转〕标注，引用前联网复核
- ASIL 定级表与安全指标为 ISO 26262 通用口径〔转〕，量产前对照标准原文
- UNECE R157、交通运输部《自动驾驶汽车运输安全服务指南（试行）》为〔待核〕
- 本插件不提供绕过安全机制、规避监管、伪造测试数据的方法
