"""目标物识别：用预训练或自训的 YOLO 检测模型，对图片、文件夹、视频做检测。"""
from __future__ import annotations

import shutil
import time
from pathlib import Path

from . import env
from .common import UserError, annotate, display_path, imwrite, imread, kind_of, list_files, utc_now

# 预测时绝不传的参数：tile（切块推理）在 8.4.235 的 CPU 路径上会让进程空转不返回；quantize/half 属于导出参数。
DEFAULTS = {"conf": 0.25, "iou": 0.7, "max_det": 300}


def _load(path):
    from ultralytics import YOLO

    try:
        model = YOLO(str(path))
    except UserError:
        raise
    except Exception as error:
        raise UserError(
            f"模型加载失败：{display_path(path)}",
            f"{type(error).__name__}: {str(error)[:300]}。确认它是 Ultralytics 的检测模型（.pt，或由它导出的 ONNX / OpenVINO / TensorRT 等格式）。",
        ) from error
    if model.task not in {"detect", "segment"}:
        raise UserError(f"这个模型是 {model.task} 任务，不是目标检测模型：{display_path(path)}", "目标物识别请用 detect 任务训练出的权重。")
    return model


def _device(value):
    """cpu / cuda / none。要 GPU 而 CUDA 不可用时在这里就拦下。"""
    value = (value or "").strip().lower()
    if not value or value == "auto":
        return None
    if value in {"cpu", "none"}:
        return "cpu"
    if value.startswith("cuda") or value.isdigit():
        info = env.torch_info()
        if not info["cuda"]:
            raise UserError(
                "指定了 GPU（cuda），但当前环境用不了 CUDA。",
                "CPU 上运行请传 device=\"cpu\"；需要 GPU 请用 vision_setup(gpu=true) 安装 CUDA 版 PyTorch（需要 NVIDIA 显卡）。",
            )
        return "0"
    raise UserError(f"device 只支持 cpu、cuda 或 0：{value}")


def _class_ids(model, classes):
    if not classes:
        return None
    names = {int(k): str(v) for k, v in model.names.items()}
    ids = []
    for item in classes:
        if isinstance(item, bool):
            raise UserError("classes 里只能是类别序号（整数）或类别名（字符串）。")
        if isinstance(item, int):
            ids.append(item)
        else:
            wanted = str(item).strip().lower()
            matched = [i for i, name in names.items() if name.lower() == wanted]
            if not matched:
                sample = "、".join(list(names.values())[:30])
                raise UserError(f"模型里没有类别「{str(item)[:40]}」。", f"可用类别：{sample}{'…' if len(names) > 30 else ''}")
            ids.extend(matched)
    bad = sorted({i for i in ids if i not in names})
    if bad:
        raise UserError(f"类别序号 {bad} 超出范围，这个模型共有 {len(names)} 个类别（0–{len(names) - 1}）。")
    return sorted(set(ids))


def _trained_imgsz(model):
    """自训模型优先用它训练时的输入尺寸。"""
    try:
        value = (getattr(model, "ckpt", None) or {}).get("train_args", {}).get("imgsz")
        return int(value) if value else None
    except Exception:
        return None


def _options(args, model):
    imgsz = args.get("imgsz") or _trained_imgsz(model)
    opts = {
        "conf": args.get("conf") if args.get("conf") is not None else DEFAULTS["conf"],
        "iou": args.get("iou") if args.get("iou") is not None else DEFAULTS["iou"],
        "max_det": args.get("max_det") or DEFAULTS["max_det"],
        "classes": _class_ids(model, args.get("classes")),
        "device": _device(args.get("device")),
        "verbose": False,
    }
    if imgsz:
        opts["imgsz"] = int(imgsz)
    return opts


def _records(result, model):
    names = model.names
    boxes = result.boxes
    if boxes is None or len(boxes) == 0:
        return []
    data = boxes.data.detach().cpu().numpy()
    ids = boxes.id.detach().cpu().tolist() if getattr(boxes, "id", None) is not None else [None] * len(data)
    out = []
    for row, track_id in zip(data, ids):
        out.append(
            {
                "class_id": int(row[5]),
                "class_name": str(names.get(int(row[5]), int(row[5]))),
                "confidence": round(float(row[4]), 4),
                "box": [round(float(v), 1) for v in row[:4]],
                **({"track_id": int(track_id)} if track_id is not None else {}),
            }
        )
    return out


def _annotated(img, detections):
    items = [{"box": d["box"], "index": d["class_id"], "label": f"{d['class_name']} {d['confidence']:.2f}"} for d in detections]
    return annotate(img, items)[0]


