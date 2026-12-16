// The manuals are executable: every command written in them runs here, in order, in a
// scratch workspace, and must exit 0. The manuals are also compared with the code: command
// names, flags, reason codes, shot sets and referenced files have to agree.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, synthetic, tempDir } from "./helpers.mjs";

const SKILL = join(import.meta.dirname, "..", "skills", "ootd-studio");
const read = (file) => readFileSync(join(SKILL, file), "utf8");
const COMMAND_LINE = /^node "<技能目录>\/scripts\/ootd\.mjs" (.+)$/;
const TITLE = "节日约会不用愁：酒红针织连衣裙配黑色长大衣，三种颜色就够";
const SUMMARY = "酒红色高领针织连衣裙、黑色长款大衣、黑色长筒靴，三种颜色、三件单品，就是一套从节日市集穿到新年聚餐都合适的造型。讲讲直筒版型为什么好穿、敞开穿的大衣怎样拉出纵向线条，以及同色鞋包的取舍。";
const SIZE = { cover: [2016, 864], square: [960, 960], hero: [960, 1280], walk: [960, 1280], half: [960, 1280], back: [960, 1280], sit: [960, 1280], detail: [960, 960] };
const LONG = "节日前后的邀请总是突然多起来：下班后的聚餐、周末的市集、家里的团圆饭。与其每次临时翻衣柜，不如备一套随手就能穿的造型：酒红色高领粗针织连衣裙，外搭黑色长款羊毛大衣，脚上一双黑色皮质长筒靴，手里一只黑色小手包。三种颜色、三件主体单品，从傍晚的市集走到室内的饭桌都不违和。粗针织自带体积感，直筒的廓形让它垂顺地落下去，不贴身也不蓬起，穿着时活动很自如。高领把颈部收住，冬天不戴围巾也暖和。裙长落在小腿中部，配长筒靴时只在膝下露出一点，既不笨重，也不会显得单薄。走动时大衣下摆随着步伐摆动，照片里也比静止站立更有精神。手包选小号的，夹在腋下或握在手里，不抢造型的重点。";

// Splits a command line the way a shell would for the simple shapes used in the manuals.
function tokenize(line) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (const m of line.matchAll(re)) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

test("every command written in the manuals runs and exits 0", async (t) => {
  const files = ["SKILL.md", "references/scripts-guide.md", "references/persona.md", "references/copywriting.md", "references/shot-design.md"];
  for (const file of files) {
    await t.test(file, async () => {
      const ws = tempDir("docs");
      const ref = join(ws, "ref.png");
      writeFileSync(ref, synthetic(960, 1280));
      const state = { issueId: null, dir: null, shots: [], checks: {}, seeded: false };
      const seed = async () => {
        if (state.seeded) return;
        state.seeded = true;
        for (const args of [["persona", "init"], ["persona", "set-reference", ref, "--invocation", "258265585362989056"], ["pick", "--date", "2026-12-15"], ["shots", "--set", "standard"]]) {
          const r = await cli(ws, args);
          assert.equal(r.code, 0, `seed ${args.join(" ")}: ${r.stdout}`);
          if (args[0] === "pick") { state.issueId = r.json.issueId; state.dir = r.json.dir; }
          if (args[0] === "shots") state.shots = r.json.shots;
        }
      };
      const rawFile = (id) => {
        state.checks[id] = (state.checks[id] || 0) + 1;
        const n = state.checks[id];
        const [w, h] = SIZE[id];
        mkdirSync(join(state.dir, "raw"), { recursive: true });
        writeFileSync(join(state.dir, "raw", `${id}-${n}.png`), synthetic(w, h, { shift: n * 9 }));
        return join(state.dir, "raw", `${id}-${n}.png`);
      };
      const draft = () => {
        const file = join(ws, "draft.md");
        writeFileSync(file, `{{图:cover|节日市集里的造型}}\n\n${LONG}\n\n{{图:hero}}\n\n${LONG.slice(0, 220)}\n`);
        return file;
      };
      const approve = async (id) => {
        assert.equal((await cli(ws, ["check", id, rawFile(id)])).code, 0, `top-up check ${id}`);
        assert.equal((await cli(ws, ["review", id, "--verdict", "pass", "--note", "测试：通过"])).code, 0, `top-up review ${id}`);
      };
      const needsState = /<(图片文件|编号|提示词|改好的提示词|正文草稿)>/;
      let ran = 0;
      const skipped = [];
      const lines = read(file).split(/\r?\n/);
      for (const line of lines) {
        const m = COMMAND_LINE.exec(line.trim());
        if (!m) continue;
        const original = m[1];
        let command = original.split("\\|").join("|").split("<镜头>").join("hero");
        const shotId = /^check ([a-z]+) /.exec(command)?.[1] || /^review ([a-z]+) /.exec(command)?.[1] || null;
        if (needsState.test(command) && !state.shots.length) await seed();
        if (/^status\b|^finish\b/.test(command)) for (const shot of state.shots) if (shot.id !== shotId) await approve(shot.id);
        const values = {
          "<技能目录>": SKILL,
          "<参考图文件>": ref,
          "<照片>": ref,
          "<invocation_id>": "258265585362989056",
          "<图片文件>": shotId ? rawFile(shotId) : null,
          "<镜头>": "hero",
          "<原因代码>": "coverage",
          "<说明>": "测试：目检说明",
          "<标题>": TITLE,
          "<摘要>": SUMMARY,
          "<正文草稿>": state.dir ? draft() : null,
          "<备选标题1>": "冬天约会穿什么：直筒针织裙加长大衣，保暖又体面",
          "<备选标题2>": "一条酒红针织裙，从平安夜穿到春节聚餐",
          "<编号>": state.issueId,
          "<提示词>": state.shots.find((s) => s.id === "hero")?.prompt ?? null,
          "<改好的提示词>": state.shots.find((s) => s.id === "hero")?.prompt ?? null,
        };
        for (const [name, value] of Object.entries(values)) if (value) command = command.split(name).join(value);
        const left = /<[^>]+>/.exec(command);
        if (left) { skipped.push(`${left[0]} in: ${original}`); continue; }
        const r = await cli(ws, tokenize(command));
        assert.equal(r.code, 0, `${original}\n  -> exit ${r.code}\n  ${r.stdout.slice(0, 600)}`);
        ran++;
        if (/^pick\b/.test(command)) { state.issueId = r.json.issueId; state.dir = r.json.dir; state.checks = {}; }
        if (/^shots\b/.test(command)) state.shots = r.json.shots;
      }
      assert.ok(ran >= 1, `${file} documents at least one command`);
      assert.deepEqual(skipped, [], `unresolved placeholders in ${file}`);
    });
  }
});

