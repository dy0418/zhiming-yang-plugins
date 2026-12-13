// 自测：状态工具 ip.mjs 与方案 PPT 生成器 build-deck.mjs。不需要联网，也不需要密钥。
// 运行：npm test（即 node --test "test/*.test.mjs"）
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const IP = resolve(here, "../skills/ip-studio/scripts/ip.mjs");
const DECK = resolve(here, "../skills/ip-studio/scripts/build-deck.mjs");
const EXAMPLE = resolve(here, "../skills/ip-studio/references/deck-example.json");

// 每个阶段标记完成必须有的文件，与 references/project-layout.md 的表格一一对应。
const REQUIRED = {
  foundation: ["01-foundation/profile.md", "01-foundation/research.md"],
  positioning: ["02-positioning/positioning.md"],
  persona: ["03-persona/persona.md", "03-persona/account-setup.md"],
  "content-plan": ["04-content-plan/content-pillars.md", "04-content-plan/topic-bank.md", "04-content-plan/calendar.md"],
  production: ["05-production/2026-12-13-first/script.md", "05-production/2026-12-13-first/caption.md"],
  distribution: ["06-distribution/distribution-plan.md"],
  monetization: ["07-monetization/monetization.md"],
  review: ["08-review/metrics.md"],
  plan: ["09-plan/ip-plan.md", "09-plan/ip-plan.pptx"],
};
const STAGE_DIRS = ["01-foundation", "02-positioning", "03-persona", "04-content-plan", "05-production", "06-distribution", "07-monetization", "08-review", "09-plan"];

function run(script, args, cwd) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "ip-studio-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function touch(root, files) {
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "# 测试用占位内容\n", "utf8");
  }
}
const state = (projectDir) => JSON.parse(readFileSync(join(projectDir, "project.json"), "utf8"));
const ip = (args, cwd) => run(IP, args, cwd);
function newProject(t) {
  const ws = tempDir(t);
  const dir = join(ws, "ip-studio", "demo-ip");
  const result = ip(["init", dir, "--name", "测试 IP"], ws);
  assert.equal(result.code, 0, result.out);
  return { ws, dir };
}

// ---------- ip.mjs：init ----------

test("init 建出九个阶段目录和 project.json", (t) => {
  const { dir } = newProject(t);
  const data = state(dir);
  assert.equal(data.name, "测试 IP");
  assert.equal(data.type, "personal");
  assert.deepEqual(data.basics.platforms, ["douyin", "xhs", "channels"]);
  assert.deepEqual(Object.keys(data.stages).sort(), Object.keys(REQUIRED).sort());
  for (const entry of Object.values(data.stages)) assert.equal(entry.status, "todo");
  for (const name of STAGE_DIRS) assert.ok(existsSync(join(dir, name)), `缺目录 ${name}`);
});

test("init 的平台可以指定，名字缺省时用目录名", (t) => {
  const ws = tempDir(t);
  const dir = join(ws, "ip-studio", "second-ip");
  const result = ip(["init", dir, "--platforms", "xhs,douyin"], ws);
  assert.equal(result.code, 0, result.out);
  assert.equal(state(dir).name, "second-ip");
  assert.deepEqual(state(dir).basics.platforms, ["xhs", "douyin"]);
});

test("init 拒绝已存在的项目、非 ASCII 目录名和不支持的平台", (t) => {
  const { ws, dir } = newProject(t);
  const again = ip(["init", dir], ws);
  assert.equal(again.code, 1);
  assert.match(again.out, /项目已存在/);

  const chinese = ip(["init", join(ws, "ip-studio", "中文项目")], ws);
  assert.equal(chinese.code, 1);
  assert.match(chinese.out, /只能用小写字母/);

  const platform = ip(["init", join(ws, "ip-studio", "third-ip"), "--platforms", "tiktok"], ws);
  assert.equal(platform.code, 1);
  assert.match(platform.out, /不支持的平台/);
  assert.equal(existsSync(join(ws, "ip-studio", "third-ip", "project.json")), false);
});

// ---------- ip.mjs：done ----------

