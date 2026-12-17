# wechat-article-studio

One-stop content creation for WeChat Official Accounts (公众号): research with 10w+ (100k-read) title samples, title scoring, drafting, rewriting, audit, paste-ready formatting and cover rendering.

## What it does

The plugin is one skill, `wechat-article-studio`, backed by zero-dependency Node scripts:

| Step | Script | Output |
|---|---|---|
| Research | `gzh.mjs corpus stats / add / add-file` | Profile of viral titles in the niche, from `<workspace>/gzh/corpus.jsonl` |
| Titles | `gzh.mjs titles` | Ranked candidates with a 0–100 heuristic index, matched formulas, risks, and a data correction when the corpus has at least 20 viral and 20 non-viral samples in the niche |
| Article | — | `article.md` written from one of eight structure archetypes |
| Rewrite | `gzh.mjs audit --against <source>` | Overlap ratio with the source and shared runs of 10+ characters |
| Audit | `gzh.mjs audit` | Banned-word hits, metric checks, unsourced factual claims, exit code 3 when a revision is required |
| Formatting | `gzh.mjs format` | `article.html` with inline styles only, images embedded as data URIs |
| Cover | `gzh.mjs cover build` | 900×383 or 900×900 PNGs in seven layouts, with shrink, overflow, safe-zone and contrast checks |

## Layout

```text
.cursor-plugin/plugin.json
skills/wechat-article-studio/
  SKILL.md                 orchestration
  references/              01-research … 07-publish, cli
  assets/                  library.json, lexicon.json, themes.json, covers.json, cover.css, fit.js
  scripts/gzh.mjs          command entry
  scripts/lib/             cli, text, markdown, features, corpus, score, audit, format, browser, cover
test/                      node:test suites, an end-to-end smoke test and fixtures
```

## Requirements

- Node.js 18 or later for the scripts (the test suite needs 22 or later, it uses `zlib.crc32` to build fixture images).
- Chrome, Edge or Chromium on the machine for cover rendering. Set `GZH_BROWSER` or pass `--browser` if it is not in a standard location.

## Tests

```shell
node test/summary.mjs     # unit tests, prints failures only
node test/smoke.mjs       # end-to-end run in a temporary workspace
```

## Disclosure

- **Network access**: none from the scripts. The skill instructs the agent to use the host's web search tools to find published 10w+ title roundups.
- **Dependencies**: none. No npm packages are installed or bundled.
- **File writes**: `<workspace>/gzh/` (one directory per article plus the shared `corpus.jsonl`), and a temporary browser profile under the system temp directory that is removed after each render.
- **Command execution**: `node scripts/gzh.mjs <command>` and, for covers, the installed Chromium-based browser in headless mode.
- **Hooks and MCP servers**: none.
- **Side effects**: records are appended to `gzh/corpus.jsonl` only when a `corpus add` or `corpus add-file` command is run. Nothing is published, uploaded or sent anywhere.
- **Data sources**: the built-in title library cites the public sources it was derived from, with dates, in `assets/library.json`. The scoring weights are heuristics, not statistics, and the skill says so.
