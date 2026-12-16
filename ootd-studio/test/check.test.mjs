// The deterministic image check: what passes, what only warns and what is refused.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIMITS, checkImage, isApproved } from "../skills/ootd-studio/scripts/lib/check.mjs";
import { encodePng } from "../skills/ootd-studio/scripts/lib/image.mjs";
import { SIZE, XMP, fixture, synthetic, tempDir } from "./helpers.mjs";

const statusOf = (result, id) => result.checks.find((c) => c.id === id)?.status;
const write = (dir, name, buf) => {
  const file = join(dir, name);
  writeFileSync(file, buf);
  return file;
};

test("a labelled picture of the planned shape passes every check", () => {
  const dir = tempDir("check-pass");
  const file = write(dir, "hero.png", synthetic(960, 1280));
  const result = checkImage(file, { id: "hero", ratio: "3:4" });
  assert.equal(result.status, "pass");
  assert.deepEqual(result.checks.map((c) => c.id), ["exists", "format", "ratio", "resolution", "implicit-label", "decode", "exposure", "explicit-label"]);
  assert.ok(result.checks.every((c) => c.status === "pass"), JSON.stringify(result.checks));
  assert.deepEqual([result.format, result.width, result.height, result.shotId, result.ratio], ["png", 960, 1280, "hero", "3:4"]);
  assert.equal(result.implicitLabel.scheme, "TC260:AIGC");
  assert.equal(result.implicitLabel.producer, "TESTPRODUCER00000");
  assert.equal(result.visibleLabel.found, true);
  assert.equal(result.sha256.length, 64);
  assert.equal(checkImage(file, { id: "hero", ratio: "3:4" }).sha256, result.sha256);
});

test("each planned ratio needs its own shape and enough pixels", () => {
  const dir = tempDir("check-shape");
  const cover = checkImage(write(dir, "cover.png", synthetic(2016, 864)), { id: "cover", ratio: "21:9" });
  assert.equal(cover.status, "pass");
  assert.equal(statusOf(cover, "ratio"), "pass");
  assert.equal(checkImage(write(dir, "square.png", synthetic(960, 960)), { id: "square", ratio: "1:1" }).status, "pass");
  const wrong = checkImage(write(dir, "hero-as-cover.png", synthetic(960, 1280)), { id: "cover", ratio: "21:9" });
  assert.equal(wrong.status, "fail");
  assert.equal(statusOf(wrong, "ratio"), "fail");
  assert.match(wrong.checks.find((c) => c.id === "ratio").detail, /21:9/);
  const small = checkImage(write(dir, "small.png", synthetic(400, 533)), { id: "hero", ratio: "3:4" });
  assert.equal(small.status, "fail");
  assert.equal(statusOf(small, "resolution"), "fail");
  const narrowCover = checkImage(write(dir, "narrow.png", synthetic(1500, 643)), { id: "cover", ratio: "21:9" });
  assert.equal(statusOf(narrowCover, "resolution"), "fail", `a cover needs ${LIMITS.minCoverWidth} px`);
  assert.equal(checkImage(write(dir, "edge.png", synthetic(LIMITS.minShortSide, 1200)), { id: "hero", ratio: "3:4" }).status, "pass");
});

test("a picture without any AI label cannot be used", () => {
  const dir = tempDir("check-label");
  const bare = checkImage(write(dir, "bare.png", synthetic(960, 1280, { label: false, xmp: false })), { id: "hero", ratio: "3:4" });
  assert.equal(bare.status, "fail");
  assert.equal(statusOf(bare, "unlabelled"), "fail");
  assert.equal(statusOf(bare, "implicit-label"), "warn");
  assert.equal(statusOf(bare, "explicit-label"), "warn");
});

test("one label missing is a warning, because the other still marks the picture", () => {
  const dir = tempDir("check-half");
  const noMeta = checkImage(write(dir, "no-meta.png", synthetic(960, 1280, { xmp: false })), { id: "hero", ratio: "3:4" });
  assert.equal(noMeta.status, "warn");
  assert.equal(statusOf(noMeta, "implicit-label"), "warn");
  assert.equal(statusOf(noMeta, "explicit-label"), "pass");
  const noMark = checkImage(write(dir, "no-mark.png", synthetic(960, 1280, { label: false })), { id: "hero", ratio: "3:4" });
  assert.equal(noMark.status, "warn");
  assert.equal(statusOf(noMark, "implicit-label"), "pass");
  assert.equal(statusOf(noMark, "explicit-label"), "warn");
  assert.match(noMark.checks.find((c) => c.id === "explicit-label").detail, /目检/);
});

test("blank, missing and unreadable files are refused", () => {
  const dir = tempDir("check-bad");
  assert.equal(checkImage(join(dir, "nope.png"), { id: "hero", ratio: "3:4" }).status, "fail");
  assert.equal(checkImage(write(dir, "empty.png", Buffer.alloc(0)), { id: "hero", ratio: "3:4" }).status, "fail");
  assert.equal(statusOf(checkImage(write(dir, "empty.png", Buffer.alloc(0)), { id: "hero", ratio: "3:4" }), "exists"), "fail");
  assert.equal(statusOf(checkImage(write(dir, "junk.png", Buffer.from("hello")), { id: "hero", ratio: "3:4" }), "format"), "fail");
  const flat = checkImage(write(dir, "flat.png", synthetic(960, 1280, { flat: 120 })), { id: "hero", ratio: "3:4" });
  assert.equal(flat.status, "fail");
  assert.equal(statusOf(flat, "exposure"), "fail");
  const dark = checkImage(write(dir, "dark.png", synthetic(960, 1280, { flat: 12 })), { id: "hero", ratio: "3:4" });
  assert.equal(statusOf(dark, "exposure"), "fail");
  const white = checkImage(write(dir, "white.png", synthetic(960, 1280, { flat: 250 })), { id: "hero", ratio: "3:4" });
  assert.equal(statusOf(white, "exposure"), "fail");
});

