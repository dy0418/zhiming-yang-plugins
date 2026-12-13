#!/usr/bin/env node
/**
 * One-shot migration: ZCode plugin layout → Cursor plugin marketplace layout.
 * Run from marketplace root after copying from imooc_agent/plugins.
 */
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  statSync,
  existsSync,
  unlinkSync,
  rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function userConfigKeyToVar(key) {
  return key.replace(/-/g, "_").toUpperCase();
}

function userConfigToVariables(userConfig) {
  if (!userConfig || typeof userConfig !== "object") return undefined;
  const properties = {};
  for (const [key, spec] of Object.entries(userConfig)) {
    const varName = userConfigKeyToVar(key);
    const prop = {
      type: spec.type === "boolean" ? "boolean" : "string",
      title: spec.title || varName,
      description: spec.description || "",
    };
    if (spec.default !== undefined && spec.default !== "") {
      prop.default = spec.default;
    }
    properties[varName] = prop;
  }
  return { type: "object", properties };
}

function transformPluginManifest(zcode) {
  const allowed = new Set([
    "name", "displayName", "description", "version", "author", "license",
    "keywords", "category", "skills", "mcpServers",
  ]);
  const out = {};
  for (const k of allowed) {
    if (zcode[k] !== undefined) out[k] = zcode[k];
  }
  if (zcode.userConfig) {
    const variables = userConfigToVariables(zcode.userConfig);
    if (variables) out.variables = variables;
  }
  if (out.author) {
    out.author = { name: out.author.name || "Jimmy" };
  }
  return out;
}

function transformMcpText(text) {
  return text
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", "${CURSOR_PLUGIN_ROOT}")
    .replaceAll("${ZCODE_PLUGIN_ROOT}", "${CURSOR_PLUGIN_ROOT}")
    .replaceAll("${CLAUDE_PROJECT_DIR}", "${workspaceFolder}")
    .replaceAll("${CLAUDE_PLUGIN_DATA}", "${CURSOR_PLUGIN_ROOT}/.plugin-data")
    .replaceAll("${PLUGIN_DATA}", "${CURSOR_PLUGIN_ROOT}/.plugin-data")
    .replace(/\$\{user_config\.([a-zA-Z0-9_]+)\}/g, (_, key) => `\${${userConfigKeyToVar(key)}}`);
}

function walkFiles(dir, pred, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "node_modules" || name === ".git") continue;
      walkFiles(p, pred, out);
    } else if (pred(p, name)) out.push(p);
  }
  return out;
}

function normalizeSource(source) {
  if (typeof source !== "string") return source;
  return source.replace(/^\.\//, "");
}

function listPluginDirs() {
  const dirs = [];
  for (const name of readdirSync(ROOT)) {
    const p = join(ROOT, name);
    if (!statSync(p).isDirectory()) continue;
    if (name === ".cursor-plugin" || name === "scripts") continue;
    dirs.push(name);
  }
  return dirs.sort();
}

function manifestFromMarketplaceEntry(entry) {
  return {
    name: entry.name,
    version: entry.version || "0.1.0",
    description:
      entry.description ||
      entry.description_i18n?.["zh-CN"] ||
      entry.displayName ||
      entry.name,
    author: { name: "Jimmy" },
    license: "MIT",
    keywords: entry.keywords || [],
    skills: "./skills",
  };
}

// --- marketplace ---
const legacyMarketplacePath = join(ROOT, "marketplace.json");
const marketplace = existsSync(legacyMarketplacePath)
  ? readJson(legacyMarketplacePath)
  : { name: "zhiming.yang-plugins", description: "zhiming.yang的插件", plugins: [] };

const listed = new Map();
for (const entry of marketplace.plugins) {
  listed.set(entry.name, { ...entry, source: normalizeSource(entry.source) });
}

for (const dirName of listPluginDirs()) {
  if (listed.has(dirName)) continue;
  const zcodePath = join(ROOT, dirName, ".zcode-plugin", "plugin.json");
  if (!existsSync(zcodePath)) continue;
  const m = readJson(zcodePath);
  listed.set(dirName, {
    name: dirName,
    source: dirName,
    version: m.version || "0.1.0",
    description: m.description,
    keywords: m.keywords,
  });
}

const cursorMarketplace = {
  name: marketplace.name,
  owner: { name: "Jimmy", email: "dy0418@gitee.com" },
  metadata: {
    description: marketplace.description || "zhiming.yang 的 Cursor 插件市场（由 ZCode 市场迁移）",
    version: "1.0.0",
  },
  plugins: [],
};

if (existsSync(legacyMarketplacePath)) {
  unlinkSync(legacyMarketplacePath);
}

// --- per-plugin manifests ---
let pluginCount = 0;
for (const dirName of listPluginDirs()) {
  const zcodePath = join(ROOT, dirName, ".zcode-plugin", "plugin.json");
  const cursorDir = join(ROOT, dirName, ".cursor-plugin");
  let manifest;
  if (existsSync(zcodePath)) {
    manifest = transformPluginManifest(readJson(zcodePath));
  } else if (listed.has(dirName)) {
    manifest = manifestFromMarketplaceEntry(listed.get(dirName));
  } else {
    continue;
  }
  writeJson(join(cursorDir, "plugin.json"), manifest);
  pluginCount += 1;
  if (existsSync(zcodePath)) {
    rmSync(dirname(zcodePath), { recursive: true, force: true });
  }
}

// --- MCP configs ---
const mcpFiles = walkFiles(ROOT, (p, name) => name === ".mcp.json" || name === "mcp.json");
let mcpCount = 0;
for (const file of mcpFiles) {
  const next = transformMcpText(readFileSync(file, "utf8"));
  if (next !== readFileSync(file, "utf8")) mcpCount += 1;
  writeFileSync(file, next, "utf8");
}

// Minimal marketplace entries (Cursor schema: name, source, description only)
cursorMarketplace.plugins = [...listed.values()]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((entry) => ({
    name: entry.name,
    source: normalizeSource(entry.source),
    description:
      entry.description ||
      entry.description_i18n?.["zh-CN"] ||
      entry.displayName ||
      entry.name,
  }));

writeJson(join(ROOT, ".cursor-plugin", "marketplace.json"), cursorMarketplace);

console.log(
  JSON.stringify(
    {
      marketplace: cursorMarketplace.name,
      plugins: pluginCount,
      marketplaceEntries: cursorMarketplace.plugins.length,
      mcpFilesTouched: mcpCount,
      root: ROOT,
      next: "node scripts/sanitize-cursor-schema.mjs",
    },
    null,
    2,
  ),
);