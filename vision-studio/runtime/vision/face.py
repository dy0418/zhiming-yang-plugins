"""人脸：YuNet 检测（框 + 5 个关键点）、SFace 提取 128 维特征、余弦相似度比对。

人脸库里只存 128 维特征和登记信息，不存照片；文件在插件数据目录的 faces/gallery.json，forget_face 可随时删除。
比对结论是相似度与阈值判断，不含活体检测：照片、屏幕翻拍同样会被当作一张人脸。
"""
from __future__ import annotations

import time
import unicodedata
from pathlib import Path

import numpy as np

from .common import UserError, annotate, display_path, imwrite, imread, kind_of, list_files, read_json, shrink, utc_now, write_json

COSINE_THRESHOLD = 0.363  # OpenCV 官方给 SFace 的判定阈值：余弦相似度 ≥ 0.363 视为同一人
NORM_L2_THRESHOLD = 1.128
MIN_FACE_PIXELS = 40  # 小于这个边长的人脸，特征不可靠
DEFAULT_MIN_SCORE = 0.8  # 检测置信度阈值。实测正面人脸在 0.9 以上，手、肩膀之类的误检在 0.6 左右
_detectors: dict = {}
_recognizer = None


def _key(name: str) -> str:
    return unicodedata.normalize("NFKC", str(name or "")).strip()


def _detector(yunet: str, width: int, height: int, min_score: float):
    """检测器与输入尺寸绑定，按尺寸缓存复用。"""
    import cv2

    key = (width, height, min_score)
    if key not in _detectors:
        _detectors[key] = cv2.FaceDetectorYN.create(yunet, "", (width, height), float(min_score), 0.3, 5000)
    if len(_detectors) > 8:
        _detectors.pop(next(iter(_detectors)))
    return _detectors[key]


def _recognizer_of(sface: str):
    global _recognizer
    if _recognizer is None:
        import cv2

        _recognizer = cv2.FaceRecognizerSF.create(sface, "")
    return _recognizer


def detect(img, models: dict, min_score: float, max_side: int | None = 2400):
    """返回 (检测列表, 缩放系数)。坐标已换算回原图。"""
    import cv2

    cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
    small, scale = shrink(img, max_side)
    height, width = small.shape[:2]
    detector = _detector(models["yunet"], width, height, min_score)
    _, faces = detector.detect(small)
    if faces is None or len(faces) == 0:
        return [], scale
    out = []
    for row in faces:
        x, y, w, h = (float(v) / scale for v in row[:4])
        landmarks = [[round(float(row[4 + 2 * i]) / scale, 1), round(float(row[5 + 2 * i]) / scale, 1)] for i in range(5)]
        out.append({"box": [round(x, 1), round(y, 1), round(x + w, 1), round(y + h, 1)], "score": round(float(row[-1]), 4), "landmarks": landmarks, "size": round(min(w, h), 1)})
    out.sort(key=lambda f: (-f["size"]))
    return out, scale


def embed(img, face: dict, sface: str) -> np.ndarray:
    """按 5 个关键点对齐到 112×112 后提取特征，返回 128 维单位化向量。"""
    rec = _recognizer_of(sface)
    x1, y1, x2, y2 = face["box"]
    row = [x1, y1, x2 - x1, y2 - y1] + [c for point in face["landmarks"] for c in point] + [face["score"]]
    aligned = rec.alignCrop(img, np.array([row], dtype=np.float32))
    feature = rec.feature(aligned).reshape(-1).astype(np.float64)
    return feature / (np.linalg.norm(feature) or 1.0)


def similarity(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(a, b))  # 已单位化，点积即余弦相似度


# ── 人脸库 ──

def gallery_path(ctx) -> Path:
    return Path(ctx["data_dir"]) / "faces" / "gallery.json"


def load_gallery(ctx) -> dict:
    data = read_json(gallery_path(ctx), None) or {}
    people = {}
    for key, entry in (data.get("people") or {}).items():
        templates = [np.array(t, dtype=np.float64) for t in entry.get("templates", []) if len(t) == 128]
        if templates:
            people[key] = {**entry, "templates": templates}
    return {"version": 1, "people": people}


