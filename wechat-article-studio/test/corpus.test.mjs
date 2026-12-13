import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  VIRAL_READS,
  appendRecords,
  dropDuplicates,
  filterRecords,
  importFile,
  normalizeRecord,
  parseReads,
  readCorpus,
  summarize,
} from "../skills/wechat-article-studio/scripts/lib/corpus.mjs";
import { loadLibrary } from "../skills/wechat-article-studio/scripts/lib/features.mjs";
import { syntheticCorpus, workspace, write } from "./helpers.mjs";

test("parseReads 认识 10w+、1.2万、3000", () => {
  assert.equal(parseReads("10w+"), 100000);
  assert.equal(parseReads("1.2万"), 12000);
  assert.equal(parseReads("3千"), 3000);
  assert.equal(parseReads("3000"), 3000);
  assert.equal(parseReads(50000), 50000);
  assert.equal(parseReads(""), null);
  assert.equal(parseReads("大概很多"), null);
  assert.equal(parseReads(null), null);
  assert.equal(parseReads(-5), null);
});

test("normalizeRecord 补全字段并校验", () => {
  const { record, warnings } = normalizeRecord({ title: "1. 「一个标题」", reads: "10w+", category: "职场", date: "2026/12/13" }, { index: 0 });
  assert.equal(record.title, "一个标题");
  assert.equal(record.reads, 100000);
  assert.equal(record.category, "职场");
  assert.equal(record.mine, false);
  assert.equal(record.likes, null);
  assert.match(record.added, /^\d{4}-\d{2}-\d{2}$/u);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /日期/u);
  assert.equal(normalizeRecord("", { index: 2 }).error, "第 3 条没有标题");
  assert.equal(normalizeRecord({ reads: 1 }, { index: 0 }).error, "第 1 条没有标题");
  assert.equal(normalizeRecord(42, { index: 0 }).error, "第 1 条不是字符串或对象");
});

test("normalizeRecord：--viral 给没标阅读数的样本补上 10w+；认不出的阅读数会提示", () => {
  const flagged = normalizeRecord({ title: "甲" }, { defaults: { viral: true } });
  assert.equal(flagged.record.reads, VIRAL_READS);
  assert.equal(flagged.record.readsLabel, "10w+");
  const unknown = normalizeRecord({ title: "乙", reads: "很多" }, { index: 0 });
  assert.equal(unknown.record.reads, null);
  assert.equal(unknown.warnings.length, 1);
  const kept = normalizeRecord({ title: "丙", reads: "8000" }, { defaults: { viral: true, reads: "5万" } });
  assert.equal(kept.record.reads, 8000);
  assert.equal(normalizeRecord({ title: "丁" }, { defaults: { reads: "5万" } }).record.reads, 50000);
});

test("importFile：Markdown 标题是类目，表格按表头取列，一行一条", () => {
  const dir = workspace();
  const file = join(dir, "corpus.md");
  write(file, "# 职场\n\n| 标题 | 阅读量 | 公众号 |\n|---|---|---|\n| 月薪5千和2万的人 | 10w+ | 某号 |\n| 团队协作体会 | 3.2万 | 某号 |\n\n裸标题一条\n\n# 情感\n\n另一条\n");
  const result = importFile(file, { source: "测试" });
  assert.deepEqual(result.errors, []);
  assert.equal(result.records.length, 4);
  assert.equal(result.records[0].title, "月薪5千和2万的人");
  assert.equal(result.records[0].category, "职场");
  assert.equal(result.records[0].reads, 100000);
  assert.equal(result.records[0].account, "某号");
  assert.equal(result.records[1].reads, 32000);
  assert.equal(result.records[2].title, "裸标题一条");
  assert.equal(result.records[2].category, "职场");
  assert.equal(result.records[2].reads, null);
  assert.equal(result.records[3].category, "情感");
  assert.ok(result.records.every((record) => record.source === "测试"));
});

test("importFile：--viral 和 --reads 给没标阅读数的样本补值", () => {
  const dir = workspace();
  const file = join(dir, "list.txt");
  write(file, "标题一\n标题二\n");
  const flagged = importFile(file, { viral: true, category: "职场" });
  assert.ok(flagged.records.every((record) => record.reads === VIRAL_READS && record.category === "职场"));
  const valued = importFile(file, { reads: "2万" });
  assert.ok(valued.records.every((record) => record.reads === 20000));
});