test("the manuals agree with the code", async () => {
  const skill = read("SKILL.md");
  const guide = read("references/scripts-guide.md");
  const checklist = read("references/review-checklist.md");
  const references = readdirSync(join(SKILL, "references")).filter((f) => f.endsWith(".md")).sort();
  for (const name of references) assert.ok(skill.includes(`references/${name}`), `SKILL.md links references/${name}`);
  for (const m of skill.matchAll(/`(references\/[^`]+\.md)`/g)) assert.ok(existsSync(join(SKILL, m[1])), `SKILL.md links to a missing file ${m[1]}`);

  const help = (await cli(tempDir("docs-help"), ["help"])).stdout;
  const commands = [...help.matchAll(/^([a-z]+)\n  /gm)].map((m) => m[1]);
  for (const name of commands) assert.ok(guide.includes(name), `scripts-guide documents the command ${name}`);
  const flags = [...new Set([...help.matchAll(/^ {4}--([a-z-]+)/gm)].map((m) => m[1]))];
  const written = `${skill}\n${guide}`;
  for (const flag of flags) assert.ok(written.includes(`--${flag}`), `the manuals mention --${flag}`);

  const { REINFORCEMENTS, SHOT_SETS } = await import("../skills/ootd-studio/scripts/lib/shots.mjs");
  const documentedCodes = [...checklist.matchAll(/^\| `([a-z]+)` \|/gm)].map((m) => m[1]).sort();
  assert.deepEqual(documentedCodes, Object.keys(REINFORCEMENTS).sort(), "the checklist explains every reason code and no unknown one");
  for (const m of skill.matchAll(/原因代码用 `([a-z]+)`/g)) assert.ok(m[1] in REINFORCEMENTS, `SKILL.md names an unknown reason ${m[1]}`);
  for (const m of skill.matchAll(/\| `([a-z]+)`（默认） \|/g)) assert.ok(m[1] in SHOT_SETS);
  for (const [name, kinds] of Object.entries(SHOT_SETS)) assert.ok(skill.includes(`| \`${name}\``), `SKILL.md lists the ${name} set`);
  assert.match(skill, /\| `standard`（默认） \| [^|]+ \| 6 \|/);
  assert.match(skill, /\| `lite` \| [^|]+ \| 4 \|/);
  assert.match(skill, /\| `mini` \| [^|]+ \| 3 \|/);
});

test("text hygiene: no invisible characters, no draft markers, no stray code words", () => {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const textFiles = walk(SKILL).filter((f) => /\.(md|mjs|json)$/.test(f));
  const root = join(SKILL, "..", "..");
  for (const f of [...textFiles, join(root, "README.md"), join(root, "README_CN.md"), join(root, "devcheck.mjs")]) {
    if (!existsSync(f)) continue;
    const text = readFileSync(f, "utf8");
    assert.ok(!/[\u200B-\u200F\u2060\u00AD\uFEFF]/.test(text), `${f} has an invisible character`);
    assert.ok(!text.includes("TO" + "DO") && !text.includes("FIX" + "ME"), `${f} has a marker word`);
    assert.ok(!/PLACEHOLDER/.test(text), `${f} has PLACEHOLDER`);
  }
  // A Latin word wedged between Chinese characters is usually a slip of the pen.
  const allowed = new Set(["ootd-studio", "generate_image", "reference_image", "output_path", "reference_image", "prompt", "shots", "JSON", "Node", "Markdown", "raw", "images", "preview", "brief", "plan", "issue", "persona", "history", "jsonl", "article", "compliance-report", "publish-checklist", "shots.json", "true", "false", "lite", "standard", "mini", "check", "review", "pick", "guard", "finish", "status", "published", "set-reference", "init", "show", "note", "verdict", "reasons", "fix", "warnings", "errors", "next", "usage", "gate", "problems", "checks", "id", "AI", "OOTD"]);
  for (const f of textFiles.filter((x) => x.endsWith(".md"))) {
    for (const m of readFileSync(f, "utf8").matchAll(/[\u4e00-\u9fff]([A-Za-z]{3,})[\u4e00-\u9fff]/g)) {
      assert.ok(allowed.has(m[1]), `${f}: Latin word "${m[1]}" inside Chinese text`);
    }
  }
});
