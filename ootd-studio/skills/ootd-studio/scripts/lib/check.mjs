// Deterministic image checks run on every generated file before a human-style review.
// They verify the file is usable (format, size, aspect, exposure) and that the
// AI labels are intact: the metadata label in the file and the visible watermark.
// What they deliberately do not do: judge skin exposure or sharpness. Measured on real
// generator output, a skin-colour ratio flagged 52–74 % of fully dressed pictures and
// an 8-bit Laplacian score could not separate blur from quantisation, so neither ships.
import { readFileSync } from "node:fs";
import { LABEL_MASK_ASSET } from "./assets.mjs";
import { decodeImage, exposure, imageInfo, implicitLabel, loadLabelMask, visibleLabel } from "./image.mjs";
import { RATIOS } from "./shots.mjs";
import { sha256 } from "./store.mjs";

export const LIMITS = {
  minBytes: 10240,
  minShortSide: 900,
  minCoverWidth: 1800,
  ratioTolerance: 0.025,
  exposure: { meanMin: 35, meanMax: 215, stdMin: 20 },
};
const MASK = loadLabelMask(LABEL_MASK_ASSET);

// `shot` is one entry of shots.json (id, ratio).
export function checkImage(file, shot) {
  const checks = [];
  const out = { file, shotId: shot.id, ratio: shot.ratio };
  const add = (id, status, detail) => checks.push({ id, status, detail });
  const finish = () => {
    out.checks = checks;
    out.status = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "pass";
    return out;
  };
  let buf;
  try {
    buf = readFileSync(file);
  } catch {
    add("exists", "fail", "文件不存在或无法读取");
    return finish();
  }
  out.bytes = buf.length;
  out.sha256 = sha256(buf);
  add("exists", buf.length >= LIMITS.minBytes ? "pass" : "fail", `${buf.length} 字节`);
  let info;
  try {
    info = imageInfo(buf);
  } catch (error) {
    add("format", "fail", error.message);
    return finish();
  }
  Object.assign(out, { format: info.format, width: info.width, height: info.height });
  if (!["jpeg", "png"].includes(info.format)) {
    add("format", "fail", `不支持的图片格式 ${info.format}（需要 JPEG 或 PNG）`);
    return finish();
  }
  add("format", "pass", info.format === "jpeg" ? "JPEG" : "PNG");
  if (!RATIOS[shot.ratio]) {
    add("ratio", "fail", `计划里的画幅 ${shot.ratio} 无法识别`);
    return finish();
  }
  const expected = RATIOS[shot.ratio];
  const drift = Math.abs(info.width / info.height / expected - 1);
  add("ratio", drift <= LIMITS.ratioTolerance ? "pass" : "fail", `${info.width}×${info.height}，计划 ${shot.ratio}，偏差 ${(drift * 100).toFixed(1)}%`);
  const sizeOk = shot.ratio === "21:9" ? info.width >= LIMITS.minCoverWidth : Math.min(info.width, info.height) >= LIMITS.minShortSide;
  add("resolution", sizeOk ? "pass" : "fail", `${info.width}×${info.height}，${shot.ratio === "21:9" ? `宽度需不小于 ${LIMITS.minCoverWidth}` : `短边需不小于 ${LIMITS.minShortSide}`} px`);

  const meta = implicitLabel(buf);
  out.implicitLabel = meta;
  add("implicit-label", meta.present ? "pass" : "warn", meta.present ? `元数据里有 AI 生成标识（${meta.scheme}）` : "元数据里没有 AI 生成标识，发布时必须在后台声明 AI 生成");

  let img = null;
  try {
    img = decodeImage(buf);
    add("decode", "pass", "像素完整解码");
  } catch (error) {
    const soft = ["progressive", "process", "precision", "depth", "interlaced", "colortype", "undecodable"].includes(error.code);
    add("decode", soft ? "warn" : "fail", `无法解码像素：${error.message}`);
  }
  if (!img) {
    add("explicit-label", "warn", "像素不可读，请目检右下角的 AI 生成标识");
    if (!meta.present) add("unlabelled", "fail", "既没有元数据标识也无法确认可见标识，这张图不能使用");
    return finish();
  }
  const ex = exposure(img);
  out.exposure = ex;
  add("exposure", ex.mean >= LIMITS.exposure.meanMin && ex.mean <= LIMITS.exposure.meanMax && ex.std >= LIMITS.exposure.stdMin ? "pass" : "fail", `平均亮度 ${ex.mean}，明暗对比 ${ex.std}`);
  const vis = visibleLabel(img, MASK);
  out.visibleLabel = vis;
  add("explicit-label", vis.found ? "pass" : "warn", vis.found ? `右下角可见 AI 标识（匹配得分 ${vis.score}）` : `未确认右下角的可见标识（匹配得分 ${vis.score}），请目检`);
  if (!meta.present && !vis.found) add("unlabelled", "fail", "既没有元数据标识也没有可见标识，这张图不能使用");
  return finish();
}

// A shot may go into the finished issue only when the checks did not fail and a
// visual review passed.
export const isApproved = (entry) => Boolean(entry) && entry.dropped !== true && ["pass", "warn"].includes(entry.check?.status) && entry.review?.verdict === "pass";
