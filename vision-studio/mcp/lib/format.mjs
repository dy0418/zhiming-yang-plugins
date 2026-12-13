// 把运行时返回的数据整理成给 Agent 看的文字：先说结论，再给必要的明细，最后是文件位置。
// 大结果只摘录前面一部分，并指出完整结果文件的位置。字段可能缺失（早期结果、可选输出），所以每个值都先判空再用。
import { serverText } from "./text.mjs";

const LIST = { images: 20, detections: 15, chars: 8000, rows: 30 };

const num = (value, digits = 3) => (typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : "—");
const join = (items) => (items?.length ? items.join("、") : "无");
const more = (total, shown) => (total > shown ? `（只列出前 ${shown} 项，共 ${total} 项）` : "");
const box = (values) => `[${(values ?? []).map((v) => Math.round(v)).join(",")}]`;
const optional = (value, render) => (value ? render(value) : null);
/** 文件位置清单：丢掉没有生成的项，避免出现「undefined」。 */
const files = (...lines) => lines.filter(Boolean).join("\n");
const fileLine = (label, path) => (path ? `- ${label}：${path}` : null);
const count = (value) => (typeof value === "number" ? value : 0);

function classLine(classes) {
  return (classes ?? []).slice(0, 12).map((c) => `${c.class_name} ${c.detections} 个 / ${c.images ?? c.frames} 张`).join("，");
}

function cut(text, max = LIST.chars) {
  const chars = Array.from(String(text ?? ""));
  return chars.length > max ? `${chars.slice(0, max).join("")}\n…（已截断，完整内容见文件）` : chars.join("");
}

function notes(items) {
  return (items ?? []).length ? `\n提示：\n${items.map((item) => `- ${item}`).join("\n")}` : "";
}

function pending(job, hint) {
  const percent = job.progress?.percent;
  return [
    `任务还在后台运行：${job.title}（任务 ID ${job.id}）`,
    job.detail ? `当前进度：${job.detail}${percent != null ? `，${percent}%` : ""}` : "正在准备…",
    `用 vision_job(job_id="${job.id}", wait=120) 继续等待结果；${hint ?? "完成前不要重复发起同样的任务。"}`,
  ].join("\n");
}

// ── 目标识别 ──

export function detect(data) {
  if (data.frames) {
    const s = data.summary;
    const lines = [`视频识别完成：处理 ${s.frames_processed} 帧（每秒取 ${s.sampled_fps} 帧，覆盖 ${s.seconds_covered} 秒），平均单帧推理 ${s.avg_inference_ms ?? "—"} ms。`];
    if (s.classes?.length) {
      lines.push(`${s.classes.map((c) => `${c.class_name}：${c.detections} 次${c.frames != null ? `，出现在 ${c.frames} 帧` : ""}${c.unique_tracks != null ? `，去重后 ${c.unique_tracks} 个目标` : ""}`).join("；")}。`);
    } else lines.push("没有检测到目标。");
    return `${lines.join("\n")}\n${files(optional(data.annotated_video, (path) => fileLine("画了框的视频", path)), "- 完整结果：见本次输出目录下的 result.json")}${notes(data.notes)}`;
  }
  const s = data.summary;
  const lines = [`识别完成：${s.images} 张图片，共 ${s.detections} 个目标${s.images_with_detections ? `，其中 ${s.images_with_detections} 张有目标` : ""}${s.avg_inference_ms ? `，平均单张推理 ${s.avg_inference_ms} ms` : ""}。`];
  if (s.classes?.length) lines.push(`${classLine(s.classes)}${more(s.classes.length, 12)}。`);
  else lines.push("没有检测到目标。可以调低 conf（默认 0.25），或确认图里的目标属于这个模型认识的类别。");
  if (s.truncated) lines.push(`只处理了前 ${s.limit} 张（limit 上限）。需要更多就调大 limit 或分批。`);
  const shown = (data.images ?? []).slice(0, LIST.images);
  for (const record of shown) {
    if (!record.detections?.length) {
      lines.push(`- ${record.file}：没有目标`);
      continue;
    }
    lines.push(`- ${record.file}（${record.count} 个）：${record.detections.slice(0, LIST.detections).map((d) => `${d.class_name} ${d.confidence.toFixed(2)} ${box(d.box)}`).join("；")}${more(record.count, LIST.detections)}`);
  }
  if (s.images > shown.length) lines.push(`- …其余 ${s.images - shown.length} 张没有逐张列出，见完整结果。`);
  lines.push(files(optional(data.annotated_dir, (path) => fileLine("标注图目录", path)), optional(data.crops_dir, (path) => fileLine("裁剪的目标小图", path)), fileLine("完整结果", data.result_file)));
  return lines.join("\n") + notes(data.notes);
}

