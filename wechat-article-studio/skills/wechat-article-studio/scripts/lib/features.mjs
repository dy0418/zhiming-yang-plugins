// 标题要素识别：把 library.json 里的模式编译成正则，评分和样本库统计共用同一套。
import { asset, fail, readJson } from "./cli.mjs";
import { cleanTitle, displayLength } from "./text.mjs";

let cached = null;

/** 加载内置爆款库和审核词表，并编译所有模式。进程内只加载一次。 */
export function loadLibrary() {
  if (cached) return cached;
  const library = readJson(asset("library.json"), "library.json");
  const lexicon = readJson(asset("lexicon.json"), "lexicon.json");
  const lists = new Map(lexicon.lists.map((list) => [list.id, list]));
  const compile = (pattern, where) => {
    try {
      return new RegExp(pattern, "u");
    } catch (error) {
      return fail(`${where} 里的正则写错了：${pattern}（${error.message}）`);
    }
  };
  const features = library.title.features.map((feature) => {
    const patterns = [...(feature.patterns || [])];
    if (feature.lexicon) {
      const list = lists.get(feature.lexicon);
      if (!list) fail(`library.json 的 ${feature.id} 引用了词表里不存在的 ${feature.lexicon}`);
      patterns.push(...list.patterns);
    }
    return { ...feature, patterns, regexes: patterns.map((pattern) => compile(pattern, `要素 ${feature.id}`)) };
  });
  const formulas = library.title.formulas.map((formula) => ({
    ...formula,
    regexes: formula.patterns.map((pattern) => compile(pattern, `标题公式 ${formula.id}`)),
  }));
  cached = {
    library,
    lexicon,
    features,
    boosts: features.filter((feature) => feature.kind === "boost"),
    risks: features.filter((feature) => feature.kind === "risk"),
    formulas,
  };
  return cached;
}

/** 命中时返回匹配到的文字，否则返回 null。 */
export function matchFeature(feature, text) {
  for (const regex of feature.regexes) {
    const found = regex.exec(text);
    if (found) return found[0];
  }
  return null;
}

/** 标题里出现的爆款要素，按权重从高到低。 */
export function detectBoosts(title, features) {
  return features
    .filter((feature) => feature.kind === "boost")
    .map((feature) => ({ id: feature.id, label: feature.label, weight: feature.weight, word: matchFeature(feature, title) }))
    .filter((feature) => feature.word !== null)
    .sort((a, b) => b.weight - a.weight);
}

/** 标题里的风险项，按级别从重到轻。 */
export function detectRisks(title, features) {
  const order = { block: 0, high: 1, medium: 2, low: 3 };
  return features
    .filter((feature) => feature.kind === "risk")
    .map((feature) => ({ id: feature.id, label: feature.label, level: feature.level, weight: feature.weight, word: matchFeature(feature, title) }))
    .filter((feature) => feature.word !== null)
    .sort((a, b) => order[a.level] - order[b.level]);
}

/** 展示字数落在哪一档，以及对应的加减分。 */
export function lengthBand(length, config) {
  const within = (range) => length >= range[0] && length <= range[1];
  let band;
  if (within(config.ideal)) band = "ideal";
  else if (config.ok.some(within)) band = "ok";
  else if (within(config.short)) band = "short";
  else if (within(config.long)) band = "long";
  else if (length < config.short[0]) band = "tiny";
  else band = "over";
  return { band, points: config.points[band], label: config.labels[band] };
}

/** 标题像哪几种公式：按命中的特征模式数量排序。 */
export function matchFormulas(title, formulas, limit = 3) {
  return formulas
    .map((formula) => ({ id: formula.id, name: formula.name, hits: formula.regexes.filter((regex) => regex.test(title)).length }))
    .filter((formula) => formula.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit);
}

/** 候选标题去重时用的清洗结果与字数。 */
export function describeTitle(raw) {
  const title = cleanTitle(raw);
  return { title, length: displayLength(title) };
}
