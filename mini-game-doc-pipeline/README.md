# 小游戏文档流水线

做小游戏项目时，按同一套顺序把全生命周期写成文档。默认平台是微信小游戏、抖音小游戏、支付宝小游戏。要换其中一个平台，只改产品方向文档里的平台枚举。

这是文档作业插件。它规定每份文档的章节、编号和门禁，不生成游戏工程，也不做买量测算。工程脚手架和回本测算用同仓库的 `mini-game-hit-pipeline`。

## 阶段

1. 产品方向
2. 市场调研
3. 竞品分析
4. 选题设计
5. 原型设计
6. 立项评审
7. 版本规划
8. 需求定义
9. 关卡和数值框架设计
10. 商业化点位设计
11. 交互设计
12. 视觉设计
13. 美术设计
14. 动效设计
15. 音频设计
16. 游戏引擎设计
17. 埋点设计
18. 详细架构和技术方案设计
19. 后端方案概要设计
20. 接口设计
21. 前端方案概要设计
22. CI/CD 设计
23. 合规设计
24. 运营方案
25. 测试用例设计
26. 产设走查设计
27. 交付检查设计
28. 上架检查设计
29. 文档一致性检查

立项结论为不通过时，流水线停在第 6 阶段。

## 怎么用

在目标小游戏仓库里启用本插件后，直接说要做的阶段，例如「从产品方向开始」或「写立项评审」。也可以使用命令：

- `run-mini-game-doc-pipeline`：写下一份还没基线的阶段文档
- `write-mini-game-doc-stage`：写指定阶段
- `check-mini-game-doc-consistency`：做一致性检查

成品写到该仓库的 `docs/pipeline/`。没有来源的市场规模、留存、分成、包体上限和审核时长会标成待确认，不会被编成精确数字。

一致性检查在本插件根目录执行：

```bash
python3 scripts/check_pipeline_docs.py <项目>/docs/pipeline
python3 scripts/check_pipeline_docs.py --self-test
```

## 插件内容

- `skills/mini-game-doc-pipeline/`：流水线技能、平台约束和 29 份阶段模板
- `commands/`：继续流水线、写单阶段、做一致性检查
- `agents/mini-game-doc-lead.md`：流水线负责人
- `rules/pipeline-docs.mdc`：编辑本流水线 `docs/pipeline` 时的格式约束
- `scripts/check_pipeline_docs.py`：检查编号、追溯和基线顺序
