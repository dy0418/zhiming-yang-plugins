---
name: check-doc-consistency
description: 检查 docs/pipeline 的编号、追溯、平台口径，以及下游成品是否沿用了已完成的上游。
---

# 检查文档一致性

使用 `flutter-app-doc-pipeline` 技能中的第 21 阶段。

1. 对当前项目的 `docs/pipeline` 运行插件脚本 `scripts/check_pipeline_docs.py`。
2. DOC-01 至 DOC-20 里还有不是成品的文档时，不写 DOC-21。报告缺哪些上游成品。
3. 上游都已是成品时，阅读 `stages/21-doc-consistency.md`，在机械检查之外完成语义检查：同一对象的名称、范围、权限、SDK 和接口是否互相矛盾，下游有没有另起一套上游没有的设定。
4. 把问题写成 `CON-` 编号，区分阻塞、重大、一般。
5. 将检查结果写成 `docs/pipeline/21-doc-consistency.md` 成品，并更新索引状态。
6. 有阻塞项时结论写「不通过」，并指出要回改的文档编号。不要在检查文档里偷偷改掉上游结论。回改时先把被改文档和依赖它的下游改为「修订中」。