def _save_crops(img, detections, folder: Path, stem: str):
    import cv2

    for i, det in enumerate(detections):
        x1, y1, x2, y2 = [int(round(v)) for v in det["box"]]
        h, w = img.shape[:2]
        x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
        if x2 - x1 < 2 or y2 - y1 < 2:
            continue
        imwrite(folder / det["class_name"].replace("/", "_") / f"{stem}-{i + 1}.jpg", img[y1:y2, x1:x2])
        _ = cv2


def _summary(images, names_hint=None):
    counts, images_with = {}, {}
    for record in images:
        seen = set()
        for det in record["detections"]:
            name = det["class_name"]
            counts[name] = counts.get(name, 0) + 1
            seen.add(name)
        for name in seen:
            images_with[name] = images_with.get(name, 0) + 1
    classes = [
        {"class_name": name, "detections": counts.get(name, 0), "images": images_with.get(name, 0)} for name in counts
    ]
    classes.sort(key=lambda c: (-c["detections"], c["class_name"]))
    total = sum(counts.values())
    return {
        "images": len(images),
        "images_with_detections": sum(1 for r in images if r["detections"]),
        "detections": total,
        "classes": classes,
    }


def _ascii_tmp_path(path: Path, tmp_dir) -> Path:
    """OpenCV 的视频读写不支持中文路径：原样打不开时，复制到纯 ASCII 的临时路径。"""
    return Path(tmp_dir) / f"source{path.suffix.lower()}"


def _run_images(model, opts, files, out_dir, args, progress, kind_label):
    annotate_on = args.get("annotate", True)
    crops = bool(args.get("save_crops"))
    annotated_dir = Path(out_dir) / "annotated"
    records = []
    inference_ms = []
    started = time.perf_counter()
    for i, path in enumerate(files, 1):
        progress.update(kind_label, f"{i}/{len(files)} {path.name}", i / len(files) * 100)
        img = imread(path)
        result = model.predict(img, **opts)[0]
        detections = _records(result, model)
        speed = {k: round(float(v), 2) for k, v in (result.speed or {}).items()}
        if speed.get("inference"):
            inference_ms.append(speed["inference"])
        record = {"file": display_path(path, args.get("workspace")), "width": img.shape[1], "height": img.shape[0], "detections": detections, "count": len(detections), "ms": speed}
        if annotate_on or crops:
            if detections:
                if annotate_on:
                    imwrite(annotated_dir / f"{path.stem}.jpg", _annotated(img, detections))
                if crops:
                    _save_crops(img, detections, Path(out_dir) / "crops", path.stem)
            elif annotate_on:
                imwrite(annotated_dir / f"{path.stem}.jpg", img)
        records.append(record)
    elapsed = time.perf_counter() - started
    summary = _summary(records)
    summary["seconds"] = round(elapsed, 2)
    summary["avg_inference_ms"] = round(sum(inference_ms) / len(inference_ms), 2) if inference_ms else None
    return {"images": records, "summary": summary, "annotated_dir": display_path(annotated_dir, args.get("workspace")) if annotate_on else None}


def _run_video(model, opts, path: Path, out_dir, args, progress, tmp_dir):
    import cv2

    cap = cv2.VideoCapture(str(path))
    temp_source = None
    if not cap.isOpened() and not str(path).isascii():
        temp_source = _ascii_tmp_path(path, tmp_dir)
        temp_source.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, temp_source)
        cap = cv2.VideoCapture(str(temp_source))
    if not cap.isOpened():
        cap.release()
        raise UserError(f"无法打开视频：{display_path(path, args.get('workspace'))}", "确认文件是完整的 MP4 / AVI / MOV / MKV 等常见格式。")
    try:
        return _video_loop(model, opts, cap, path, out_dir, args, progress, tmp_dir)
    finally:
        cap.release()
        if temp_source and temp_source.exists():
            temp_source.unlink(missing_ok=True)


