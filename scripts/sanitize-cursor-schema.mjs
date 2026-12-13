#!/usr/bin/env node
/**
 * Align marketplace + plugin manifests with Cursor official JSON schemas
 * (cursor/plugins/schemas/*.schema.json).
 */
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  statSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MARKETPLACE_PATH = join(ROOT, ".cursor-plugin", "marketplace.json");

const PLUGIN_JSON_KEYS = new Set([
  "name",
  "displayName",
  "description",
  "version",
  "minClientVersions",
  "author",
  "publisher",
  "homepage",
  "repository",
  "license",
  "logo",
  "keywords",
  "category",
  "tags",
  "commands",
  "agents",
  "skills",
  "rules",
  "hooks",
  "variables",
  "mcpServers",
]);

const ENTRY_KEYS = new Set(["name", "source", "description", "minClientVersions"]);

function readJson(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

function writeJson(p, data) {
  writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function pick(obj, allowed) {
  const out = {};
  for (const k of Object.keys(obj)) {
    if (allowed.has(k)) out[k] = obj[k];
  }
  return out;
}

function sanitizeAuthor(author) {
  if (!author || typeof author !== "object") return { name: "Jimmy" };
  const out = { name: author.name || "Jimmy" };
  const email = author.email;
  if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !email.endsWith(".local")) {
    out.email = email;
  }
  return out;
}

function sanitizeVariables(variables) {
  if (!variables || variables.type !== "object") return variables;
  const props = variables.properties || {};
  const cleanProps = {};
  for (const [key, spec] of Object.entries(props)) {
    const p = { type: spec.type === "boolean" ? "boolean" : "string" };
    if (spec.default !== undefined && spec.default !== "") p.default = spec.default;
    if (spec.title) p.title = spec.title;
    if (spec.description) p.description = spec.description;
    cleanProps[key] = p;
  }
  return { type: "object", properties: cleanProps };
}

function hasAnySkill(pluginName) {
  const skillsRoot = join(ROOT, pluginName, "skills");
  if (!existsSync(skillsRoot)) return false;
  for (const d of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (d.isDirectory() && existsSync(join(skillsRoot, d.name, "SKILL.md"))) {
      return true;
    }
  }
  return existsSync(join(ROOT, pluginName, "SKILL.md"));
}

function ensureSkill(pluginName, description) {
  if (hasAnySkill(pluginName)) return false;
  const skillDir = join(ROOT, pluginName, "skills", pluginName);
  const skillPath = join(skillDir, "SKILL.md");
  mkdirSync(skillDir, { recursive: true });
  const desc =
    typeof description === "string" && description.length > 0
      ? description.replace(/\s+/g, " ").trim().slice(0, 500)
      : pluginName;
  const body = `---
name: ${pluginName}
description: "${desc.replace(/"/g, '\\"')}"
---

# ${pluginName}

请按插件 README 与 \`skills/${pluginName}/\` 下的脚本与工作流执行任务。
`;
  writeFileSync(skillPath, body, "utf8");
  return true;
}

const marketplace = readJson(MARKETPLACE_PATH);

if (marketplace.owner) {
  marketplace.owner = sanitizeAuthor(marketplace.owner);
  if (!marketplace.owner.email) {
    marketplace.owner.email = "dy0418@gitee.com";
  }
}

const newEntries = [];
let skillsCreated = 0;
let pluginsSanitized = 0;

for (const entry of marketplace.plugins) {
  const desc =
    entry.description ||
    entry.description_i18n?.["zh-CN"] ||
    entry.displayName ||
    entry.name;
  const cleanEntry = pick(
    { name: entry.name, source: entry.source, description: desc },
    ENTRY_KEYS,
  );
  if (!cleanEntry.description) cleanEntry.description = entry.name;
  newEntries.push(cleanEntry);

  const pluginDir = join(ROOT, entry.source);
  const manifestPath = join(pluginDir, ".cursor-plugin", "plugin.json");
  if (!existsSync(manifestPath)) continue;

  const raw = readJson(manifestPath);
  const merged = {
    ...raw,
    displayName: raw.displayName || entry.displayName || entry.displayName_i18n?.["zh-CN"],
  };
  const clean = pick(merged, PLUGIN_JSON_KEYS);
  if (clean.author) clean.author = sanitizeAuthor(clean.author);
  if (clean.variables) clean.variables = sanitizeVariables(clean.variables);
  if (!clean.description) {
    clean.description = desc;
  }
  writeJson(manifestPath, clean);
  pluginsSanitized += 1;

  if (ensureSkill(entry.name, clean.description)) skillsCreated += 1;
}

marketplace.plugins = newEntries;
writeJson(MARKETPLACE_PATH, marketplace);

console.log(
  JSON.stringify(
    {
      pluginsSanitized,
      marketplaceEntries: newEntries.length,
      skillsCreated,
    },
    null,
    2,
  ),
);