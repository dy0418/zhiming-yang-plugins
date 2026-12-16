// Release check: the manifest, the folder, the declared resources and the marketplace
// entry agree, and nothing stray is left in the plugin tree.
//   node test/release-check.mjs
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const problems = [];
const fail = (message) => problems.push(message);
const json = (file) => JSON.parse(readFileSync(file, "utf8"));

// ---- manifest -------------------------------------------------------------------------------------
const manifestFile = join(ROOT, ".zcode-plugin", "plugin.json");
if (!existsSync(manifestFile)) fail("missing .zcode-plugin/plugin.json");
const manifest = json(manifestFile);
if (manifest.name !== basename(ROOT)) fail(`folder is ${basename(ROOT)} but manifest name is ${manifest.name}`);
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) fail(`version is not semver: ${manifest.version}`);
for (const field of ["description", "author"]) if (!manifest[field]) fail(`manifest has no ${field}`);
for (const lang of ["en", "zh-CN"]) if (!manifest.description_i18n?.[lang]) fail(`manifest has no description_i18n.${lang}`);
if (manifest.description_i18n?.["zh-CN"] !== manifest.description) fail("the zh-CN description differs from the default description");

// ---- declared resources ---------------------------------------------------------------------------
const skillsDir = resolve(ROOT, manifest.skills || "./skills");
if (!existsSync(skillsDir)) fail(`skills directory missing: ${manifest.skills}`);
const skills = existsSync(skillsDir) ? readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()) : [];
if (!skills.length) fail("no skill directories");
for (const skill of skills) {
  const file = join(skillsDir, skill.name, "SKILL.md");
  if (!existsSync(file)) { fail(`skills/${skill.name} has no SKILL.md`); continue; }
  const text = readFileSync(file, "utf8");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!front) fail(`skills/${skill.name}/SKILL.md has no front matter`);
  else {
    if (!new RegExp(`^name: ${skill.name}$`, "m").test(front[1])) fail(`skills/${skill.name}/SKILL.md front matter name is not ${skill.name}`);
    if (!/^description: \S/m.test(front[1])) fail(`skills/${skill.name}/SKILL.md has no description`);
  }
  for (const m of text.matchAll(/`(references\/[^`]+\.(md|json))`/g)) if (!existsSync(join(skillsDir, skill.name, m[1]))) fail(`SKILL.md of ${skill.name} points to a missing file ${m[1]}`);
}
for (const component of ["mcpServers", "hooks", "commands"]) if (manifest[component]) fail(`${component} is declared; this plugin is expected to ship none`);

// ---- stray files ----------------------------------------------------------------------------------
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const files = walk(ROOT);
for (const file of files) {
  const rel = file.slice(ROOT.length + 1).split("\\").join("/");
  if (/\.(tmp|lock|bak|orig|rej)$/.test(rel) || /(^|\/)~|_debug|PLACEHOLDER|Thumbs\.db|\.DS_Store/.test(rel)) fail(`stray file: ${rel}`);
  if (/\.(md|mjs|json|py)$/.test(rel)) {
    const text = readFileSync(file, "utf8");
    if (/TO" \+ "DO|TO(.?)DO(?!…)/.test(rel)) fail(rel);
    if (text.includes("TO" + "DO") || text.includes("FIX" + "ME")) fail(`marker word in ${rel}`);
  }
}
for (const name of ["README.md", "README_CN.md"]) if (!existsSync(join(ROOT, name))) fail(`missing ${name}`);

// ---- marketplace entry ----------------------------------------------------------------------------
const marketFile = resolve(ROOT, "..", "marketplace.json");
if (existsSync(marketFile)) {
  const market = json(marketFile);
  const mine = market.plugins.filter((p) => p.name === manifest.name);
  if (!mine.length) fail(`not registered in ${market.name}`);
  else {
    const entry = mine[0];
    if (mine.length > 1) fail("registered more than once");
    if (entry.source !== `./${manifest.name}`) fail(`catalog source is ${entry.source}`);
    if (entry.version !== manifest.version) fail(`catalog version ${entry.version} vs manifest ${manifest.version}`);
    for (const field of ["description"]) if (entry[field] !== manifest[field]) fail(`catalog ${field} differs from the manifest`);
    for (const lang of ["en", "zh-CN"]) if (entry.description_i18n?.[lang] !== manifest.description_i18n[lang]) fail(`catalog description_i18n.${lang} differs from the manifest`);
    for (const field of ["displayName", "displayName_i18n", "description_i18n", "category", "keywords"]) if (!entry[field]) fail(`catalog entry has no ${field}`);
  }
  console.log(`market ${market.name}: ${market.plugins.length} entries`);
}

console.log(`files ${files.length} | skills ${skills.length} | scripts ${files.filter((f) => f.endsWith(".mjs")).length} | fixtures ${files.filter((f) => f.includes(`${join("test", "fixtures")}`)).length}`);
if (problems.length) {
  for (const problem of problems) console.log("PROBLEM", problem);
  process.exit(1);
}
console.log("release check: ok");
