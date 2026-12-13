// 测试用的辅助函数：生成一份格式完整的画像，各项数量可以调。

export function makeProfile({
  quotes = 12,
  evidence = 8,
  quoteStatus = "已核对原文",
  tiers,
  types,
  readState = "已读",
  depth = "standard",
  origin = "builtin",
} = {}) {
  const typeList = ["演讲", "文章", "公开信", "访谈"];
  const evRows = Array.from({ length: evidence }, (_, i) => [
    `E${i + 1}`,
    types ? types[i % types.length] : i === 0 ? "记录" : typeList[i % typeList.length],
    `材料 ${i + 1}`,
    String(1980 + i * 2),
    tiers ? tiers[i % tiers.length] : i === 0 ? "记录" : "一手",
    `https://example.com/source/${i + 1}`,
    readState,
  ]);
  const qRows = Array.from({ length: quotes }, (_, i) => [`Q${i + 1}`, `Quote number ${i + 1} in the source.`, `第 ${i + 1} 句`, `E${(i % evidence) + 1}`, quoteStatus]);
  const cite = (k) => `Q${(k % quotes) + 1}`;
  const table = (title, header, rows) => `## ${title}\n\n| ${header.join(" | ")} |\n|${header.map(() => "---").join("|")}|\n${rows.map((r) => `| ${r.join(" | ")} |`).join("\n")}\n`;
  let k = 0;
  const rowsFor = (prefix, n, header) =>
    Array.from({ length: n }, (_, i) => {
      const refs = cite(k++);
      return header.map((h, j) => (j === 0 ? `${prefix}${i + 1}` : h === "出处" ? refs : `${h}${i + 1}`));
    });
  return `---
name: 测试人物
slug: test-figure
aliases: [Test Figure, 测试]
origin: ${origin}
depth: ${depth}
built: 2026-12-13
---

# 测试人物 · 思维操作系统

${table("1. 内核：世界怎么运转", ["ID", "信念", "展开说", "出处"], rowsFor("A", 3, ["ID", "信念", "展开说", "出处"]))}
${table("2. 价值排序：要什么，拿什么换", ["ID", "看重什么", "为它放弃什么", "出处"], rowsFor("V", 2, ["ID", "看重什么", "为它放弃什么", "出处"]))}
${table("3. 思维模型库", ["ID", "模型", "一句话表述", "出处", "用在什么时候", "什么时候会失效"], rowsFor("M", 5, ["ID", "模型", "一句话表述", "出处", "用在什么时候", "什么时候会失效"]))}
${table("4. 决策程序", ["ID", "步骤", "做什么", "判断标准", "出处"], rowsFor("D", 4, ["ID", "步骤", "做什么", "判断标准", "出处"]))}
${table("5. 最先问的问题", ["ID", "问题", "想弄清什么", "出处"], rowsFor("H", 3, ["ID", "问题", "想弄清什么", "出处"]))}
${table("6. 反面清单：不做什么", ["ID", "不做什么", "为什么", "出处"], rowsFor("X", 3, ["ID", "不做什么", "为什么", "出处"]))}
${table("7. 行动与组织机制", ["ID", "机制", "怎么运转", "出处"], rowsFor("O", 2, ["ID", "机制", "怎么运转", "出处"]))}
## 8. 演化与矛盾

- 早期这样想，后来那样想 [E2,Q3]

## 9. 边界、盲区与批评

- 一次有记录的误判 [E1]
- 框架成立的前提 [Q2]

## 10. 适用判断

- 适合：某种判断
- 不适合：另一种判断

${table("11. 原话摘录", ["ID", "原文", "译文", "出处", "核对"], qRows)}
${table("12. 证据台账", ["ID", "类型", "标题", "日期", "层级", "链接", "状态"], evRows)}`;
}
