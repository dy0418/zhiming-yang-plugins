"""数据集整理：识别已有的标注格式，校验、转换成标准 YOLO 布局并划分训练 / 验证 / 测试集，生成 data.yaml 和体检报告。

只读源目录、只往输出目录写，原始图片和标注不会被改动。
"""
from __future__ import annotations

import json
import random
import shutil
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

from .common import UserError, annotate, display_path, ensure_dir, imwrite, utc_now, write_json

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}
# 源目录里这些子目录是训练产物或工具目录，里面的图不算数据。
SKIP_PARTS = {"runs", "annotated", "crops", "labels", "weights", ".git", "node_modules", "__pycache__"}
SPLIT_NAMES = {
    "train": {"train", "trainval", "tr"},
    "val": {"val", "valid", "validation", "dev"},
    "test": {"test", "eval"},
}


# ── 小工具 ──

def _images(source: Path) -> list[Path]:
    found = []
    for path in sorted(source.rglob("*")):
        if not path.is_file() or path.is_symlink() or path.suffix.lower() not in IMAGE_EXTS:
            continue
        if path.name.startswith((".", "~$", "._")) or any(part in SKIP_PARTS for part in path.relative_to(source).parts[:-1]):
            continue
        found.append(path)
    return found


def _image_size(path: Path):
    from PIL import Image

    with Image.open(path) as im:
        return im.size  # (宽, 高)


def _yaml_quote(value: str) -> str:
    return json.dumps(str(value), ensure_ascii=False)


def _names_from_file(path: Path) -> list[str] | None:
    if path.suffix.lower() in {".yaml", ".yml"}:
        import yaml

        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8-sig")) or {}
        except Exception:
            return None
        names = data.get("names")
        if isinstance(names, dict):
            return [str(names[k]) for k in sorted(names)]
        return [str(n) for n in names] if names else None
    names = [line.strip() for line in path.read_text(encoding="utf-8-sig", errors="ignore").splitlines()]
    return [n for n in names if n and not n.startswith("#")] or None


def _find_names_file(source: Path) -> Path | None:
    for name in ("classes.txt", "obj.names", "data.yaml", "dataset.yaml"):
        for path in sorted(source.rglob(name)):
            if path.is_file():
                return path
    return None


def detect_format(source: Path) -> str:
    if any(source.rglob("*.xml")):
        return "voc"
    for path in sorted(source.rglob("*.json")):
        try:
            if path.stat().st_size > 400 * 1024 * 1024:
                continue
            head = path.read_text(encoding="utf-8", errors="ignore")[:4000]
        except OSError:
            continue
        if '"images"' in head and '"annotations"' in head:
            return "coco"
    if any(source.rglob("*.txt")):
        return "yolo"
    return "images_only"


# ── 读取：统一成 items = [{file, width, height, boxes: [(类别序号, [cx, cy, w, h] 归一化])], split}] ──

def _split_of(image: Path, source: Path) -> str | None:
    for part in image.relative_to(source).parts[:-1]:
        for split, names in SPLIT_NAMES.items():
            if part.lower() in names:
                return split
    return None


def _label_candidates(image: Path) -> list[Path]:
    """按常见的目录约定找同名标注：同目录、images→labels、JPEGImages→labels。"""
    candidates = [image.with_suffix(".txt")]
    for needle in ("images", "JPEGImages", "img", "imgs"):
        if needle in image.parts:
            index = image.parts.index(needle)
            for replacement in ("labels", "annotations", "label", "labels"):
                candidates.append(Path(*image.parts[:index], replacement, *image.parts[index + 1:]).with_suffix(".txt"))
    return list(dict.fromkeys(candidates))


