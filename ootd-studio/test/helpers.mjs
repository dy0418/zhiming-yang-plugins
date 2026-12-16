// Shared helpers for the test suite: fixtures, synthetic pictures, a scratch workspace
// and a CLI runner. Every temporary directory is removed when the test process exits.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { LABEL_MASK_ASSET } from "../skills/ootd-studio/scripts/lib/assets.mjs";
import { encodePng, loadLabelMask } from "../skills/ootd-studio/scripts/lib/image.mjs";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const SKILL = join(ROOT, "skills", "ootd-studio");
export const SCRIPTS = join(SKILL, "scripts");
export const CLI = join(SCRIPTS, "ootd.mjs");
export const FIXTURES = join(ROOT, "test", "fixtures");
export const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:TC260="http://www.tc260.org.cn/ns/AIGC/1.0/" TC260:AIGC="{&quot;Label&quot;:&quot;1&quot;,&quot;ContentProducer&quot;:&quot;TESTPRODUCER00000&quot;,&quot;ProduceID&quot;:&quot;00000000-0000-0000-0000-000000000000&quot;}"/></rdf:RDF></x:xmpmeta>';

const run = promisify(execFile);
const created = [];
process.on("exit", () => {
  for (const dir of created) if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

export const fixture = (name) => readFileSync(join(FIXTURES, name));
export const fixtureIndex = () => JSON.parse(fixture("index.json"));

export function tempDir(label) {
  const dir = mkdtempSync(join(tmpdir(), `ootd-test-${label}-`));
  created.push(dir);
  return dir;
}

// A picture with a smooth diagonal gradient: bright enough for the exposure check and
// varied enough for the deviation check. `label` draws the generator's visible mark
// where the real one sits; `xmp` adds the metadata label.
export function synthetic(width, height, { label = true, xmp = true, flat = null, shift = 0 } = {}) {
  const rgb = new Uint8ClampedArray(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const v = flat === null ? Math.min(250, 30 + shift + (170 * (x + y)) / (width + height - 2)) : flat;
      rgb[i] = v;
      rgb[i + 1] = v * 0.92;
      rgb[i + 2] = v * 0.8;
    }
  }
  if (label) drawLabel(rgb, width, height);
  return encodePng(rgb, width, height, { xmp: xmp ? XMP : null });
}

// The glyph mask drawn in the given ink, with a dark halo unless asked otherwise, 0.8
// times the size measured on a 1776-px-wide picture, at the same distance from the
// bottom-right corner.
export function drawLabel(rgb, width, height, { scale = 0.8, ink = 250, halo = true } = {}) {
  const mask = loadLabelMask(LABEL_MASK_ASSET);
  const ax = width - Math.round(mask.right * scale) - Math.round(mask.width * scale);
  const ay = height - Math.round(mask.bottom * scale) - Math.round(mask.height * scale);
  const inside = (x, y) => {
    const gx = Math.floor((x - ax) / scale), gy = Math.floor((y - ay) / scale);
    if (gx < 0 || gy < 0 || gx >= mask.width || gy >= mask.height) return false;
    return mask.on(gx, gy);
  };
  const near = (x, y) => {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (inside(x + dx, y + dy)) return true;
    return false;
  };
  const blend = (x, y, r, g, b, a) => {
    const i = (y * width + x) * 3;
    rgb[i] = rgb[i] * (1 - a) + r * a;
    rgb[i + 1] = rgb[i + 1] * (1 - a) + g * a;
    rgb[i + 2] = rgb[i + 2] * (1 - a) + b * a;
  };
  for (let y = Math.max(0, ay - 3); y < Math.min(height, ay + mask.height * scale + 3); y++) {
    for (let x = Math.max(0, ax - 3); x < Math.min(width, ax + mask.width * scale + 3); x++) {
      if (inside(x, y)) blend(x, y, ink, ink, ink, 1);
      else if (halo && near(x, y)) blend(x, y, 30, 30, 30, 0.85);
    }
  }
  return { x: ax, y: ay };
}

// Runs the CLI in `cwd` with the workspace variable set. Resolves with exit code, JSON
// output and stderr; a non-zero exit is not an error here because gates use exit code 3.
export async function cli(cwd, args, { env = {} } = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, ...env }, maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, json: safeJson(stdout), stdout, stderr };
  } catch (error) {
    return { code: error.code, json: safeJson(error.stdout), stdout: error.stdout || "", stderr: error.stderr || "" };
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const write = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

export const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

export const SIZE = {
  cover: [2016, 864],
  square: [960, 960],
  hero: [960, 1280],
  walk: [960, 1280],
  half: [960, 1280],
  detail: [960, 960],
};

// One labelled picture per shot kind of the standard plan, written into `dir`.
export function writeShots(dir, { label = true, xmp = true } = {}) {
  for (const [id, [w, h]] of Object.entries(SIZE)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.png`), synthetic(w, h, { label, xmp }));
  }
}