test("importFile：JSON 数组、jsonl，不认识的类型报错", () => {
  const dir = workspace();
  write(join(dir, "a.json"), JSON.stringify({ samples: [{ title: "甲", reads: "1万" }, "乙"] }));
  write(join(dir, "b.json"), JSON.stringify({ nothing: true }));
  write(join(dir, "c.jsonl"), '{"title":"丙"}\n{"title":"丁","reads":"5000"}\n');
  write(join(dir, "d.csv"), "title\n戊\n");
  const fromJson = importFile(join(dir, "a.json"));
  assert.deepEqual(fromJson.records.map((record) => record.title), ["甲", "乙"]);
  assert.equal(fromJson.records[0].reads, 10000);
  assert.equal(importFile(join(dir, "c.jsonl")).records.length, 2);
  assert.throws(() => importFile(join(dir, "b.json")), /没有样本数组/u);
  assert.throws(() => importFile(join(dir, "d.csv")), /不认识的文件类型/u);
  assert.throws(() => importFile(join(dir, "missing.md")), /找不到文件/u);
});

test("dropDuplicates 按标题指纹去重", () => {
  const known = [normalizeRecord({ title: "月薪5千和2万的人" }).record];
  const { fresh, skipped } = dropDuplicates(
    [normalizeRecord({ title: "月薪5千和2万的人！" }).record, normalizeRecord({ title: "新的标题" }).record, normalizeRecord({ title: "新的 标题" }).record],
    known,
  );
  assert.equal(fresh.length, 1);
  assert.equal(skipped, 2);
  assert.equal(fresh[0].title, "新的标题");
});

test("filterRecords：先精确匹配类目，找不到再按包含匹配", () => {
  const rows = [
    { category: "职场", mine: false },
    { category: "职场成长", mine: true },
    { category: "情感", mine: false },
  ];
  assert.equal(filterRecords(rows, { category: "职场" }).how, "exact");
  assert.equal(filterRecords(rows, { category: "职场" }).matched.length, 1);
  assert.equal(filterRecords(rows, { category: "成长" }).how, "contains");
  assert.equal(filterRecords(rows, { category: "成长" }).matched.length, 1);
  assert.equal(filterRecords(rows, { category: "财经" }).how, "none");
  assert.equal(filterRecords(rows, { mine: true }).matched.length, 1);
  assert.equal(filterRecords(rows, {}).how, "all");
});

test("appendRecords 给出连续编号，readCorpus 读回；坏行报错", () => {
  const dir = workspace();
  const path = join(dir, "nested", "corpus.jsonl");
  appendRecords(path, [normalizeRecord({ title: "甲" }).record]);
  appendRecords(path, [normalizeRecord({ title: "乙" }).record, normalizeRecord({ title: "丙" }).record]);
  assert.deepEqual(
    readCorpus(path).map((record) => record.id),
    ["c0001", "c0002", "c0003"],
  );
  assert.equal(readCorpus(join(dir, "nope.jsonl")).length, 0);
  write(join(dir, "bad.jsonl"), '{"title":"甲"}\n{oops}\n');
  assert.throws(() => readCorpus(join(dir, "bad.jsonl")), /第 2 行不是合法 JSON/u);
});

test("summarize 统计爆款、非爆款、未标注、类目和画像", () => {
  const { boosts } = loadLibrary();
  const rows = syntheticCorpus({ viral: 24, sub: 24, category: "职场" }).map((row) => normalizeRecord(row).record);
  rows.push(normalizeRecord({ title: "没标阅读数的标题", category: "情感" }).record);
  const summary = summarize(rows, { category: "职场", boosts });
  assert.equal(summary.total, 49);
  assert.deepEqual(summary.counts, { matched: 48, viral: 24, sub: 24, unknown: 0 });
  assert.equal(summary.profile.n, 24);
  assert.equal(summary.profile.length.buckets.reduce((sum, bucket) => sum + bucket.n, 0), 24);
  assert.ok(summary.profile.top.length > 0);
  assert.equal(summary.contrast.length, boosts.length);
  const num = summary.contrast.find((row) => row.id === "num");
  assert.ok(num.nViral > num.nSub);
  assert.ok(num.lift > 1);
  const all = summarize(rows, { boosts });
  assert.equal(all.counts.unknown, 1);
  assert.ok(all.notes.some((note) => note.includes("没标阅读数")));
  assert.equal(all.categories.find((entry) => entry.category === "情感").viral, 0);
});