def _video_loop(model, opts, cap, path: Path, out_dir, args, progress, tmp_dir):
    import cv2

    track = bool(args.get("track"))
    fps = cap.get(cv2.CAP_PROP_FPS)
    fps = fps if fps and fps > 0 else 25.0
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    sample_fps = args.get("sample_fps")
    # 跟踪要逐帧处理，抽样会让轨迹断掉；所以 track 时强制逐帧。
    stride = 1 if track else (max(1, round(fps / float(sample_fps))) if sample_fps else 1)
    max_seconds = args.get("max_seconds")
    budget = int(float(max_seconds) * fps / stride) if max_seconds else None
    frame_limit = min(int(args.get("max_frames") or 10_000), budget if budget is not None else 10_000)
    planned = min(frame_limit, total_frames // stride if total_frames else frame_limit)

    save_video = bool(args.get("save_video"))
    writer = writer_temp = None
    frames, inference_ms = [], []
    tracks = {}
    index = kept = 0
    started = time.perf_counter()
    while kept < frame_limit:
        ok, frame = cap.read()
        if not ok:
            break
        index += 1
        if (index - 1) % stride:
            continue
        kept += 1
        progress.update("识别视频", f"第 {index} 帧（每秒取 {fps / stride:.1f} 帧）", kept / planned * 100 if planned else None)
        if track:
            result = model.track(frame, persist=True, **opts)[0]
        else:
            result = model.predict(frame, **opts)[0]
        detections = _records(result, model)
        if result.speed and result.speed.get("inference"):
            inference_ms.append(result.speed["inference"])
        for det in detections:
            if "track_id" in det:
                tracks.setdefault(det["class_name"], set()).add(det["track_id"])
        if len(frames) < 2000:
            frames.append({"frame": index, "time": round(index / fps, 2), "count": len(detections), "classes": {c: sum(1 for d in detections if d["class_name"] == c) for c in {d["class_name"] for d in detections}}})
        if save_video:
            canvas = _annotated(frame, detections) if detections else frame
            if writer is None:
                size = (canvas.shape[1], canvas.shape[0])
                ext = ".mp4" if path.suffix.lower() in {".mp4", ".m4v", ".mov"} else ".avi"
                writer_temp = Path(tmp_dir) / f"annotated{ext}"
                writer_temp.parent.mkdir(parents=True, exist_ok=True)
                fourcc = cv2.VideoWriter_fourcc(*("mp4v" if ext == ".mp4" else "XVID"))
                writer = cv2.VideoWriter(str(writer_temp), fourcc, fps / stride, size)
                if not writer.isOpened():
                    writer = None
                    save_video = False
            if writer is not None:
                writer.write(canvas)
    elapsed = time.perf_counter() - started
    if writer is not None:
        writer.release()
    video_path = None
    if writer_temp and writer_temp.exists():
        target = Path(out_dir) / f"{path.stem}-annotated{writer_temp.suffix}"
        shutil.move(str(writer_temp), str(target))
        video_path = display_path(target, args.get("workspace"))

    counts = {}
    for record in frames:
        for name, n in record["classes"].items():
            counts[name] = counts.get(name, 0) + n
    summary = {
        "frames_processed": kept,
        "frames_total": total_frames or None,
        "seconds_covered": round(kept * stride / fps, 2),
        "sampled_fps": round(fps / stride, 2),
        "seconds": round(elapsed, 2),
        "avg_inference_ms": round(sum(inference_ms) / len(inference_ms), 2) if inference_ms else None,
        "classes": [
            {"class_name": name, "detections": counts[name], "frames": sum(1 for r in frames if name in r["classes"]), **({"unique_tracks": len(tracks[name])} if name in tracks else {})}
            for name in sorted(counts, key=lambda n: (-counts[n], n))
        ],
        "tracked": track,
        "frame_log_truncated": kept > len(frames),
    }
    _ = cv2
    return {"video": display_path(path, args.get("workspace")), "frames": frames, "summary": summary, "annotated_video": video_path}


def run(args, ctx, progress):
    source = Path(args["source"])
    out_dir = Path(args["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    progress.update("加载模型", display_path(args["model"], args.get("workspace")))
    model = _load(args["model"])
    opts = _options(args, model)
    kind = kind_of(source)
    if kind == "image":
        progress.update("识别图片", source.name, 10)
        data = _run_images(model, opts, [source], out_dir, args, progress, "识别图片")
    elif kind == "dir":
        limit = min(int(args.get("limit") or 500), 5000)
        files = list_files(source, {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}, recursive=bool(args.get("recursive")), limit=limit)
        if not files:
            raise UserError(f"文件夹里没有图片：{display_path(source, args.get('workspace'))}", "支持 JPG、PNG、BMP、WebP、TIFF；子文件夹需要 recursive=true。")
        data = _run_images(model, opts, files, out_dir, args, progress, "识别文件夹")
        data["summary"]["truncated"] = len(files) >= limit
        data["summary"]["limit"] = limit
    elif kind == "video":
        data = _run_video(model, opts, source, out_dir, args, progress, Path(args.get("tmp_dir") or out_dir))
    else:
        raise UserError(
            f"不支持的输入：{display_path(source, args.get('workspace'))}",
            "source 可以是一张图片、一个装图片的文件夹，或 MP4 / AVI / MOV / MKV 视频。",
        )
    data["model"] = display_path(args["model"], args.get("workspace"))
    data["classes"] = [str(v) for _, v in sorted((int(k), v) for k, v in model.names.items())]
    data["options"] = {k: v for k, v in opts.items() if k != "verbose"}
    data["generated_at"] = utc_now()
    from .common import write_json

    write_json(out_dir / "result.json", data)
    progress.update(None, None, 100)
    return data