// ── 文字识别 ──

export function ocr(data) {
  const s = data.summary;
  const header = `文字识别完成：${s.items} 项，共 ${s.lines} 行、${s.chars} 字，平均置信度 ${num(s.avg_score)}${s.low_confidence_lines ? `，其中 ${s.low_confidence_lines} 行置信度低于 0.6` : ""}。识别引擎：${s.language}。`;
  if (!s.lines) return `${header}\n没有识别到文字。确认图里有清晰的文字；文字很小时把图片放大 2–3 倍再试，或调低 text_score。`;
  const footer = [optional(data.annotated_dir, (path) => fileLine("带框标注图", path)), fileLine("完整文本", data.all_text_file), s.truncated ? `只处理了前 ${s.truncated} 项（limit 上限）。` : null].filter(Boolean).join("\n");
  return `${header}\n\n${cut(data.text, LIST.chars)}\n\n${footer}${notes(data.notes)}`;
}

// ── 人脸 ──

export function faceDetect(data) {
  const s = data.summary;
  const lines = [`人脸检测完成：${s.images} 张图片，共 ${s.faces} 张人脸${s.images_with_faces ? `，${s.images_with_faces} 张图片里有人脸` : ""}。`];
  if (!s.faces) lines.push("没有检测到人脸。人脸很小、侧脸或遮挡严重时会漏检，可以把 min_score 调低（默认 0.8，调低后误检会增多）。");
  for (const record of (data.images ?? []).slice(0, LIST.images)) {
    lines.push(record.faces?.length ? `- ${record.file}（${record.count} 张）：${record.faces.map((f) => `${box(f.box)} ${f.score.toFixed(2)}`).join("；")}` : `- ${record.file}：没有人脸`);
  }
  lines.push(files(optional(data.annotated_dir, (path) => fileLine("标注图目录", path)), fileLine("完整结果", data.result_file)));
  return lines.join("\n") + notes(data.notes);
}

export function faceEnroll(data) {
  const lines = [`已登记「${data.name}」：使用了 ${data.samples} 张照片的人脸特征（${join(data.used_files)}）。`];
  if (data.skipped?.length) lines.push(`跳过：${data.skipped.map((s) => `${s.file}（${s.reason}）`).join("；")}`);
  lines.push(`人脸库现有 ${count(data.gallery?.length)} 人：${join(data.gallery?.map((g) => g.name))}。`, "人脸库里只存 128 维特征，不存照片；要删除用 forget_face。");
  return lines.join("\n") + notes(data.notes);
}

export function faceRecognize(data) {
  const s = data.summary;
  const known = (s.people ?? []).filter((p) => p.name).length;
  const lines = [`人脸辨识完成：${s.images} 张图片里检测到 ${s.faces} 张人脸，其中 ${s.recognized_faces} 张与人脸库里的 ${known} 人匹配（阈值 ${s.threshold}）。`];
  for (const person of (s.people ?? []).slice(0, LIST.rows)) {
    lines.push(
      person.name
        ? `- ${person.name}：${person.faces} 张人脸，出现在 ${person.images} 张图片里${person.best_similarity != null ? `，最高相似度 ${person.best_similarity.toFixed(2)}` : ""}`
        : `- 未登记的人脸：${person.faces} 张，出现在 ${person.images} 张图片里`,
    );
  }
  const warned = (data.images ?? []).flatMap((r) => (r.faces ?? []).filter((f) => f.warnings?.length).map((f) => `${r.file}：${f.warnings.join("；")}`)).slice(0, 6);
  if (warned.length) lines.push(`需要注意：${warned.join("；")}`);
  lines.push("相似度低于阈值的一律标为未登记，不代表「确定不是某人」：遮挡、角度、模糊都会拉低相似度。");
  lines.push(files(optional(data.annotated_dir, (path) => fileLine("标注图目录", path)), fileLine("完整结果", data.result_file)));
  return lines.join("\n") + notes(data.notes);
}