def _parse_boxes(text: str, width: int, height: int, where: str, issues: dict) -> list[tuple[int, list[float]]]:
    """YOLO txt：每行「类别序号 中心x 中心y 宽 高」（归一化到 0–1）。

    5 个数之外还有成对坐标的是分割任务导出的多边形标注，这里取它的外接框。
    返回 [(类别序号, [中心x, 中心y, 宽, 高])]，全部归一化并裁到图片范围内。
    """
    boxes = []
    rows = [line.split() for line in text.splitlines() if line.strip()]
    numbers = [float(v) for row in rows for v in row[1:] if _is_number(v)]
    # 归一化坐标不会超过 1；明显超过说明写的是像素值，按图片尺寸换算。
    absolute = bool(numbers) and max(numbers) > 1.5
    for number, row in enumerate(rows, 1):
        if len(row) < 5 or not _is_number(row[0]) or not all(_is_number(v) for v in row[1:]):
            issues["errors"].append(f"标注格式不对，已跳过：{where} 第 {number} 行")
            continue
        values = [float(v) for v in row[1:]]
        if len(values) == 4:
            cx, cy, w, h = values
        elif len(values) >= 6 and len(values) % 2 == 0:
            xs, ys = values[0::2], values[1::2]
            cx, cy, w, h = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, max(xs) - min(xs), max(ys) - min(ys)
        else:
            issues["errors"].append(f"标注字段数不对，已跳过：{where} 第 {number} 行")
            continue
        if absolute:
            cx, cy, w, h = cx / width, cy / height, w / width, h / height
        if w <= 0 or h <= 0:
            issues["warnings"].append(f"宽或高为 0 的框，已丢弃：{where} 第 {number} 行")
            continue
        x1, y1, x2, y2 = cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2
        if x2 <= 0 or y2 <= 0 or x1 >= 1 or y1 >= 1:
            issues["warnings"].append(f"框完全落在图片外，已丢弃：{where} 第 {number} 行")
            continue
        if x1 < -0.02 or y1 < -0.02 or x2 > 1.02 or y2 > 1.02:
            issues["warnings"].append(f"框超出图片边界，已裁到图内：{where} 第 {number} 行")
        x1, y1, x2, y2 = max(0.0, x1), max(0.0, y1), min(1.0, x2), min(1.0, y2)
        if x2 - x1 <= 0 or y2 - y1 <= 0:
            continue
        boxes.append((int(float(row[0])), [(x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1]))
    if absolute:
        issues["warnings"].append(f"标注写的是像素坐标，已按图片尺寸换算成归一化坐标：{where}")
    return boxes


def _is_number(text: str) -> bool:
    try:
        float(text)
        return True
    except ValueError:
        return False


def _read_yolo(source: Path, issues: dict) -> list[dict]:
    items = []
    valid = 0
    orphan = 0
    for image in _images(source):
        try:
            width, height = _image_size(image)
        except Exception as error:
            issues["errors"].append(f"图片无法读取，已跳过：{display_path(image)}（{type(error).__name__}）")
            continue
        label = next((c for c in _label_candidates(image) if c.is_file()), None)
        if label is None:
            items.append({"file": image, "width": width, "height": height, "boxes": [], "split": _split_of(image, source)})
            continue
        boxes = _parse_boxes(label.read_text(encoding="utf-8-sig", errors="ignore"), width, height, display_path(label), issues)
        valid += len(boxes)
        items.append({"file": image, "width": width, "height": height, "boxes": boxes, "split": _split_of(image, source)})
    if not items:
        raise UserError(f"源目录里没有图片：{display_path(source)}", "数据集需要 JPG / PNG / BMP / WebP / TIFF 图片和对应的标注。")
    if valid == 0:
        raise UserError(
            f"没有找到任何有效的 YOLO 标注：{display_path(source)}",
            "每张图片需要一个同名 .txt（放在同一目录，或 images / labels 平行目录），每行「类别序号 中心x 中心y 宽 高」。如果标注是 VOC 的 XML 或 COCO 的 JSON，请传 format=\"voc\" / \"coco\"。",
        )
    labels = [path for path in source.rglob("*.txt") if not any(part in SKIP_PARTS for part in path.relative_to(source).parts[:-1]) and path.name not in {"classes.txt", "obj.names", "requirements.txt", "train.txt", "val.txt", "test.txt"}]
    stems = {item["file"].stem for item in items}
    orphan = sum(1 for path in labels if path.stem not in stems)
    if orphan:
        issues["warnings"].append(f"有 {orphan} 个标注文件找不到对应的图片，已忽略。")
    return items


def _voc_objects(xml: Path) -> list[tuple[str, list[float]]]:
    objects = []
    for obj in ET.parse(xml).getroot().iter("object"):
        name = (obj.findtext("name") or "").strip()
        box = obj.find("bndbox")
        try:
            values = [float(box.findtext(k) or 0) for k in ("xmin", "ymin", "xmax", "ymax")] if box is not None else []
        except ValueError:
            values = []
        if name and len(values) == 4:
            objects.append((name, values))
    return objects


def _read_voc(source: Path, issues: dict) -> tuple[list[dict], list[str]]:
    xmls = sorted(source.rglob("*.xml"))
    images = {path.stem: path for path in _images(source)}
    names: list[str] = []
    parsed = 0
    missing = 0
    records = []
    for xml in xmls:
        objects = _voc_objects(xml)
        image = images.get(xml.stem)
        if image is None:
            missing += 1
            continue
        try:
            width, height = _image_size(image)
        except Exception as error:
            issues["errors"].append(f"图片无法读取，已跳过：{display_path(image)}（{type(error).__name__}）")
            continue
        boxes = []
        for name, (xmin, ymin, xmax, ymax) in objects:
            if name not in names:
                names.append(name)  # VOC 的类别序号按名称在标注里首次出现的顺序排
            xmin, xmax = max(0.0, min(xmin, width)), max(0.0, min(xmax, width))
            ymin, ymax = max(0.0, min(ymin, height)), max(0.0, min(ymax, height))
            if xmax - xmin < 1 or ymax - ymin < 1:
                issues["warnings"].append(f"无效的框，已丢弃：{display_path(xml)} / {name}")
                continue
            boxes.append((names.index(name), [(xmin + xmax) / 2 / width, (ymin + ymax) / 2 / height, (xmax - xmin) / width, (ymax - ymin) / height]))
        parsed += len(boxes)
        records.append((image, width, height, boxes))
    if not parsed:
        raise UserError(f"没有从 XML 里读到有效的检测框：{display_path(source)}", "VOC 标注的每个 XML 需含 object/name 和 bndbox，并与图片同名。")
    if missing:
        issues["warnings"].append(f"有 {missing} 个 XML 找不到同名图片，已忽略。")
    return [{"file": image, "width": width, "height": height, "boxes": boxes, "split": _split_of(image, source)} for image, width, height, boxes in records], names


def _read_coco(source: Path, issues: dict) -> tuple[list[dict], list[str]]:
    annotation_file = None
    for path in sorted(source.rglob("*.json")):
        try:
            if path.stat().st_size <= 400 * 1024 * 1024 and '"images"' in path.read_text(encoding="utf-8", errors="ignore")[:4000]:
                annotation_file = path
                break
        except OSError:
            continue
    if annotation_file is None:
        raise UserError(f"没有找到 COCO 格式的标注文件：{display_path(source)}", "COCO 标注是一个含 images 和 annotations 的 JSON。")
    try:
        data = json.loads(annotation_file.read_text(encoding="utf-8-sig"))
    except ValueError as error:
        raise UserError(f"COCO 标注 JSON 解析失败：{display_path(annotation_file)}", str(error)[:200]) from error
    categories = sorted(data.get("categories", []), key=lambda c: c["id"])
    cat_ids = [c["id"] for c in categories]
    names = [str(c.get("name", c["id"])) for c in categories]
    by_name = {path.name: path for path in _images(source)}
    boxes_by_image: dict = {}
    for ann in data.get("annotations", []):
        bbox = ann.get("bbox")
        if ann.get("category_id") not in cat_ids or ann.get("iscrowd") or not bbox or len(bbox) != 4:
            continue
        boxes_by_image.setdefault(ann["image_id"], []).append((cat_ids.index(ann["category_id"]), [float(v) for v in bbox]))
    items = []
    missing = 0
    for info in data.get("images", []):
        image = by_name.get(Path(str(info.get("file_name", ""))).name)
        if image is None:
            missing += 1
            continue
        try:
            width, height = _image_size(image)
        except Exception as error:
            issues["errors"].append(f"图片无法读取，已跳过：{display_path(image)}（{type(error).__name__}）")
            continue
        boxes = []
        for class_id, (x, y, w, h) in boxes_by_image.get(info["id"], []):
            x, y = max(0.0, float(x)), max(0.0, float(y))
            w, h = min(float(w), width - x), min(float(h), height - y)
            if w >= 1 and h >= 1:
                boxes.append((class_id, [(x + w / 2) / width, (y + h / 2) / height, w / width, h / height]))
        items.append({"file": image, "width": width, "height": height, "boxes": boxes, "split": _split_of(image, source)})
    if not any(item["boxes"] for item in items):
        raise UserError(f"没有从 COCO 标注里读到有效的检测框：{display_path(annotation_file)}", "确认 annotations 里的 image_id、category_id 与 images、categories 对得上。")
    if missing:
        issues["warnings"].append(f"有 {missing} 张图片在标注里有记录但找不到文件，已忽略。")
    return items, names


# ── 划分 ──

def _assign_splits(items: list[dict], val_split: float, test_split: float, rng: random.Random, issues: dict) -> None:
    labeled = [item for item in items if item["boxes"]]
    backgrounds = [item for item in items if not item["boxes"]]
    if any(item["split"] for item in items):
        # 已经分好 train / val / test 的保持不动；没划分的图片用来补出缺失的验证集，其余进训练集。
        loose = [item for item in items if not item["split"]]
        rng.shuffle(loose)
        if not any(item["split"] == "val" for item in items):
            need = max(1, round(len(loose) * val_split)) if loose else 0
            for item in loose[:need]:
                item["split"] = "val"
        for item in loose:
            if not item["split"]:
                item["split"] = "train"
        if not any(item["split"] == "val" for item in items):
            victim = next((item for item in items if item["split"] == "train"), None)
            if victim:
                victim["split"] = "val"
                issues["warnings"].append("原有划分里没有验证集，已从训练集里划出 1 张作为验证集。")
        return
    rng.shuffle(labeled)
    rng.shuffle(backgrounds)
    for item in items:
        item["split"] = "train"
    total = len(labeled) + len(backgrounds)
    target_val = max(1, round(total * val_split)) if total >= 2 else 0
    target_test = max(1, round(total * test_split)) if test_split and total >= 3 else 0
    counts = Counter(cid for item in labeled for cid, _ in item["boxes"])
    # 验证 + 测试集合计不超过一半，训练集始终是主体。
    half = max(1, total // 2)
    cap_test = min(target_test, half // 2)
    cap_val = min(half - cap_test, max(target_val, min(len(counts), half // 2)))
    picked = {"val": [], "test": []}
    covered = {"val": set(), "test": set()}

    def cover(split: str, cap: int, min_count: int) -> None:
        """按稀有程度给每个类别在该集合里放一张图，让它的 AP 能被算出来；超过名额的类别只能放弃。"""
        for cid, count in sorted(counts.items(), key=lambda kv: (kv[1], kv[0])):
            if count < min_count or cid in covered[split] or len(picked[split]) >= cap:
                continue
            taken = {id(x) for x in picked["val"] + picked["test"]}
            candidates = [item for item in labeled if id(item) not in taken and any(cid == c for c, _ in item["boxes"])]
            if not candidates:
                continue
            best = max(candidates, key=lambda it: len({c for c, _ in it["boxes"] if c not in covered[split]}))
            picked[split].append(best)
            covered[split].update(c for c, _ in best["boxes"])

    def top_up(split: str, target: int) -> None:
        # 补足名额时按随机顺序取（列表已经打乱过），不偏向目标多的图片，免得训练集被掏空。
        while len(picked[split]) < target and len(picked["val"]) + len(picked["test"]) < len(labeled):
            taken = {id(x) for x in picked["val"] + picked["test"]}
            best = next(item for item in labeled if id(item) not in taken)
            picked[split].append(best)
            covered[split].update(c for c, _ in best["boxes"])

    cover("val", cap_val, 2)  # 样本不足 2 张的类别放进验证集，训练集里就没有它了，所以不要求
    cover("test", cap_test, 4) if cap_test else None
    top_up("val", target_val)
    top_up("test", target_test) if target_test else None
    # 至少给训练集留一张有目标的图。
    while len(picked["val"]) + len(picked["test"]) >= len(labeled) and (picked["test"] or picked["val"]):
        (picked["test"] if picked["test"] else picked["val"]).pop()
    for split in ("val", "test"):
        for item in picked[split]:
            item["split"] = split
    # 没有目标的背景图按同样的比例分进各个集合。
    n_val = round(len(backgrounds) * val_split)
    n_test = round(len(backgrounds) * test_split)
    for i, item in enumerate(backgrounds):
        item["split"] = "val" if i < n_val else "test" if i < n_val + n_test else "train"


# ── 写出 ──

def _write(items: list[dict], names: list[str], out_dir: Path, issues: dict, background_ratio: float | None) -> dict:
    kept = Counter()
    instances = {split: Counter() for split in ("train", "val", "test")}
    images_of = {split: Counter() for split in ("train", "val", "test")}
    small_objects = dropped_background = 0
    widths, heights = [], []
    labeled_count = sum(1 for item in items if item["boxes"])
    budget = None if background_ratio is None else int(labeled_count * background_ratio)
    used_background = 0
    for item in sorted(items, key=lambda it: it["file"].name):
        split = item["split"]
        background = not item["boxes"]
        if background and budget is not None and used_background >= budget:
            dropped_background += 1
            continue
        used_background += background
        image_out = out_dir / "images" / split / item["file"].name
        label_out = out_dir / "labels" / split / f"{image_out.stem}.txt"
        ensure_dir(image_out.parent)
        ensure_dir(label_out.parent)
        shutil.copy2(item["file"], image_out)
        lines = []
        for cid, (cx, cy, w, h) in item["boxes"]:
            lines.append(f"{cid} {cx:.6f} {cy:.6f} {w:.6f} {h:.6f}")
            instances[split][cid] += 1
            images_of[split][cid] += 1
            small_objects += min(w, h) < 0.01
        label_out.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
        kept[split] += 1
        widths.append(item["width"])
        heights.append(item["height"])
    if dropped_background:
        issues["warnings"].append(f"有 {dropped_background} 张没有目标的背景图没有纳入（背景图控制在有目标图片数的 {background_ratio:.0%} 以内，太多会让模型漏检；要全部保留传 background_ratio=null）。")
    max_id = max([-1] + [cid for item in items for cid, _ in item["boxes"]])
    if max_id >= len(names):
        missing = max_id + 1 - len(names)
        names = names + [f"class_{i}" for i in range(len(names), max_id + 1)]
        issues["warnings"].append(f"标注里的类别序号到了 {max_id}，但有 {missing} 个序号没有类别名，已临时命名为 class_N。训练前请用 classes 参数给出完整的类别名，否则结果里的类别名没有意义。")
    total_instances = sum(sum(counter.values()) for counter in instances.values())
    per_class = {}
    for cid, name in enumerate(names):
        if any(instances[split][cid] for split in instances):
            per_class[name] = {"train": images_of["train"][cid], "val": images_of["val"][cid], "test": images_of["test"][cid], "instances": sum(instances[split][cid] for split in instances)}
    return {
        "names": names,
        "kept": dict(kept),
        "instances": {split: int(sum(counter.values())) for split, counter in instances.items()},
        "per_class": per_class,
        "total_instances": total_instances,
        "small_object_ratio": round(small_objects / total_instances, 3) if total_instances else 0,
        "size": {"min_w": min(widths, default=None), "max_w": max(widths, default=None), "min_h": min(heights, default=None), "max_h": max(heights, default=None)},
    }


def _advice(stats: dict, issues: dict) -> list[str]:
    advice = []
    kept = stats["kept"]
    if kept.get("val", 0) == 0:
        advice.append("验证集是空的，无法评估精度：至少要有 2 张图片。")
    if kept.get("train", 0) == 0:
        advice.append("训练集是空的。")
    classes = stats["per_class"]

    def names_of(predicate) -> list[str]:
        return [name for name, info in sorted(classes.items(), key=lambda kv: kv[1]["instances"]) if predicate(info)]

    def listing(names: list[str]) -> str:
        shown = "、".join(f"{name}（{classes[name]['train'] + classes[name]['val'] + classes[name]['test']} 张）" for name in names[:12])
        return shown + (f" 等 {len(names)} 个类别" if len(names) > 12 else "")

    tiny = names_of(lambda info: info["train"] + info["val"] + info["test"] < 30)
    few = names_of(lambda info: 30 <= info["train"] + info["val"] + info["test"] < 150)
    if tiny:
        advice.append(f"这些类别的图片太少，训练效果会很差：{listing(tiny)}。建议补到每类至少 150–200 张，覆盖不同角度、光照、距离。")
    if few:
        advice.append(f"这些类别的图片偏少：{listing(few)}。每类 150–200 张起步效果更稳。")
    if kept.get("val"):
        uncovered = names_of(lambda info: info["val"] == 0 and info["train"])
        if uncovered:
            advice.append(f"这些类别在验证集里没有样本，它们的 mAP 评估不到（样本只有 1 张，或验证集名额不够）：{listing(uncovered)}。")
    counts = [info["instances"] for info in classes.values()]
    if len(counts) >= 2 and min(counts) and max(counts) / min(counts) > 10:
        advice.append("类别不均衡（标注数最多与最少相差 10 倍以上）：给少数类补数据，训练后重点看每个类别的 AP。")
    if stats["small_object_ratio"] > 0.3:
        advice.append(f"有 {stats['small_object_ratio']:.0%} 的目标很小（短边不到图片的 1%）：训练时把 imgsz 调大（如 960 或 1280），或拍摄时离目标近一些。")
    if issues.get("_unlabeled_ratio", 0) > 0.15:
        advice.append(f"有 {issues['_unlabeled_ratio']:.0%} 的图片没有任何标注：如果这些图里其实有目标，模型会学到「这不算目标」，务必补标。")
    return advice


def _preview(items: list[dict], names: list[str], out_dir: Path, limit: int = 16) -> Path | None:
    import cv2
    import numpy as np

    from .common import imread

    tiles = []
    for item in [item for item in items if item["boxes"]][:limit]:
        try:
            img = imread(item["file"])
        except Exception:
            continue
        height, width = img.shape[:2]
        boxes = [
            {"box": [cx * width - bw * width / 2, cy * height - bh * height / 2, cx * width + bw * width / 2, cy * height + bh * height / 2], "index": cid, "label": names[cid] if cid < len(names) else str(cid)}
            for cid, (cx, cy, bw, bh) in item["boxes"]
        ]
        canvas, _ = annotate(img, boxes, max_side=300)
        tile = np.full((300, 300, 3), 114, dtype=np.uint8)
        scale = min(300 / canvas.shape[1], 300 / canvas.shape[0])
        resized = cv2.resize(canvas, (max(1, round(canvas.shape[1] * scale)), max(1, round(canvas.shape[0] * scale))))
        tile[: resized.shape[0], : resized.shape[1]] = resized
        tiles.append(tile)
    if not tiles:
        return None
    while len(tiles) % 4:
        tiles.append(np.full((300, 300, 3), 114, dtype=np.uint8))
    return imwrite(out_dir / "preview.jpg", np.vstack([np.hstack(tiles[i:i + 4]) for i in range(0, len(tiles), 4)]))


def run(args, ctx, progress):
    source = Path(args["source"])
    out_dir = Path(args["out_dir"])
    if out_dir.exists() and any(out_dir.iterdir()):
        raise UserError(f"输出目录不是空的：{display_path(out_dir, args.get('workspace'))}", "prepare_dataset 只往空目录写。换一个目录名，或先把旧文件挪走。")
    out_resolved, source_resolved = out_dir.resolve(), source.resolve()
    if source_resolved.is_relative_to(out_resolved):
        raise UserError("输出目录不能是源目录或它的上级目录。", "换一个位置，例如工作区的 vision-datasets/<名字>。")
    if out_resolved.is_relative_to(source_resolved):
        raise UserError("输出目录不能放在源目录里面。", "换一个位置，例如工作区的 vision-datasets/<名字>。")
    wanted = (args.get("format") or "auto").lower()
    detected = detect_format(source) if wanted == "auto" else wanted
    if detected not in {"yolo", "voc", "coco"}:
        raise UserError(
            f"没有识别出标注格式：{display_path(source, args.get('workspace'))}",
            "需要 YOLO 的 txt、Pascal VOC 的 XML 或 COCO 的 JSON 标注。只有图片没有标注时，先用标注工具（LabelImg、Label Studio、CVAT、X-AnyLabeling 等）标注。",
        )
    issues = {"errors": [], "warnings": []}
    progress.update("读取标注", f"格式：{detected.upper()}")
    names: list[str] = []
    if detected == "yolo":
        items = _read_yolo(source, issues)
        if args.get("class_file"):
            class_file = Path(args["class_file"])
            if not class_file.is_file():
                raise UserError(f"找不到类别文件：{display_path(class_file, args.get('workspace'))}")
            names = _names_from_file(class_file) or []
        else:
            found = _find_names_file(source)
            names = _names_from_file(found) if found else []
            if not names and not args.get("classes"):
                issues["warnings"].append("没有找到类别名（classes.txt 或 data.yaml），已用 class_0、class_1… 代替。训练后结果里的类别名没有意义，建议用 classes 参数传入真实的类别名。")
    elif detected == "voc":
        items, names = _read_voc(source, issues)
    else:
        items, names = _read_coco(source, issues)
    if args.get("classes"):
        names = [str(c) for c in args["classes"]]
    unlabeled = sum(1 for item in items if not item["boxes"])
    if unlabeled:
        issues["_unlabeled_ratio"] = unlabeled / len(items)
    if len(items) < 2:
        raise UserError("只有 1 张图片，无法划分训练集和验证集。", "至少准备 2 张（实际项目建议每类 150 张以上）。")
    rng = random.Random(int(args.get("seed") or 0))
    _assign_splits(items, float(args.get("val_split") or 0.15), float(args.get("test_split") or 0), rng, issues)
    progress.update("写出数据集", f"共 {len(items)} 张")
    ratio = args.get("background_ratio")
    stats = _write(items, names, out_dir, issues, None if ratio is None else float(ratio))
    yaml_path = out_dir / "data.yaml"
    lines = [f"path: {out_dir.resolve().as_posix()}", "train: images/train", "val: images/val"]
    if stats["kept"].get("test"):
        lines.append("test: images/test")
    lines.append("names:")
    lines += [f"  {i}: {_yaml_quote(name)}" for i, name in enumerate(stats["names"])]
    yaml_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    try:
        preview = _preview(items, stats["names"], out_dir)
    except Exception:
        preview = None
    report = {
        "format_detected": detected,
        "classes": stats["names"],
        "data_yaml": display_path(yaml_path, args.get("workspace")),
        "dataset_dir": display_path(out_dir, args.get("workspace")),
        "splits": {split: {"images": stats["kept"].get(split, 0), "instances": stats["instances"][split]} for split in ("train", "val", "test")},
        "per_class": stats["per_class"],
        "unlabeled_images": unlabeled,
        "small_object_ratio": stats["small_object_ratio"],
        "image_sizes": stats["size"],
        "errors": issues["errors"][:50],
        "error_count": len(issues["errors"]),
        "warnings": issues["warnings"][:50],
        "advice": _advice(stats, issues),
        "preview": display_path(preview, args.get("workspace")) if preview else None,
        "ready_for_training": not issues["errors"] and stats["kept"].get("val", 0) > 0 and stats["kept"].get("train", 0) > 0,
        "generated_at": utc_now(),
    }
    write_json(out_dir / "dataset_report.json", report)
    progress.update(None, None, 100)
    return report