test("done 在缺产物时拒绝，状态保持待办", (t) => {
  const { ws, dir } = newProject(t);
  const result = ip(["done", dir, "foundation"], ws);
  assert.equal(result.code, 1);
  assert.match(result.out, /缺少必需产物/);
  assert.match(result.out, /01-foundation\/profile\.md/);
  assert.match(result.out, /01-foundation\/research\.md/);
  assert.equal(state(dir).stages.foundation.status, "todo");
});

test("done 在产物齐全后标记完成，并给出下一步", (t) => {
  const { ws, dir } = newProject(t);
  touch(dir, REQUIRED.foundation);
  const result = ip(["done", dir, "foundation", "--note", "档案经本人确认"], ws);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /已完成：01 建档与调研/);
  assert.match(result.out, /下一步：02 定位/);
  const entry = state(dir).stages.foundation;
  assert.equal(entry.status, "done");
  assert.match(entry.completedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(entry.note, "档案经本人确认");
});

test("done 在前置阶段未完成时给出提醒", (t) => {
  const { ws, dir } = newProject(t);
  touch(dir, REQUIRED.positioning);
  const result = ip(["done", dir, "positioning"], ws);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /前置阶段「01 建档与调研」还没有完成/);
});

test("production 至少要一条内容同时有脚本和文案", (t) => {
  const { ws, dir } = newProject(t);
  const piece = join(dir, "05-production", "2026-12-13-first");
  assert.equal(ip(["done", dir, "production"], ws).code, 1);
  mkdirSync(piece, { recursive: true });
  writeFileSync(join(piece, "script.md"), "# 脚本\n", "utf8");
  const half = ip(["done", dir, "production"], ws);
  assert.equal(half.code, 1);
  assert.match(half.out, /script\.md 和 caption\.md/);
  writeFileSync(join(piece, "caption.md"), "# 文案\n", "utf8");
  assert.equal(ip(["done", dir, "production"], ws).code, 0);
});

test("review 认 metrics.md，也认带日期的复盘文件", (t) => {
  const a = newProject(t);
  touch(a.dir, REQUIRED.review);
  assert.equal(ip(["done", a.dir, "review"], a.ws).code, 0);

  const b = newProject(t);
  mkdirSync(join(b.dir, "08-review"), { recursive: true });
  writeFileSync(join(b.dir, "08-review", "2026-12-20-review.md"), "# 复盘\n", "utf8");
  const result = ip(["done", b.dir, "review"], b.ws);
  assert.equal(result.code, 0, result.out);
  const status = ip(["status", b.dir], b.ws);
  assert.match(status.out, /复盘（08-review）：2026-12-20-review\.md/);
});

test("plan 可以带原因跳过缺失的产物，缺的记进状态", (t) => {
  const { ws, dir } = newProject(t);
  touch(dir, ["09-plan/ip-plan.md"]);
  const refused = ip(["done", dir, "plan"], ws);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /ip-plan\.pptx/);

  const allowed = ip(["done", dir, "plan", "--allow-missing", "--note", "环境里没有 pptxgenjs"], ws);
  assert.equal(allowed.code, 0, allowed.out);
  const entry = state(dir).stages.plan;
  assert.equal(entry.status, "done");
  assert.deepEqual(entry.missing, ["09-plan/ip-plan.pptx"]);
  assert.equal(entry.note, "环境里没有 pptxgenjs");
  const status = ip(["status", dir], ws);
  assert.match(status.out, /\[!\] 09 方案汇总/);
  assert.match(status.out, /产物不全：09-plan\/ip-plan\.pptx/);
});

test("全部完成后 status 报告九个阶段全部完成", (t) => {
  const { ws, dir } = newProject(t);
  for (const [id, files] of Object.entries(REQUIRED)) {
    touch(dir, files);
    const result = ip(["done", dir, id], ws);
    assert.equal(result.code, 0, `${id}：${result.out}`);
  }
  const status = ip(["status", dir], ws);
  assert.equal((status.out.match(/^\[x\] 0\d /gm) || []).length, 9);
  assert.match(status.out, /九个阶段全部完成/);
  assert.doesNotMatch(status.out, /下一步/);
});

