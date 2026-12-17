---
name: check-doc-consistency
description: 检查 docs/pipeline 的编号、追溯、平台口径和阶段门禁是否一致。
---

# 检查文档一致性

使用 `flutter-app-doc-pipeline` 技能中的第 21 阶段。

1. 对当前项目的 `docs/pipeline` 运行插件脚本 `scripts/check_pipeline_docs.py`。
2. 阅读 `stages/21-doc-consistency.md`，在机械检查之外完成语义检查：同一对象的名称、范围、权限、SDK 和接口是否互相矛盾。
3. 把问题写成 `CON-` 编号，区分阻塞、重大、一般。
4. 更新 `docs/pipeline/21-doc-consistency.md` 和索引状态。
5. 有阻塞项时结论写「不通过」，并指出要回改的文档编号。不要在检查文档里偷偷改掉上游结论。