export function faceVerify(data) {
  const lines = [`比对结果：${data.same_person ? "达到同一人阈值" : "未达到同一人阈值"}。相似度 ${data.similarity.toFixed(3)}（阈值 ${data.threshold}${data.threshold === 0.363 ? "，OpenCV 官方给 SFace 的推荐值" : ""}）。`];
  const warnings = [...(data.warnings ?? []), ...(data.advice ? [data.advice] : [])];
  if (warnings.length) lines.push(`注意：${warnings.join("；")}`);
  lines.push(optional(data.annotated_dir, (path) => fileLine("标注图目录", path)) ?? "", "这个结论只是人脸特征的相似度比对，没有活体检测：照片、屏幕翻拍也会被当成一张人脸。不要单独用它做自动放行或拒绝。");
  return lines.filter(Boolean).join("\n") + notes(data.notes);
}

export function faceForget(data) {
  const left = count(data.gallery?.length);
  return `已从人脸库删除：${join(data.removed)}。${left ? `还剩 ${left} 人：${join(data.gallery.map((g) => g.name))}。` : "人脸库现在是空的。"}`;
}

// ── 数据集 ──

export function dataset(data) {
  const classes = data.classes ?? [];
  const lines = [`数据集已整理${data.ready_for_training ? "，可以开始训练" : "，但还有问题要先处理"}：识别为 ${data.format_detected.toUpperCase()} 格式，${classes.length} 个类别（${join(classes.slice(0, 15))}${classes.length > 15 ? " 等" : ""}）。`];
  const s = data.splits ?? {};
  lines.push(`- 训练集 ${count(s.train?.images)} 张 / ${count(s.train?.instances)} 个目标`, `- 验证集 ${count(s.val?.images)} 张 / ${count(s.val?.instances)} 个目标`);
  if (s.test?.images) lines.push(`- 测试集 ${s.test.images} 张 / ${s.test.instances} 个目标`);
  const perClass = Object.entries(data.per_class ?? {});
  if (perClass.length) lines.push(`各类别图片数：${perClass.slice(0, 15).map(([name, info]) => `${name} ${count(info.train) + count(info.val) + count(info.test)}`).join("、")}${perClass.length > 15 ? ` 等 ${perClass.length} 个类别` : ""}。`);
  if (data.unlabeled_images) lines.push(`有 ${data.unlabeled_images} 张图片没有任何标注（当作背景图处理）。`);
  if (data.errors?.length) {
    const total = data.error_count ?? data.errors.length;
    lines.push(`标注错误（${total} 处，已跳过）：${data.errors.slice(0, 5).join("；")}${total > 5 ? " 等" : ""}`);
  }
  if (data.warnings?.length) lines.push(`需要留意（${data.warnings.length} 条）：${data.warnings.slice(0, 6).join("；")}${data.warnings.length > 6 ? " 等" : ""}`);
  lines.push(files(optional(data.preview, (path) => fileLine("标注预览图（建议先看一眼，确认框的位置和类别对不对）", path)), fileLine("data.yaml", data.data_yaml), fileLine("体检报告", data.report_file)));
  if (data.advice?.length) lines.push(`建议：\n${data.advice.map((item) => `- ${item}`).join("\n")}`);
  if (data.ready_for_training && data.data_yaml) lines.push(`下一步：train_detector(data="${data.data_yaml}", …)。`);
  return lines.join("\n") + notes(data.notes);
}