// ---------- ip.mjs：reopen ----------

test("reopen 把阶段改回待办，之后的已完成阶段变成需重做", (t) => {
  const { ws, dir } = newProject(t);
  touch(dir, [...REQUIRED.foundation, ...REQUIRED.positioning, ...REQUIRED.persona]);
  for (const id of ["foundation", "positioning", "persona"]) assert.equal(ip(["done", dir, id], ws).code, 0);
  const result = ip(["reopen", dir, "positioning", "--note", "方向改了"], ws);
  assert.equal(result.code, 0, result.out);
  const stages = state(dir).stages;
  assert.equal(stages.foundation.status, "done");
  assert.equal(stages.positioning.status, "todo");
  assert.equal(stages.positioning.note, "方向改了");
  assert.equal(stages.positioning.completedAt, undefined);
  assert.equal(stages.persona.status, "stale");
  assert.match(stages.persona.wasDoneAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(stages.persona.completedAt, undefined);
  assert.equal(stages["content-plan"].status, "todo");
  assert.match(result.out, /需重做：03 人设与账号/);
  assert.match(result.out, /下一步：02 定位/);

  const status = ip(["status", dir], ws);
  assert.match(status.out, /\[!\] 03 人设与账号\s+需重做（原完成于 \d{4}-\d{2}-\d{2}）/);

  assert.equal(ip(["done", dir, "positioning"], ws).code, 0);
  assert.equal(ip(["done", dir, "persona"], ws).code, 0);
  for (const id of ["positioning", "persona"]) {
    assert.equal(state(dir).stages[id].status, "done");
    assert.equal(state(dir).stages[id].wasDoneAt, undefined);
  }
});

test("重开最后一个阶段不影响任何其他阶段", (t) => {
  const { ws, dir } = newProject(t);
  touch(dir, [...REQUIRED.foundation, ...REQUIRED.plan]);
  for (const id of ["foundation", "plan"]) assert.equal(ip(["done", dir, id], ws).code, 0);
  const result = ip(["reopen", dir, "plan"], ws);
  assert.equal(result.code, 0);
  assert.doesNotMatch(result.out, /需重做/);
  assert.equal(state(dir).stages.foundation.status, "done");
});

// ---------- ip.mjs：status、decide、ask ----------

test("status 列出工作区里的项目，忽略不是项目的目录", (t) => {
  const ws = tempDir(t);
  const empty = ip(["status"], ws);
  assert.equal(empty.code, 0);
  assert.match(empty.out, /没有找到 IP 项目/);
  assert.match(empty.out, /新建：node ip\.mjs init/);

  mkdirSync(join(ws, "ip-studio", "not-a-project"), { recursive: true });
  const dir = join(ws, "ip-studio", "demo-ip");
  assert.equal(ip(["init", dir, "--name", "测试 IP"], ws).code, 0);
  const list = ip(["status"], ws);
  assert.match(list.out, /项目：测试 IP（demo-ip）/);
  assert.doesNotMatch(list.out, /not-a-project/);

  const one = ip(["status", dir], ws);
  assert.match(one.out, /项目：测试 IP/);
  assert.match(one.out, /\[ \] 01 建档与调研\s+待办/);
  assert.match(one.out, /下一步：01 建档与调研/);
});

test("status 显示基本信息、进行中阶段缺的产物、内容目录和素材数量", (t) => {
  const { ws, dir } = newProject(t);
  const data = state(dir);
  Object.assign(data.basics, { niche: "求职辅导", goal: "变现", onCamera: "yes", hoursPerWeek: 10, budget: "2000 元以内" });
  data.stages.positioning.status = "doing";
  writeFileSync(join(dir, "project.json"), JSON.stringify(data), "utf8");
  const piece = join(dir, "05-production", "2026-12-13-first");
  mkdirSync(join(piece, "assets"), { recursive: true });
  writeFileSync(join(piece, "script.md"), "# 脚本\n", "utf8");
  writeFileSync(join(piece, "assets", "cover-01.png"), "x", "utf8");
  writeFileSync(join(piece, "assets", "voice-01.mp3"), "x", "utf8");

  const result = ip(["status", dir], ws);
  assert.match(result.out, /赛道：求职辅导/);
  assert.match(result.out, /目标：变现/);
  assert.match(result.out, /平台：抖音、小红书、视频号/);
  assert.match(result.out, /出镜：真人出镜/);
  assert.match(result.out, /每周 10 小时/);
  assert.match(result.out, /预算：2000 元以内/);
  assert.match(result.out, /\[~\] 02 定位\s+进行中　缺：02-positioning\/positioning\.md/);
  assert.match(result.out, /2026-12-13-first\s+script\.md\s+素材 2 个/);
});

test("decide 和 ask 写入决策与待确认事项", (t) => {
  const { ws, dir } = newProject(t);
  const decide = ip(["decide", dir, "positioning", "选定专业型方向", "案例足够支撑"], ws);
  assert.equal(decide.code, 0, decide.out);
  const ask = ip(["ask", dir, "foundation", "每周能稳定投入几小时"], ws);
  assert.equal(ask.code, 0, ask.out);
  const answer = ip(["ask", dir, "foundation", "是否愿意真人出镜", "愿意"], ws);
  assert.equal(answer.code, 0, answer.out);

  const data = state(dir);
  assert.deepEqual(Object.keys(data.decisions[0]).sort(), ["date", "decision", "stage", "why"]);
  assert.equal(data.decisions[0].decision, "选定专业型方向");
  assert.equal(data.decisions[0].why, "案例足够支撑");
  assert.equal(data.decisions[0].stage, "positioning");
  assert.match(data.decisions[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(data.openQuestions[0].question, "每周能稳定投入几小时");
  assert.equal(data.openQuestions[0].answer, "");
  assert.equal(data.openQuestions[1].answer, "愿意");

  const status = ip(["status", dir], ws);
  assert.match(status.out, /positioning：选定专业型方向（案例足够支撑）/);
  assert.match(status.out, /每周能稳定投入几小时（未答复）/);
  assert.match(status.out, /是否愿意真人出镜 → 愿意/);
});

test("缺参数、未知命令和未知阶段 id 以退出码 1 结束", (t) => {
  const { ws, dir } = newProject(t);
  assert.equal(ip(["done", dir], ws).code, 1);
  assert.equal(ip(["done", dir, "no-such-stage"], ws).code, 1);
  assert.equal(ip(["no-such-command"], ws).code, 1);
  assert.equal(ip([], ws).code, 0);
  assert.equal(ip(["status", join(ws, "nowhere")], ws).code, 0);

  const broken = join(ws, "ip-studio", "broken");
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, "project.json"), "{ 不是 JSON", "utf8");
  const result = ip(["status", broken], ws);
  assert.equal(result.code, 1);
  assert.match(result.out, /解析 .* 失败/);
});

test("手工维护过的 project.json 缺字段时也能读", (t) => {
  const ws = tempDir(t);
  const dir = join(ws, "ip-studio", "handmade");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "project.json"), JSON.stringify({ name: "手工项目", stages: { foundation: { status: "done" }, positioning: { status: "乱写的" } } }), "utf8");
  const status = ip(["status", dir], ws);
  assert.equal(status.code, 0, status.out);
  assert.match(status.out, /项目：手工项目/);
  assert.match(status.out, /\[x\] 01 建档与调研\s+已完成/);
  assert.match(status.out, /\[ \] 02 定位\s+待办/);
  touch(dir, REQUIRED.foundation);
  assert.equal(ip(["done", dir, "foundation"], ws).code, 0);
});