// Four-row stripes of two greys: a known mean ((a + b) / 2 x 0.93 after the colour conversion)
// and enough deviation, so the exposure thresholds can be approached from both sides.
function striped(w, h, a, b) {
  const rgb = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = Math.floor(y / 4) % 2 ? b : a;
    const i = (y * w + x) * 3;
    rgb[i] = v; rgb[i + 1] = v * 0.92; rgb[i + 2] = v * 0.8;
  }
  return encodePng(rgb, w, h, { xmp: XMP });
}

test("exposure limits sit exactly where LIMITS says", () => {
  const dir = tempDir("check-exposure");
  const exposureOf = (a, b) => {
    const result = checkImage(write(dir, `s-${a}-${b}.png`, striped(320, 480, a, b)), { id: "hero", ratio: "3:4" });
    return { status: statusOf(result, "exposure"), mean: result.exposure.mean, std: result.exposure.std };
  };
  assert.equal(LIMITS.exposure.meanMin, 35);
  assert.equal(LIMITS.exposure.meanMax, 215);
  assert.equal(LIMITS.exposure.stdMin, 20);
  const lowOk = exposureOf(0, 76);
  assert.ok(lowOk.mean >= 35 && lowOk.mean < 36, `mean ${lowOk.mean}`);
  assert.equal(lowOk.status, "pass");
  const lowFail = exposureOf(0, 73);
  assert.ok(lowFail.mean < 35 && lowFail.mean > 33, `mean ${lowFail.mean}`);
  assert.equal(lowFail.status, "fail");
  const highOk = exposureOf(209, 252);
  assert.ok(highOk.mean <= 215 && highOk.mean > 213, `mean ${highOk.mean}`);
  assert.equal(highOk.status, "pass");
  const highFail = exposureOf(213, 255);
  assert.ok(highFail.mean > 215, `mean ${highFail.mean}`);
  assert.equal(highFail.status, "fail");
  assert.ok(exposureOf(100, 100).std < 1, "equal stripes give no deviation");
  assert.equal(exposureOf(100, 100).status, "fail");
});

test("the aspect tolerance is 2.5 percent", () => {
  const dir = tempDir("check-tolerance");
  assert.equal(LIMITS.ratioTolerance, 0.025);
  const edge = checkImage(write(dir, "edge.png", synthetic(2016, 886)), { id: "cover", ratio: "21:9" });
  assert.equal(statusOf(edge, "ratio"), "pass", "2.48 % off is accepted");
  const over = checkImage(write(dir, "over.png", synthetic(2016, 892)), { id: "cover", ratio: "21:9" });
  assert.equal(statusOf(over, "ratio"), "fail", "3.14 % off is refused");
});

test("real JPEG files from another encoder go through the same checks", () => {
  const dir = tempDir("check-jpeg");
  const jpeg = write(dir, "pillow.jpg", fixture("rgb444.jpg"));
  const result = checkImage(jpeg, { id: "hero", ratio: "3:4" });
  assert.equal(result.format, "jpeg");
  assert.equal(statusOf(result, "decode"), "pass");
  assert.equal(statusOf(result, "resolution"), "fail");
  assert.equal(statusOf(result, "unlabelled"), "fail");
  const progressive = checkImage(write(dir, "p.jpg", fixture("progressive.jpg")), { id: "hero", ratio: "3:4" });
  assert.equal(statusOf(progressive, "decode"), "warn", "a valid but unsupported coding is not called corrupt");
  assert.equal(progressive.status, "fail");
  const cut = checkImage(write(dir, "cut.jpg", fixture("truncated.jpg")), { id: "hero", ratio: "3:4" });
  assert.equal(statusOf(cut, "decode"), "fail");
  const interlaced = Buffer.from(fixture("rgba.png"));
  interlaced[28] = 1;
  assert.equal(statusOf(checkImage(write(dir, "i.png", interlaced), { id: "square", ratio: "1:1" }), "decode"), "warn");
});

test("an unknown planned ratio is refused rather than guessed", () => {
  const dir = tempDir("check-ratio");
  const result = checkImage(write(dir, "x.png", synthetic(64, 64)), { id: "hero", ratio: "7:3" });
  assert.equal(result.status, "fail");
  assert.equal(statusOf(result, "ratio"), "fail");
});

test("a shot counts as approved only with a non-failing check and a passed review", () => {
  assert.equal(isApproved(null), false);
  assert.equal(isApproved({}), false);
  assert.equal(isApproved({ check: { status: "pass" }, review: { verdict: "pass" } }), true);
  assert.equal(isApproved({ check: { status: "warn" }, review: { verdict: "pass" } }), true);
  assert.equal(isApproved({ check: { status: "fail" }, review: { verdict: "pass" } }), false);
  assert.equal(isApproved({ check: { status: "pass" }, review: { verdict: "fail" } }), false);
  assert.equal(isApproved({ check: { status: "pass" }, review: { verdict: "pass" }, dropped: true }), false);
  assert.equal(isApproved({ check: { status: "pass" } }), false, "a new check clears the earlier review");
});

test("the standard plan's picture sizes satisfy the resolution floor", () => {
  for (const [id, [w, h]] of Object.entries(SIZE)) {
    const ratio = id === "cover" ? "21:9" : ["square", "detail"].includes(id) ? "1:1" : "3:4";
    assert.equal(checkImage(write(tempDir("check-plan"), `${id}.png`, synthetic(w, h)), { id, ratio }).status, "pass", id);
  }
});