// ── 训练与评估 ──

function metricLine(m) {
  return m ? `mAP50 ${num(m.map50)}，mAP50-95 ${num(m.map50_95)}，精确率 ${num(m.precision)}，召回率 ${num(m.recall)}` : "评估没有完成";
}

function perClassTable(metrics, limit = 20) {
  if (!metrics?.per_class?.length) return [];
  const rows = metrics.per_class.slice(0, limit).map((c) => `  - ${c.name}：AP50 ${num(c.ap50)}，精确率 ${num(c.precision)}，召回率 ${num(c.recall)}${c.instances != null ? `，验证集 ${c.instances} 个样本` : ""}${c.missed != null ? `，漏检 ${c.missed}` : ""}${c.false_positives != null ? `，误检 ${c.false_positives}` : ""}`);
  if (metrics.per_class.length > limit) rows.push(`  - …共 ${metrics.per_class.length} 个类别`);
  return rows;
}

export function train(data) {
  const minutes = Math.round(count(data.seconds) / 60);
  const lines = [
    `训练完成：${data.epochs_completed}/${data.epochs_requested} 轮${data.stopped_early ? "（提前停止，连续多轮没有提升）" : ""}${data.resumed ? "（含续训前的轮次）" : ""}，设备 ${data.device ?? "—"}，输入尺寸 ${data.imgsz ?? "—"}，用时 ${minutes} 分钟。`,
    `最佳权重（${data.history ? `第 ${data.history.best_epoch} 轮` : "评估最优"}）：${data.weights?.best ?? "—"}`,
    `在验证集上复测最佳权重：${metricLine(data.metrics)}`,
    ...perClassTable(data.metrics),
    files(fileLine("训练目录", data.run_dir), fileLine("训练曲线", data.plots?.["results.png"]), fileLine("混淆矩阵", data.plots?.["confusion_matrix.png"]), fileLine("验证集预测示例", Object.values(data.prediction_samples ?? {})[0]), fileLine("完整结果", data.result_file)),
  ];
  if (data.notes?.length) lines.push(`诊断：\n${data.notes.map((item) => `- ${item}`).join("\n")}`);
  if (data.next_steps?.length) lines.push(`接下来：\n${data.next_steps.map((item) => `- ${item}`).join("\n")}`);
  return lines.join("\n");
}

export function evaluate(data) {
  const lines = [`评估完成：${data.model} 在 ${data.split} 集上 — ${metricLine(data.metrics)}。单张耗时 ${data.metrics?.ms_per_image?.inference ?? "—"} ms（${data.device ?? "—"}）。`, ...perClassTable(data.metrics)];
  lines.push(files(fileLine("混淆矩阵", data.plots?.["confusion_matrix.png"]), fileLine("PR 曲线", data.plots?.["BoxPR_curve.png"]), fileLine("验证集预测示例", Object.values(data.prediction_samples ?? {})[0]), fileLine("完整结果", data.result_file)));
  if (data.notes?.length) lines.push(`结论与建议：\n${data.notes.map((item) => `- ${item}`).join("\n")}`);
  return lines.join("\n");
}

// ── 导出与测速 ──