def save_gallery(ctx, gallery: dict) -> None:
    people = {key: {**entry, "templates": [np.round(t, 6).tolist() for t in entry["templates"]]} for key, entry in gallery["people"].items()}
    write_json(gallery_path(ctx), {"version": 1, "saved_at": utc_now(), "people": people})


def gallery_summary(gallery: dict) -> list[dict]:
    return [
        {"name": entry["name"], "samples": len(entry["templates"]), "created_at": entry.get("created_at"), "note": entry.get("note") or None}
        for entry in sorted(gallery["people"].values(), key=lambda e: e["name"])
    ]


def _match(feature: np.ndarray, gallery: dict, threshold: float):
    best_name, best = None, -1.0
    for entry in gallery["people"].values():
        score = max(similarity(feature, t) for t in entry["templates"])
        if score > best:
            best_name, best = entry["name"], score
    if best_name is None or best < threshold:
        return None, round(best, 4) if best_name else None
    return best_name, round(best, 4)


# ── 图片集合 ──

def _collect(source: Path, args) -> list[tuple[str, Path]]:
    kind = kind_of(source)
    if kind == "image":
        return [(source.name, source)]
    if kind == "dir":
        limit = min(int(args.get("limit") or 500), 5000)
        files = list_files(source, {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}, recursive=bool(args.get("recursive")), limit=limit)
        if not files:
            raise UserError(f"文件夹里没有图片：{display_path(source, args.get('workspace'))}", "支持 JPG、PNG、BMP、WebP、TIFF。")
        return [(path.name, path) for path in files]
    raise UserError(f"不支持的输入：{display_path(source, args.get('workspace'))}", "source 可以是一张图片或一个装图片的文件夹。")


def _annotate_faces(img, faces, labels):
    items = [{"box": f["box"], "index": i, "label": label, "landmarks": f["landmarks"]} for i, (f, label) in enumerate(zip(faces, labels))]
    canvas, _ = annotate(img, items)
    return canvas


def _quality_warnings(face: dict) -> list[str]:
    warnings = []
    if face["size"] < MIN_FACE_PIXELS:
        warnings.append(f"人脸只有约 {int(face['size'])} 像素，小于 {MIN_FACE_PIXELS} 像素时比对结果不可靠")
    if face["score"] < 0.85:
        warnings.append(f"检测置信度偏低（{face['score']:.2f}），可能遮挡或角度较大")
    return warnings


