---
name: check-mini-game-doc-consistency
description: 检查小游戏 docs/pipeline 的编号、追溯、平台口径和阶段门禁是否一致。
---

# 检查小游戏文档一致性

使用 `mini-game-doc-pipeline` 技能中的第 29 阶段。

1. 对当前项目的 `docs/pipeline` 运行本插件的 `scripts/check_pipeline_docs.py`。不要运行 Flutter 文档插件里的同名脚本。
2. 阅读 `stages/29-doc-consistency.md`，在机械检查之外完成语义检查：核心循环、商业化发奖、引擎选型、埋点名称、合规材料和平台口径是否互相矛盾。
3. 把问题写成 `CON-` 编号，区分阻塞、重大、一般。
4. 更新 `docs/pipeline/29-doc-consistency.md` 和索引状态。
5. 有阻塞项时结论写「不通过」，并指出要回改的文档编号。不要在检查文档里偷偷改掉上游结论。