export function exportModel(data) {
  const info = data.model_info ?? {};
  const v = data.verification;
  const a = data.accuracy;
  const lines = [`导出完成：${data.format}（${data.options?.quantize_label}，${data.target?.split("：")[0]}），用时 ${data.export_seconds ?? "—"} 秒。`];
  lines.push(...(data.outputs ?? []).map((o) => `- ${o.path}（${o.size_mb} MB）${o.note ? ` — ${o.note}` : ""}`));
  if (info.input_shape) lines.push(`模型输入 ${JSON.stringify(info.input_shape)}，输出 ${JSON.stringify(info.output_shape)}。${info.layout_note ?? ""}`);
  if (v) {
    if (v.passed) lines.push(`一致性验证通过：部署包里的推理脚本与 Ultralytics 加载同一导出模型的结果逐框一致。${v.note ?? ""}`.trim());
    else lines.push(`一致性验证没有通过，先不要部署：${serverText(JSON.stringify(v), 500)}`);
  }
  if (a?.map50_delta != null) {
    const dropped = Math.abs(a.map50_delta) > 0.02 || Math.abs(a.map50_95_delta) > 0.02;
    lines.push(
      `精度复测（验证集）：原始权重 mAP50 ${num(a.source.map50)} / mAP50-95 ${num(a.source.map50_95)} → 导出后 ${num(a.exported.map50)} / ${num(a.exported.map50_95)}（变化 ${a.map50_delta >= 0 ? "+" : ""}${num(a.map50_delta)} / ${a.map50_95_delta >= 0 ? "+" : ""}${num(a.map50_95_delta)}）。`,
      dropped ? "精度下降超过 0.02：量化模型建议换更大或更贴近真实场景的校准集后重新导出，并逐类看 AP。" : "精度变化在 0.02 以内，可以接受。",
    );
  } else if (data.options?.quantize_label !== "fp32" && !a) {
    lines.push("这次没有给 data，所以没有做精度复测。量化模型上线前一定要在验证集上复测。");
  }
  if (data.kit_example && data.output_dir) lines.push(`部署包（不依赖 Ultralytics，可直接拷到目标设备）：\n    cd ${data.output_dir}\n    pip install -r requirements.txt\n    ${data.kit_example}`, fileLine("说明文档", data.readme));
  lines.push(...(data.next_steps ?? []).map((item) => `- ${item}`));
  return lines.join("\n") + notes(data.notes);
}

export function benchmark(data) {
  const e = data.end_to_end ?? {};
  const lines = [`测速完成：${data.model}，输入 ${data.imgsz ?? "—"}，batch 1，设备 ${data.device ?? "—"}。`];
  lines.push(`- 端到端（含预处理和 NMS）：平均 ${e.avg_ms ?? "—"} ms，P50 ${e.p50_ms ?? "—"} ms，P95 ${e.p95_ms ?? "—"} ms，约 ${e.fps ?? "—"} 帧/秒${e.breakdown_ms?.inference ? `；其中推理 ${e.breakdown_ms.inference} ms` : ""}`);
  if (data.model_only?.avg_ms) lines.push(`- 纯模型前向（${data.model_only.backend}，不含前后处理）：平均 ${data.model_only.avg_ms} ms，P95 ${data.model_only.p95_ms} ms，约 ${data.model_only.fps} 帧/秒`);
  if (data.machine) lines.push(`测试机器：${data.machine.cpu}，${data.machine.system}，PyTorch ${data.machine.torch_threads} 线程${data.machine.gpu ? `，GPU ${data.machine.gpu.join("、")}` : ""}。`);
  lines.push(...(data.notes ?? []).map((item) => `- ${item}`), files(fileLine("完整结果", data.result_file)));
  return lines.join("\n");
}

// ── 环境 ──

export function setup(data) {
  if (data.already_ready) return `环境已经是就绪状态，不需要安装。\n${data.python}`;
  const cuda = data.torch === "CUDA 版";
  return [
    `环境安装完成：${data.torch ?? "—"} PyTorch${cuda && data.hardware_gpu ? `，显卡 ${data.hardware_gpu.name}（${data.hardware_gpu.memory}）` : ""}。`,
    `CUDA ${data.cuda ? "可用" : "不可用"}${data.cuda ? `：${join(data.gpu)}` : cuda ? "（驱动或 CUDA 版本有问题，训练会退回 CPU）" : "，训练和推理都用 CPU"}。`,
    optional(data.env_dir, (dir) => `独立环境位置：${dir}`),
    `已安装：${Object.entries(data.packages ?? {}).filter(([, version]) => version).map(([name, version]) => `${name} ${version}`).slice(0, 14).join("、")}。`,
  ].filter(Boolean).join("\n");
}

export { pending, notes, files, fileLine, num, optional, LIST };