def run_detect(args, ctx, progress):
    out_dir = Path(args["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    files = _collect(Path(args["source"]), args)
    models = args["models"]
    records = []
    started = time.perf_counter()
    for i, (label, path) in enumerate(files, 1):
        progress.update("检测人脸", f"{i}/{len(files)} {label}", i / len(files) * 100)
        img = imread(path)
        faces, _ = detect(img, models, float(args.get("min_score") or DEFAULT_MIN_SCORE))
        if args.get("annotate", True):
            labels = [f"人脸 {face['score']:.2f}" for face in faces]
            imwrite(out_dir / "annotated" / f"{path.stem}.jpg", _annotate_faces(img, faces, labels))
        records.append({"file": label, "width": img.shape[1], "height": img.shape[0], "faces": faces, "count": len(faces)})
    total = sum(r["count"] for r in records)
    data = {
        "images": records,
        "summary": {"images": len(records), "faces": total, "images_with_faces": sum(1 for r in records if r["count"]), "largest_face_px": max((f["size"] for r in records for f in r["faces"]), default=0), "seconds": round(time.perf_counter() - started, 2)},
        "annotated_dir": display_path(out_dir / "annotated", args.get("workspace")) if args.get("annotate", True) and total else None,
        "generated_at": utc_now(),
    }
    write_json(out_dir / "result.json", data)
    return data


def run_enroll(args, ctx, progress):
    name = _key(args.get("name"))
    if not name or len(name) > 60:
        raise UserError("name 不能为空，且不超过 60 个字。")
    gallery = load_gallery(ctx)
    if _key(name) in {_key(k) for k in gallery["people"]}:
        raise UserError(f"人脸库里已经有叫「{name}」的人。", "要补充样本请先用 forget_face 删除，再用更多照片重新登记；要改名也一样。")
    files = _collect(Path(args["source"]), args)
    if len(files) > 30:
        raise UserError("一次最多登记 30 张照片。", "挑 3–10 张清晰的正面照效果最好。")
    min_score = float(args.get("min_score") or DEFAULT_MIN_SCORE)
    templates, used, skipped = [], [], []
    for i, (label, path) in enumerate(files, 1):
        progress.update("提取人脸特征", f"{i}/{len(files)} {label}", i / len(files) * 100)
        img = imread(path)
        faces, _ = detect(img, args["models"], min_score)
        if not faces:
            skipped.append({"file": label, "reason": "没有检测到人脸"})
            continue
        # 一张照片里出现多张脸时取最大的那张；并排合影不可靠，提示换成单人照。
        if len(faces) > 1 and not args.get("allow_multiple"):
            skipped.append({"file": label, "reason": f"检测到 {len(faces)} 张人脸，无法确定登记谁"})
            continue
        face = faces[0]
        if face["size"] < MIN_FACE_PIXELS:
            skipped.append({"file": label, "reason": f"人脸只有约 {int(face['size'])} 像素，太小"})
            continue
        templates.append(embed(img, face, args["models"]["sface"]))
        used.append(label)
    if not templates:
        raise UserError("没有从这些照片里提取到可用的单人人脸。", "换清晰、正面、无遮挡、人脸不小于 40 像素的单人照片再试。")
    gallery["people"][_key(name)] = {"name": name, "templates": templates, "created_at": utc_now(), "note": args.get("note") or None, "consent": "用户确认已获本人单独同意"}
    save_gallery(ctx, gallery)
    return {
        "name": name,
        "samples": len(templates),
        "used_files": used,
        "skipped": skipped,
        "gallery": gallery_summary(gallery),
        "gallery_file": str(gallery_path(ctx)),
    }


def run_recognize(args, ctx, progress):
    out_dir = Path(args["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    gallery = load_gallery(ctx)
    if not gallery["people"]:
        raise UserError("人脸库是空的，没有可比对的人。", "先用 enroll_face 登记需要辨识的人（需本人单独同意）；只想找画面里的人脸用 detect_faces。")
    threshold = float(args.get("threshold") or COSINE_THRESHOLD)
    min_score = float(args.get("min_score") or DEFAULT_MIN_SCORE)
    files = _collect(Path(args["source"]), args)
    records = []
    started = time.perf_counter()
    for i, (label, path) in enumerate(files, 1):
        progress.update("辨识人脸", f"{i}/{len(files)} {label}", i / len(files) * 100)
        img = imread(path)
        faces, _ = detect(img, args["models"], min_score)
        results = []
        for face in faces:
            feature = embed(img, face, args["models"]["sface"])
            person, score = _match(feature, gallery, threshold)
            results.append({**face, "name": person, "similarity": score, "same_person": bool(person), "warnings": _quality_warnings(face)})
        if args.get("annotate", True) and faces:
            labels = [f"{r['name']} {r['similarity']:.2f}" if r["name"] else "未登记" for r in results]
            imwrite(out_dir / "annotated" / f"{path.stem}.jpg", _annotate_faces(img, faces, labels))
        records.append({"file": label, "faces": results, "count": len(results)})
    per_person: dict = {}
    for record in records:
        for face in record["faces"]:
            key = face["name"] or "未登记"
            per_person.setdefault(key, {"faces": 0, "files": []})
            per_person[key]["faces"] += 1
            if record["file"] not in per_person[key]["files"]:
                per_person[key]["files"].append(record["file"])
    people = [
        {"name": None if key == "未登记" else key, "faces": value["faces"], "images": len(value["files"]), "best_similarity": max((f["similarity"] for r in records for f in r["faces"] if (f["name"] or "未登记") == key and f["similarity"] is not None), default=None)}
        for key, value in per_person.items()
    ]
    people.sort(key=lambda p: (-p["faces"], p["name"] or ""))
    data = {
        "images": records,
        "summary": {"images": len(records), "faces": sum(r["count"] for r in records), "recognized_faces": sum(1 for r in records for f in r["faces"] if f["name"]), "people": people, "gallery_size": len(gallery["people"]), "threshold": threshold, "seconds": round(time.perf_counter() - started, 2)},
        "annotated_dir": display_path(out_dir / "annotated", args.get("workspace")) if args.get("annotate", True) and any(r["count"] for r in records) else None,
        "generated_at": utc_now(),
    }
    write_json(out_dir / "result.json", data)
    return data


def run_verify(args, ctx, progress):
    out_dir = Path(args["out_dir"])
    threshold = float(args.get("threshold") or COSINE_THRESHOLD)
    min_score = float(args.get("min_score") or DEFAULT_MIN_SCORE)
    sides = []
    for label, key in (("照片 A", "image_a"), ("照片 B", "image_b")):
        path = Path(args[key])
        img = imread(path)
        faces, _ = detect(img, args["models"], min_score)
        if not faces:
            raise UserError(f"{label}里没有检测到人脸：{display_path(path, args.get('workspace'))}", "换清晰、正面、无遮挡的照片。")
        if len(faces) > 1 and not args.get("allow_multiple"):
            raise UserError(f"{label}里检测到 {len(faces)} 张人脸，无法确定验证谁。", "换成单人照；确实要取其中最大的一张脸，传 allow_multiple=true。")
        sides.append((label, path, img, faces[0]))
    feature_a = embed(sides[0][2], sides[0][3], args["models"]["sface"])
    feature_b = embed(sides[1][2], sides[1][3], args["models"]["sface"])
    score = round(similarity(feature_a, feature_b), 4)
    l2 = round(float(np.linalg.norm(feature_a - feature_b)), 4)
    same = score >= threshold
    margin = abs(score - threshold)
    if args.get("annotate", True):
        out_dir.mkdir(parents=True, exist_ok=True)
        for i, (label, path, img, face) in enumerate(sides):
            imwrite(out_dir / "annotated" / f"{'ab'[i]}-{path.stem}.jpg", _annotate_faces(img, [face], [f"相似度 {score:.3f}"]))
    advice = None
    if margin < 0.05:
        advice = "相似度离判定阈值很近，结论不稳定：建议换更好的照片复测，不要据此做自动放行或拒绝。"
    elif not same and score >= threshold - 0.15:
        advice = "未达到同一人阈值，但相似度不算低：可能是同一人但照片质量差（角度、遮挡、模糊），建议换照片复测。"
    return {
        "image_a": display_path(sides[0][1], args.get("workspace")),
        "image_b": display_path(sides[1][1], args.get("workspace")),
        "similarity": score,
        "norm_l2": l2,
        "threshold": threshold,
        "same_person": bool(same),
        "face_a": {k: sides[0][3][k] for k in ("box", "score", "size")},
        "face_b": {k: sides[1][3][k] for k in ("box", "score", "size")},
        "warnings": [f"{side[0]}：{w}" for side in sides for w in _quality_warnings(side[3])],
        "advice": advice,
        "generated_at": utc_now(),
    }


def run_forget(args, ctx, progress):
    gallery = load_gallery(ctx)
    wanted = _key(args.get("name"))
    keys = [k for k in gallery["people"] if k == wanted or _key(gallery["people"][k]["name"]) == wanted]
    if not keys:
        names = "、".join(entry["name"] for entry in gallery_summary(gallery)[:20]) or "（空）"
        raise UserError(f"人脸库里没有叫「{args.get('name')}」的人。", f"当前已登记：{names}")
    removed = [gallery["people"].pop(k)["name"] for k in keys]
    save_gallery(ctx, gallery)
    return {"removed": removed, "gallery": gallery_summary(gallery), "gallery_file": str(gallery_path(ctx))}