// ---------- build-deck.mjs ----------

function zipLib() {
  const require = createRequire(import.meta.url);
  let npmRoot = "";
  try {
    npmRoot = execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {}
  for (const base of [here, npmRoot, `${npmRoot}/pptxgenjs`].filter(Boolean)) {
    try {
      return require(require.resolve("jszip", { paths: [base] }));
    } catch {}
  }
  return null;
}
async function slideNames(file) {
  const JSZip = zipLib();
  const zip = await JSZip.loadAsync(readFileSync(file));
  return Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
}
// named 为真时用 -o 指定输出文件；否则让生成器把 pptx 写在 spec 旁边
function deck(t, json, named = false) {
  const dir = tempDir(t);
  const spec = join(dir, "ip-plan.deck.json");
  writeFileSync(spec, JSON.stringify(json), "utf8");
  const output = named ? join(dir, "named.pptx") : join(dir, "ip-plan.pptx");
  const result = named ? run(DECK, [spec, "-o", output], dir) : run(DECK, [spec], dir);
  return { output, code: result.code, out: result.out };
}
const example = JSON.parse(readFileSync(EXAMPLE, "utf8"));
const minimal = { meta: { name: "最小示例", date: "2026-12-13" }, overview: { items: [{ key: "定位", lead: "一句话", text: "说明" }, { key: "人设", lead: "一句话" }, "只有文字"] } };
const deckAvailable = zipLib() !== null;
const needDeck = (t) => {
  if (!deckAvailable) t.skip("找不到 pptxgenjs 或 jszip");
  return deckAvailable;
};

test("build-deck 用示例数据生成 17 页，不给出放不下的提示", async (t) => {
  if (!needDeck(t)) return;
  const { code, out, output } = deck(t, example, true);
  assert.equal(code, 0, out);
  assert.match(out, /（17 页）/);
  assert.doesNotMatch(out, /提示：/);
  assert.equal(readFileSync(output).subarray(0, 2).toString(), "PK", "输出不是 pptx 的 zip 格式");
  assert.equal((await slideNames(output)).length, 17);
});

test("build-deck 只保留有数据的页面", async (t) => {
  if (!needDeck(t)) return;
  const small = deck(t, minimal);
  assert.equal(small.code, 0, small.out);
  assert.match(small.out, /（2 页）/);
  assert.equal((await slideNames(small.output)).length, 2);

  const partial = deck(t, { ...minimal, positioning: { oneLiner: "我帮谁解决什么" }, assumptions: { items: ["每周十小时"] } });
  assert.equal(partial.code, 0, partial.out);
  assert.match(partial.out, /（4 页）/);
  assert.equal((await slideNames(partial.output)).length, 4);
});

test("build-deck 缺必填字段时以退出码 1 结束", (t) => {
  if (!needDeck(t)) return;
  const noName = deck(t, { meta: { date: "2026-12-13" }, overview: { items: [1, 2, 3] } });
  assert.equal(noName.code, 1);
  assert.match(noName.out, /meta\.name 必填/);

  const noDate = deck(t, { meta: { name: "示例" }, overview: { items: [1, 2, 3] } });
  assert.equal(noDate.code, 1);
  assert.match(noDate.out, /meta\.date 必填/);

  const noOverview = deck(t, { meta: { name: "示例", date: "2026-12-13" } });
  assert.equal(noOverview.code, 1);
  assert.match(noOverview.out, /overview\.items 必填/);
});

test("build-deck 对超出的条数和不合理的占比给出提示", (t) => {
  if (!needDeck(t)) return;
  const { code, out } = deck(t, {
    meta: { name: "示例", date: "2026-12-13" },
    overview: { items: [1, 2, 3, 4, 5, 6].map((n) => ({ lead: `第 ${n} 条` })) },
    pillars: { items: [{ name: "甲", share: 50 }, { name: "乙", share: 30 }] },
    roadmap: { items: Array.from({ length: 10 }, (_, i) => ({ date: `第 ${i + 1} 周`, label: `节点 ${i + 1}` })) },
  });
  assert.equal(code, 0, out);
  assert.match(out, /方案速览有 6 条，只取了前 5 条/);
  assert.match(out, /占比合计是 80，不是 100/);
  assert.match(out, /路线图有 10 个节点，只取了前 8 个/);
});

test("build-deck 不指定输出时写在 spec 旁边", (t) => {
  if (!needDeck(t)) return;
  const { output } = deck(t, example);
  assert.ok(existsSync(output), `没有生成 ${output}`);
});
