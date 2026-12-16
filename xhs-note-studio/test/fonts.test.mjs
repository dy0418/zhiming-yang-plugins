// 字体工具（fonts.py）的测试。需要本机能跑 zcode-python，找不到就跳过。在插件目录下运行：
//   node --test "test/*.test.mjs"
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = fileURLToPath(new URL("../skills/xhs-note/scripts/", import.meta.url));
const PY = process.env.XHS_PYTHON || "zcode-python";
const probe = spawnSync(PY, ["-c", "print(1)"], { encoding: "utf8" });
const SKIP = probe.error ? "这台机器上找不到 " + PY + "（可以用环境变量 XHS_PYTHON 指定 Python）" : false;

const temps = [];
after(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "xhs-fonts-test-")); temps.push(d); return d; };
const py = (args, env = {}) => spawnSync(PY, [join(SCRIPTS, "fonts.py"), ...args], { encoding: "utf8", env: { ...process.env, ...env } });
const json = (r) => JSON.parse(r.stdout);
/** 一份够大的假字体文件：只有文件头是真的。 */
const fakeFont = (magic, bytes) => Buffer.concat([Buffer.from(magic), Buffer.alloc(bytes, 0)]);
const runPy = (args, env = {}) => spawnSync(PY, args, { encoding: "utf8", env: { ...process.env, ...env } });

test("list：空目录里三款字体都是没装", { skip: SKIP }, () => {
  const r = py(["list", "--dir", tmp()]);
  assert.equal(r.status, 0, r.stderr);
  const out = json(r);
  assert.deepEqual(out.installed, []);
  assert.deepEqual(out.missing.sort(), ["smiley", "wenkai", "xiaolai"]);
  assert.equal(out.fonts.length, 3);
  for (const f of out.fonts) {
    for (const key of ["id", "name", "family", "role", "license", "installed"]) assert.ok(f[key] !== undefined, "缺 " + key);
    assert.equal(f.license, "OFL-1.1");
    assert.equal(f.installed, false);
  }
});

test("字体目录可以用 --dir 或环境变量指定", { skip: SKIP }, () => {
  const dir = tmp();
  assert.equal(json(py(["list", "--dir", dir])).dir, dir);
  assert.equal(json(py(["list"], { XHS_NOTE_FONT_DIR: dir })).dir, dir);
  // 环境变量优先于“工作区/xhs-notes/_fonts”
  const other = tmp();
  assert.equal(json(py(["list"], { XHS_NOTE_FONT_DIR: other, CLAUDE_PROJECT_DIR: dir })).dir, other);
});

test("装没装看三样：文件在、够大、文件头是字体", { skip: SKIP }, () => {
  const dir = tmp();
  const font = join(dir, "LXGWWenKai-Regular.ttf");
  writeFileSync(font, Buffer.alloc(1000, 1));                       // 太小
  assert.deepEqual(json(py(["list", "--dir", dir])).installed, []);
  writeFileSync(font, fakeFont([0x00, 0x01, 0x00, 0x00], 2000));    // 文件头对但不够大
  assert.deepEqual(json(py(["list", "--dir", dir])).installed, []);
  writeFileSync(font, Buffer.concat([Buffer.from("<html>not a font</html>"), Buffer.alloc(21_000_000, 0x20)]));   // 够大但不是字体
  assert.deepEqual(json(py(["list", "--dir", dir])).installed, []);
  writeFileSync(font, fakeFont([0x00, 0x01, 0x00, 0x00], 21_000_000));
  assert.deepEqual(json(py(["list", "--dir", dir])).installed, ["wenkai"]);
  // 另外两款的文件头也认：OpenType 和 WOFF2
  writeFileSync(join(dir, "Xiaolai-Regular.ttf"), fakeFont("OTTO", 19_000_000));
  writeFileSync(join(dir, "SmileySans-Oblique.ttf"), fakeFont("wOF2", 1_100_000));
  assert.deepEqual(json(py(["list", "--dir", dir])).installed.sort(), ["smiley", "wenkai", "xiaolai"]);
});

