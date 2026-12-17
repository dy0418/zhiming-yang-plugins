# Flutter 三端文档

用 Flutter 做跨三端 App 时，按依赖写文档。每一份都是可以直接使用的成品。声明的上游还不是成品时，不写下游；下游只沿用上游已经定下的结论和编号。

默认三端是 iOS、Android、HarmonyOS。第三端可以在文档规范里改成 Web、桌面或小程序，后面的文档跟随那一行配置。

这是文档作业插件。它规定每份成品的章节、编号和依赖，不直接生成业务代码。

## 阶段

1. 文档规范
2. 市场调研
3. 痛点挖掘
4. 竞品分析
5. 版本规划
6. 需求定义
7. 交互设计
8. 视觉设计
9. 环境检查
10. 架构设计
11. 后端方案概要设计
12. 算法设计
13. 接口设计
14. 前端方案概要设计
15. CI/CD 设计
16. 测试用例设计
17. 运营设计
18. 产设走查设计
19. 交付检查设计
20. 三端上架检查设计
21. 文档一致性检查设计

## 怎么用

在目标 App 仓库里启用本插件后，直接说要做的阶段，例如「从文档规范开始」或「写竞品分析」。也可以使用命令：

- `run-doc-pipeline`：写下一份上游已齐、自身还没有的成品
- `write-doc-stage`：写指定阶段的成品；上游未完成则不写
- `check-doc-consistency`：做一致性检查

每份文档写入该仓库的 `docs/pipeline/`，写完即是成品。没有来源的市场规模、评分和指标会标成待确认，不会被编成精确数字。

一致性检查：

```bash
python3 scripts/check_pipeline_docs.py <项目>/docs/pipeline
python3 scripts/check_pipeline_docs.py --self-test
```

## 插件内容

- `skills/flutter-app-doc-pipeline/`：文档技能、三端约束和 21 份阶段模板
- `commands/`：写下一份成品、写指定阶段、做一致性检查
- `agents/doc-pipeline-lead.md`：文档负责人
- `rules/pipeline-docs.mdc`：编辑 `docs/pipeline` 时的格式约束
- `scripts/check_pipeline_docs.py`：检查编号、追溯，以及下游成品的上游是不是成品
