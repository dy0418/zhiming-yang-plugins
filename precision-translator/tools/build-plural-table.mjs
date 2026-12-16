#!/usr/bin/env node
/**
 * 开发用：由 CLDR 数据生成 references/plural-rules.md，列出全部语言的复数与序数词分支。
 * 用法：node tools/build-plural-table.mjs > skills/precision-translator/references/plural-rules.md
 */
import { CLDR_VERSION, allLanguages, chineseName, expandSamples, pluralInfo } from "../skills/precision-translator/scripts/lib/plurals.mjs";

const cell = (info) => {
  if (info.generic) return "（无专门规则，只有 other）";
  return info.categories
    .map((category) => {
      const samples = expandSamples(info.samples[category]?.integer ?? "", 3).slice(0, 3);
      return `${category}${samples.length ? `（${samples.join("、")}）` : "（其余全部）"}`;
    })
    .join("；");
};

const lines = [
  "# 复数与序数词分支一览（CLDR " + CLDR_VERSION + "）",
  "",
  "本文件由 `tools/build-plural-table.mjs` 从 CLDR 数据生成，不要手工修改。",
  "",
  "- **复数分支**：数名词时用哪几种形式。括号里是落入该分支的整数样例（每个取前几个）。没有列出的分支表示该语言不用。",
  "- **序数词分支**：说第 1、第 2、第 3 时用哪几种形式，用于 ICU 的 `selectordinal`。",
  "- 表里没有的语言，或者要看某个具体数字落在哪个分支，用 `node translation-guard.mjs plurals <语言> --for 1,2,5` 查。",
  "- 样例完整的整数、小数列表用 `plurals <语言>` 查看。",
  "- 样例里的 `1c6` 是紧凑写法，表示 1×10⁶（一百万）。法语、西班牙语、意大利语、葡萄牙语的 `many` 分支只管这种大数。",
  "",
  "| 代码 | 语言 | 复数分支 | 序数词分支 |",
  "|---|---|---|---|",
];
for (const { id } of allLanguages("cardinal")) {
  lines.push(`| ${id} | ${chineseName(id)} | ${cell(pluralInfo(id, "cardinal"))} | ${cell(pluralInfo(id, "ordinal"))} |`);
}
lines.push("");
process.stdout.write(lines.join("\n"));