test("--only 里写了不认识的字体名，报参数错误；--help 列得出用法", { skip: SKIP }, () => {
  const r = py(["install", "--only", "bogus", "--dir", tmp()]);
  assert.equal(r.status, 2);
  assert.ok(json(r).error.includes("bogus"));
  const h = py(["--help"]);
  assert.equal(h.status, 0);
  for (const word of ["list", "install", "--dir", "--only"]) assert.ok(h.stdout.includes(word), "帮助里缺 " + word);
});

test("font_css 给已装的字体生成 @font-face，并报出没装的", { skip: SKIP }, () => {
  const dir = tmp();
  writeFileSync(join(dir, "SmileySans-Oblique.ttf"), fakeFont("wOF2", 1_100_000));
  const code = [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('fonts', sys.argv[1])",
    "m = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(m)",
    "css, missing = m.font_css(sys.argv[2])",
    "print(json.dumps({'css': css, 'missing': missing}))",
  ].join("\n");
  const r = runPy(["-c", code, join(SCRIPTS, "fonts.py"), dir]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.missing, ["wenkai", "xiaolai"]);
  assert.equal(out.css.split("\n").length, 1);
  assert.ok(out.css.includes("font-family:'XHS Display'"));
  assert.ok(out.css.includes("SmileySans-Oblique.ttf"), "地址指向字体文件");
  assert.ok(out.css.startsWith("@font-face{"));
});

test("渲染器按文件路径加载 fonts.py：隔离模式（-I）下也读得到已装的字体", { skip: SKIP }, () => {
  const dir = tmp();
  writeFileSync(join(dir, "SmileySans-Oblique.ttf"), fakeFont("wOF2", 1_100_000));
  const code = [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('render', sys.argv[1])",
    "m = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(m)",
    "css, missing = m.load_fonts()",
    "print(json.dumps({'css': css, 'missing': missing}))",
  ].join("\n");
  const r = runPy(["-I", "-c", code, join(SCRIPTS, "render.py")], { XHS_NOTE_FONT_DIR: dir });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.missing, ["wenkai", "xiaolai"]);
  assert.ok(out.css.includes("XHS Display"));
});

test("渲染器找不到 fonts.py 时当作没装字体，不报错", { skip: SKIP }, () => {
  const code = [
    "import importlib.util, json, os, sys, tempfile",
    "tmp = tempfile.mkdtemp()",
    "os.mkdir(os.path.join(tmp, 'scripts'))",
    "src = open(sys.argv[1], encoding='utf-8').read().replace('HERE = Path(__file__).resolve().parent', 'HERE = Path(' + repr(os.path.join(tmp, 'scripts')) + ')')",
    "target = os.path.join(tmp, 'render.py')",
    "open(target, 'w', encoding='utf-8').write(src)",
    "spec = importlib.util.spec_from_file_location('render', target)",
    "m = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(m)",
    "print(json.dumps(m.load_fonts()))",
  ].join("\n");
  const r = runPy(["-I", "-c", code, join(SCRIPTS, "render.py")]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ["", ["smiley", "wenkai", "xiaolai"]]);
});

test("字体定义里每款都有下载地址、最小字节数、许可证和来源", { skip: SKIP }, () => {
  const code = [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('fonts', sys.argv[1])",
    "m = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(m)",
    "print(json.dumps(m.FONTS))",
  ].join("\n");
  const r = runPy(["-c", code, join(SCRIPTS, "fonts.py")]);
  assert.equal(r.status, 0, r.stderr);
  const fonts = JSON.parse(r.stdout);
  assert.deepEqual(fonts.map((f) => f.id), ["wenkai", "xiaolai", "smiley"]);
  for (const f of fonts) {
    for (const key of ["id", "family", "name", "role", "file", "url", "min_bytes", "license", "source"]) assert.ok(f[key], f.id + " 缺 " + key);
    assert.ok(f.url.startsWith("https://"), f.id + " 的下载地址要用 https");
    assert.equal(f.license, "OFL-1.1");
    assert.ok(f.min_bytes > 0);
    assert.match(f.file, /\.(ttf|otf)$/);
  }
  assert.equal(new Set(fonts.map((f) => f.family)).size, 3, "三款字体的 family 不能重名");
  assert.ok(fonts.find((f) => f.id === "smiley").member, "得意黑是压缩包发布，要写明取哪个文件");
});
