"""运行时（Python）单元测试：不联网、不需要模型权重，只测纯逻辑和轻量依赖的部分。

运行（依赖 numpy、opencv、Pillow、PyYAML；装了 onnx 时会多测几项）：
    python -B test/runtime_test.py
数据集、标注解析、划分、EXIF 方向、部署脚本的解码与 NMS、人脸库、评估指标整理等。
"""
from __future__ import annotations

import csv
import json
import os
import sys
import tempfile
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "runtime"))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

import numpy as np
from PIL import Image, ImageOps

from vision import dataset, detect, env, evaluate, export, face, ocr, train
from vision.common import UserError, annotate, display_path, imread, jsonable, kind_of, list_files, set_workspace, shrink, write_json

TESTS = []
HAVE_ONNX = True
try:
    import onnx
    from onnx import helper, TensorProto
except Exception:
    HAVE_ONNX = False


def test(fn):
    TESTS.append(fn)
    return fn


def raises(fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except UserError as error:
        return error
    raise AssertionError(f"{getattr(fn, '__name__', fn)} 没有抛出 UserError")


# ─────────── 公共部分 ───────────

@test
def exif_orientation_matches_pil():
    original = Image.fromarray((np.random.default_rng(0).random((90, 120, 3)) * 255).astype("uint8"))
    inverse = {
        2: ImageOps.mirror, 3: lambda im: im.transpose(Image.Transpose.ROTATE_180), 4: ImageOps.flip,
        5: lambda im: im.transpose(Image.Transpose.TRANSPOSE), 6: lambda im: im.transpose(Image.Transpose.ROTATE_90),
        7: lambda im: im.transpose(Image.Transpose.TRANSVERSE), 8: lambda im: im.transpose(Image.Transpose.ROTATE_270),
    }
    with tempfile.TemporaryDirectory() as tmp:
        for code, transform in inverse.items():
            path = Path(tmp) / f"exif-{code}.jpg"
            exif = Image.Exif()
            exif[0x0112] = code
            transform(original).save(path, exif=exif, quality=95)
            reference = np.asarray(ImageOps.exif_transpose(Image.open(path)).convert("RGB"))
            ours = imread(path)[:, :, ::-1]
            assert ours.shape == reference.shape == (90, 120, 3), f"EXIF {code}: {ours.shape}"
            assert np.abs(ours.astype(int) - reference.astype(int)).mean() < 3, f"EXIF {code} 与 PIL 的转正结果不一致"
        plain = Path(tmp) / "plain.jpg"
        original.save(plain, quality=95)
        assert imread(plain).shape[:2] == (90, 120)


@test
def unicode_paths_and_annotate():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "中文 目录" / "照片 图.jpg"
        img = (np.random.default_rng(1).random((300, 400, 3)) * 255).astype("uint8")
        from vision.common import imwrite

        imwrite(path, img)
        assert imread(path).shape == img.shape
        canvas, scale = annotate(img, [{"box": [10, 20, 200, 250], "index": 1, "label": "行人 0.93"}, {"box": [210, 30, 390, 280], "index": 0, "label": "car 0.80", "landmarks": [[220, 40], [230, 50]]}])
        assert canvas.shape[0] <= 2000 and scale == 1.0
        assert (canvas != img).any(), "标注图应与原图不同"
        big = np.zeros((4000, 3000, 3), dtype="uint8")
        small, ratio = shrink(big, 2000)
        assert max(small.shape[:2]) == 2000 and abs(ratio - 0.5) < 1e-9
        assert shrink(img, None)[1] == 1.0


@test
def json_and_helpers():
    assert jsonable({"a": np.float32(1.5), "b": np.arange(3), "c": Path("x"), "d": float("nan"), "e": {np.int64(2): 1}}) == {"a": 1.5, "b": [0, 1, 2], "c": "x", "d": None, "e": {"2": 1}}
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "a.jpg").write_bytes(b"x")
        (root / "~$b.png").write_bytes(b"x")
        (root / ".hidden.jpg").write_bytes(b"x")
        (root / "sub").mkdir()
        (root / "sub" / "c.JPG").write_bytes(b"x")
        (root / "note.txt").write_bytes(b"x")
        assert [p.name for p in list_files(root, {".jpg", ".png"})] == ["a.jpg"]
        assert [p.name for p in list_files(root, {".jpg", ".png"}, recursive=True)] == ["a.jpg", "c.JPG"]
        assert [p.name for p in list_files(root, {".jpg", ".png"}, recursive=True, limit=1)] == ["a.jpg"]
        assert kind_of(root) == "dir" and kind_of(root / "a.jpg") == "image" and kind_of(root / "note.txt") == "other"
        set_workspace(root)
        assert display_path(root / "a.jpg") == "a.jpg"
        assert display_path(Path(tmp).parent / "elsewhere.jpg").endswith("elsewhere.jpg") and not display_path(Path(tmp).parent / "elsewhere.jpg").startswith("elsewhere")
        target = write_json(root / "out" / "r.json", {"ok": 1})
        assert json.loads(target.read_text(encoding="utf-8")) == {"ok": 1}


@test
def class_filter_and_device():
    class FakeNames:
        names = {0: "person", 5: "bus"}

    assert detect._class_ids(FakeNames(), None) is None
    assert detect._class_ids(FakeNames(), ["person", 5]) == [0, 5]
    raises(detect._class_ids, FakeNames(), ["ufo"])
    raises(detect._class_ids, FakeNames(), [9])
    raises(detect._class_ids, FakeNames(), [True])
    assert detect._device(None) is None and detect._device("auto") is None and detect._device("cpu") == "cpu"
    raises(detect._device, "tpu")
    env.torch_info()  # 只要求能调用并返回结构
    if not env.torch_info()["cuda"]:
        raises(detect._device, "cuda")


# ─────────── 数据集 ───────────

def make_flat_yolo(root: Path, count=12, background=2):
    """生成扁平混放的 YOLO 数据：图片和同名 txt 在同一目录。返回 (图片, 标注) 列表。"""
    src = root / "flat"
    src.mkdir(parents=True)
    pairs = []
    rng = np.random.default_rng(3)
    for index in range(count):
        image = src / f"img{index:03d}.jpg"
        Image.fromarray((rng.random((480, 640, 3)) * 255).astype("uint8")).save(image, quality=90)
        label = src / f"img{index:03d}.txt"
        label.write_text(f"{index % 3} 0.500000 0.500000 0.200000 0.300000\n{0} 0.250000 0.250000 0.100000 0.100000\n", encoding="utf-8")
        pairs.append((image, label))
    for index in range(background):
        Image.fromarray((rng.random((300, 300, 3)) * 255).astype("uint8")).save(src / f"bg{index}.png")
    return src, pairs


@test
def parse_boxes_keeps_center_format():
    issues = {"errors": [], "warnings": []}
    boxes = dataset._parse_boxes("0 0.5 0.5 0.2 0.4\n1 0.25 0.75 0.1 0.2\n", 640, 480, "l.txt", issues)
    # YOLO 的 4 个数是「中心点 + 宽高」：必须原样保留，不能当成左上角再偏移半个宽高。
    assert [b[0] for b in boxes] == [0, 1] and np.allclose([b[1] for b in boxes], [[0.5, 0.5, 0.2, 0.4], [0.25, 0.75, 0.1, 0.2]]), boxes
    assert issues == {"errors": [], "warnings": []}, issues
    # 像素坐标：整份文件按图片尺寸换算
    issues = {"errors": [], "warnings": []}
    boxes = dataset._parse_boxes("0 320 240 128 192\n", 640, 480, "l.txt", issues)
    assert np.allclose(boxes[0][1], [0.5, 0.5, 0.2, 0.4]) and len(issues["warnings"]) == 1


@test
def parse_boxes_converts_pixels_and_polygons():
    issues = {"errors": [], "warnings": []}
    boxes = dataset._parse_boxes("0 320 240 128 192\n", 640, 480, "l.txt", issues)
    assert abs(boxes[0][1][0] - 0.5) < 1e-6 and abs(boxes[0][1][1] - 0.5) < 1e-6 and abs(boxes[0][1][2] - 0.2) < 1e-6 and abs(boxes[0][1][3] - 0.4) < 1e-6
    assert any("像素坐标" in w for w in issues["warnings"])
    issues = {"errors": [], "warnings": []}
    (cls, (cx, cy, w, h)), *rest = dataset._parse_boxes("1 0.2 0.2 0.8 0.2 0.8 0.6 0.2 0.6\n", 100, 100, "l.txt", issues)
    assert not rest and cls == 1 and abs(cx - 0.5) < 1e-6 and abs(cy - 0.4) < 1e-6 and abs(w - 0.6) < 1e-6 and abs(h - 0.4) < 1e-6


@test
def parse_boxes_reports_problems():
    issues = {"errors": [], "warnings": []}
    boxes = dataset._parse_boxes("not-a-label\n0 0.5\n7 0.5 0.5 0.0 0.4\n0 1.4 0.5 0.1 0.1\n0 -0.5 0.5 0.2 0.2\n0 0.95 0.5 0.2 0.2\n0 0.5 0.5 0.2 0.2 extra\n", 640, 480, "l.txt", issues)
    # 错误：非数字、字段不足、带非数字的多余字段；警告：零宽、完全在图外（x 和 y 两个方向各一）、超出边界被裁
    assert len(issues["errors"]) == 3 and len(issues["warnings"]) == 4, issues
    # 两种警告的含义不同：完全在图外的框直接丢弃，越过边界的框裁到图内后保留。
    assert sum("完全落在图片外" in w for w in issues["warnings"]) == 2, issues["warnings"]
    assert sum("超出图片边界" in w for w in issues["warnings"]) == 1 and sum("宽或高为 0" in w for w in issues["warnings"]) == 1, issues["warnings"]
    assert [b[0] for b in boxes] == [0], boxes  # 超出边界的框被裁到图内：x 从 0.85–1.05 裁成 0.85–1.0
    assert np.allclose(boxes[0][1], [0.925, 0.5, 0.15, 0.2]), boxes


@test
def splits_are_stratified_and_bounded():
    import random

    for total, classes, val, tst in ((10, 12, 0.25, 0.125), (8, 12, 0.15, 0.0), (2, 1, 0.15, 0.0), (3, 2, 0.2, 0.1), (1000, 10, 0.15, 0.05), (1000, 500, 0.15, 0.0), (40, 1, 0.2, 0.0)):
        items = [{"file": Path(f"{i}.jpg"), "width": 640, "height": 480, "boxes": [(i % classes, [0.5, 0.5, 0.1, 0.1])], "split": None} for i in range(total)]
        dataset._assign_splits(items, val, tst, random.Random(0), {"errors": [], "warnings": []})
        counts = {s: sum(1 for f in items if f["split"] == s) for s in ("train", "val", "test")}
        assert counts["train"] + counts["val"] + counts["test"] == total
        if total >= 2:
            assert counts["val"] >= 1, (total, classes, counts)
        assert counts["val"] + counts["test"] <= total // 2 + (1 if total < 4 else 0), (total, classes, counts)
    # 样本够多、类别不多时，每个类别在验证集里都要有样本；验证集不超过总量的一半。
    items = [{"file": Path(f"{i}.jpg"), "width": 1, "height": 1, "boxes": [(i % 2, [0.5, 0.5, 0.1, 0.1])], "split": None} for i in range(40)]
    dataset._assign_splits(items, 0.2, 0.0, random.Random(1), {"errors": [], "warnings": []})
    val_classes = {f["boxes"][0][0] for f in items if f["split"] == "val"}
    assert val_classes == {0, 1} and 6 <= sum(1 for f in items if f["split"] == "val") <= 12
    # 类别很多、图片很少时验证集有名额上限：不可能每个类别都照顾到，但不能超过一半。
    items = [{"file": Path(f"{i}.jpg"), "width": 1, "height": 1, "boxes": [(i, [0.5, 0.5, 0.1, 0.1])], "split": None} for i in range(10)]
    dataset._assign_splits(items, 0.2, 0.0, random.Random(1), {"errors": [], "warnings": []})
    assert 1 <= sum(1 for f in items if f["split"] == "val") <= 5
    # 背景图按比例分配，而不是全进验证集
    items = [{"file": Path("a.jpg"), "width": 1, "height": 1, "boxes": [(0, [0.5, 0.5, 0.1, 0.1])], "split": None}] + [{"file": Path(f"bg{i}.jpg"), "width": 1, "height": 1, "boxes": [], "split": None} for i in range(5)]
    dataset._assign_splits(items, 0.15, 0.0, random.Random(0), {"errors": [], "warnings": []})
    assert sum(1 for f in items if not f["boxes"] and f["split"] == "train") == 4


@test
def format_detection_and_conversions():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        src, _ = make_flat_yolo(root, count=6, background=0)
        assert dataset.detect_format(src) == "yolo"
        voc = root / "voc"
        (voc / "JPEGImages").mkdir(parents=True)
        (voc / "Annotations").mkdir()
        Image.new("RGB", (200, 100), "red").save(voc / "JPEGImages" / "a.jpg")
        (voc / "Annotations" / "a.xml").write_text("<annotation><filename>a.jpg</filename><object><name>cat</name><bndbox><xmin>10</xmin><ymin>20</ymin><xmax>110</xmax><ymax>80</ymax></bndbox></object></annotation>", encoding="utf-8")
        assert dataset.detect_format(voc) == "voc"
        items, names = dataset._read_voc(voc, {"errors": [], "warnings": []})
        assert names == ["cat"] and items[0]["boxes"] == [(0, [0.3, 0.5, 0.5, 0.6])], items
        coco = root / "coco"
        (coco / "images").mkdir(parents=True)
        Image.new("RGB", (200, 100), "blue").save(coco / "images" / "b.jpg")
        (coco / "ann.json").write_text(json.dumps({"images": [{"id": 1, "file_name": "b.jpg", "width": 200, "height": 100}], "annotations": [{"id": 1, "image_id": 1, "category_id": 3, "bbox": [10, 20, 100, 60], "iscrowd": 0}], "categories": [{"id": 3, "name": "dog"}]}), encoding="utf-8")
        assert dataset.detect_format(coco) == "coco"
        items, names = dataset._read_coco(coco, {"errors": [], "warnings": []})
        assert names == ["dog"] and items[0]["boxes"] == [(0, [0.3, 0.5, 0.5, 0.6])], items


@test
def prepare_dataset_end_to_end():
    workspace = {"workspace": None}
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        src, pairs = make_flat_yolo(root)
        set_workspace(root)
        out = root / "out"
        args = {"source": str(src), "out_dir": str(out), "workspace": str(root), "val_split": 0.25, "test_split": 0.0, "seed": 0, "background_ratio": 0.1}
        report = dataset.run(args, {"data_dir": str(root)}, _NoProgress())
        assert report["ready_for_training"] is True and report["errors"] == []
        assert report["format_detected"] == "yolo" and len(report["classes"]) == 3
        assert all(n.startswith("class_") for n in report["classes"]), "没有类别名时用 class_N 顶替并提示"
        assert any("类别名" in w for w in report["warnings"])
        data = (out / "data.yaml").read_text(encoding="utf-8")
        assert data.startswith(f"path: {out.resolve().as_posix()}") and "train: images/train" in data and "val: images/val" in data
        total = sum(s["images"] for s in report["splits"].values())
        assert total == 13 and report["unlabeled_images"] == 2, report["splits"]  # 12 张有目标 + 1 张背景（上限 10%）
        for split in ("train", "val"):
            images = sorted((out / "images" / split).iterdir())
            labels = sorted((out / "labels" / split).iterdir())
            assert images and [p.stem for p in images] == [p.stem for p in labels]
        # 写出的标注是合法的归一化中心点格式
        for label in (out / "labels").rglob("*.txt"):
            for line in label.read_text(encoding="utf-8").splitlines():
                parts = [float(v) for v in line.split()]
                assert len(parts) == 5 and parts[0] == int(parts[0]) and all(0 <= v <= 1 for v in parts[1:])
        assert (out / "preview.jpg").is_file() and (out / "dataset_report.json").is_file()
        assert report["preview"].endswith("preview.jpg") and report["data_yaml"].endswith("data.yaml")
        # 第二次写进同一个目录要被拒绝
        raises(dataset.run, args, {"data_dir": str(root)}, _NoProgress())
        # 指定类别名
        named = dataset.run({**args, "out_dir": str(root / "named"), "classes": ["a", "b", "c"]}, {"data_dir": str(root)}, _NoProgress())
        assert named["classes"] == ["a", "b", "c"]


class _NoProgress:
    def update(self, *args, **kwargs):
        return {}


@test
def prepare_dataset_rejects_bad_layouts():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        images_only = root / "only"
        images_only.mkdir()
        Image.new("RGB", (20, 20)).save(images_only / "a.jpg")
        error = raises(dataset.run, {"source": str(images_only), "out_dir": str(root / "x1"), "workspace": str(root)}, {"data_dir": str(root)}, _NoProgress())
        assert "没有识别出标注格式" in error.message
        src, _ = make_flat_yolo(root, count=3, background=0)
        error = raises(dataset.run, {"source": str(src), "out_dir": str(src / "nested"), "workspace": str(root)}, {"data_dir": str(root)}, _NoProgress())
        assert "不能放在源目录里面" in error.message


# ─────────── 训练与评估的纯逻辑 ───────────

@test
def history_deduplicates_resumed_epochs():
    with tempfile.TemporaryDirectory() as tmp:
        run = Path(tmp)
        header = "epoch,time,train/box_loss,metrics/mAP50(B),metrics/mAP50-95(B),val/box_loss\n"
        # 续训后第 2 轮出现两次：以最后一次为准，总轮数是 3
        (run / "results.csv").write_text(header + "1,1.0,3.0,0.10,0.05,3.0\n2,2.0,2.5,0.20,0.10,2.5\n2,3.0,2.0,0.25,0.12,2.0\n3,4.0,1.8,0.30,0.15,1.8\n", encoding="utf-8")
        (run / "args.yaml").write_text("epochs: 4\nmodel: x.pt\n", encoding="utf-8")
        history = train._history(run)
        assert history["epochs"] == 3 and history["best_epoch"] == 3 and history["best_map50"] == 0.3
        assert history["series"]["val_box_loss"] == [3.0, 2.0, 1.8], history["series"]
        assert train._progress(run) == (4, 3)
        assert train._history(run / "nope") is None and train._progress(run / "nope") == (None, 0)


@test
def override_casting():
    assert train._cast("epochs", int, 12) == 12 and train._cast("epochs", int, 12.0) == 12
    assert train._cast("lr0", float, 1) == 1.0 and train._cast("cos_lr", bool, True) is True and train._cast("cache", str, "ram") == "ram"
    for value in (12.5, True, "12"):
        raises(train._cast, "epochs", int, value)
    raises(train._cast, "cos_lr", bool, "yes")
    raises(train._overrides, {"extra": {"tile": 2}})
    assert train._overrides({"epochs": 5, "extra": {"mosaic": 0.5}}) == {"epochs": 5, "mosaic": 0.5}


class _FakeMetrics:
    class _Box:
        ap_class_index = np.array([0, 1])
        map50, map, map75, mp, mr = 0.8, 0.5, 0.6, 0.75, 0.7

        @staticmethod
        def class_result(i):
            return [(0.9, 0.8, 0.85, 0.55), (0.6, 0.5, 0.5, 0.3)][i]

    box = _Box()
    confusion_matrix = type("CM", (), {"matrix": np.array([[10, 0, 2], [1, 5, 4], [3, 2, 0]])})()
    nt_per_class = np.array([12, 10])
    speed = {"preprocess": 0.5, "inference": 12.3, "loss": 0.0, "postprocess": 1.0}
    results_dict = {"metrics/mAP50(B)": 0.8, "metrics/mAP50-95(B)": 0.5, "metrics/precision(B)": 0.75, "metrics/recall(B)": 0.7, "fitness": 0.5}


@test
def metrics_payload_and_diagnosis():
    payload = evaluate.metrics_payload(_FakeMetrics(), {0: "cat", 1: "dog"})
    assert payload["map50"] == 0.8 and payload["map50_95"] == 0.5 and payload["map75"] == 0.6
    assert payload["per_class"][0] == {"class_id": 0, "name": "cat", "precision": 0.9, "recall": 0.8, "ap50": 0.85, "ap": 0.55, "instances": 12, "missed": 2, "false_positives": 3}
    assert payload["per_class"][1]["missed"] == 4 and payload["per_class"][1]["false_positives"] == 2
    assert payload["ms_per_image"]["inference"] == 12.3 and "loss" not in payload["ms_per_image"]
    weak = {**payload, "map50": 0.25, "per_class": [{"name": "dog", "ap50": 0.3, "precision": 0.7, "recall": 0.4, "instances": 12, "missed": 7, "false_positives": 3}]}
    notes = evaluate.diagnose(weak)
    assert any("偏低" in n for n in notes) and any("dog" in n and "漏检多" in n and "召回低" in n for n in notes), notes
    noisy = {**payload, "per_class": [{"name": "x", "ap50": 0.4, "precision": 0.4, "recall": 0.8, "false_positives": 9, "missed": 1}]}
    assert any("精度低" in n for n in evaluate.diagnose(noisy))


# ─────────── 导出验证的比对逻辑 ───────────

class _Arr:
    """模拟 torch 张量的最小接口：只有 .numpy()。"""

    def __init__(self, array):
        self._array = np.asarray(array, dtype=float)

    def __len__(self):
        return len(self._array)

    def numpy(self):
        return self._array


class _Ref:
    """模拟 Ultralytics 的结果对象，只需要 boxes.xyxy / conf / cls。"""

    def __init__(self, rows):
        rows = np.asarray(rows, dtype=float).reshape(-1, 6)
        self.boxes = type("Boxes", (), {"xyxy": _Arr(rows[:, :4]), "conf": _Arr(rows[:, 4]), "cls": _Arr(rows[:, 5]), "__len__": lambda self: len(rows)})()


@test
def compare_strict_and_strong():
    a = [[0, 0, 10, 10, 0.9, 0], [20, 20, 40, 40, 0.6, 1]]
    same = export._compare([r[:4] for r in a], [r[4] for r in a], [r[5] for r in a], _Ref(a))
    assert same["passed"] and same["matched"] == 2 and same["max_box_delta_px"] == 0.0
    shifted = export._compare([[1, 1, 11, 11], [21, 21, 41, 41]], [0.9, 0.6], [0, 1], _Ref(a))
    assert shifted["passed"] is False and shifted["matched"] == 0, "偏移 1 像素后 IoU 不到 0.9，不算匹配"
    nudged = export._compare([[0.2, 0.2, 10.2, 10.2], [20, 20, 40, 40]], [0.9, 0.6], [0, 1], _Ref(a))
    assert nudged["passed"] and abs(nudged["max_box_delta_px"] - 0.2) < 1e-6, nudged
    other_class = export._compare([r[:4] for r in a], [r[4] for r in a], [0, 0], _Ref(a))
    assert other_class["matched"] == 1 and other_class["passed"] is False
    empty = export._compare([], [], [], _Ref([]))
    assert empty["passed"] and empty["count"] == 0
    # 导出前后比较：置信度 0.5 以下的弱目标允许时有时无，强目标必须对上
    source = [[0, 0, 10, 10, 0.9, 0], [20, 20, 40, 40, 0.3, 1]]
    only_strong = export._compare([[0, 0, 10, 10]], [0.85], [0], _Ref(source), strong=True)
    assert only_strong["passed"] and only_strong["weak"] == {"this": 0, "reference": 1}
    lost_strong = export._compare([[20, 20, 40, 40]], [0.35], [1], _Ref(source), strong=True)
    assert lost_strong["passed"] is False and lost_strong["only_reference"] == 1
    same_box = export._compare([[1, 1, 11, 11]], [0.8], [0], _Ref([[0, 0, 10, 10, 0.9, 0]]), strong=True)
    assert same_box["passed"] and same_box["max_box_delta_px"] == 1.0, "导出前后只要求 IoU ≥ 0.5、框偏差小于 3 像素"


@test
def export_tables_cover_the_library_formats():
    all_formats = set(export.ATTEMPTABLE) | set(export.ELSEWHERE)
    assert len(all_formats) == 24 and len(export.ATTEMPTABLE) == 6
    assert set(export.ATTEMPTABLE) == {"onnx", "openvino", "torchscript", "stedgeai", "engine", "ascend"}
    assert set(export.ATTEMPTABLE).isdisjoint(export.ELSEWHERE)
    assert {"rknn", "coreml", "litert", "ncnn", "qnn", "hailo"} <= set(export.ELSEWHERE)
    assert "Linux" in export.ELSEWHERE["rknn"][1] and "Windows" in export.ELSEWHERE["qnn"][1], "要写清楚这些格式本机为什么导不了"
    for name, (_, _, how) in export.ELSEWHERE.items():
        assert f"format={name}" in how, f"{name} 的导出命令写错了"
    if HAVE_ONNX:
        from ultralytics.engine.exporter import export_formats

        library = set(export_formats()["Argument"][1:])
        assert library == all_formats, f"运行时的格式表与已安装的库不一致：多出 {all_formats - library}，缺少 {library - all_formats}"


@test
def pick_sample_and_pages():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "images" / "val").mkdir(parents=True)
        Image.new("RGB", (10, 10)).save(root / "images" / "val" / "v1.jpg")
        (root / "data.yaml").write_text(f"path: {root.as_posix()}\nval: images/val\n", encoding="utf-8")
        assert export._pick_sample(str(root / "data.yaml"), None).name == "v1.jpg"
        assert export._pick_sample(None, None).name == "bus.jpg"
        assert export._pick_sample(str(root / "missing.yaml"), None).name == "bus.jpg"
    assert ocr._parse_pages("1-3", 10) == [1, 2, 3] and ocr._parse_pages("1, 3,5", 10) == [1, 3, 5] and ocr._parse_pages(None, 4) == [1, 2, 3, 4]
    raises(ocr._parse_pages, "all!", 10)


@test
def ocr_language_params():
    import yaml

    default, label = ocr._lang_params("")
    assert default == {} and "简体中文" in label
    for code in ("zh", "en", "ja", "cht"):
        assert ocr._lang_params(code)[0] == {}
    params, label = ocr._lang_params("ko")
    assert params and "韩文" in label
    assert ocr._lang_params("ru")[1].startswith("西里尔文")
    raises(ocr._lang_params, "klingon")
    merged = ocr._params({"text_score": 0.3, "det_side_len": 1280, "lang": "th"})
    assert merged[0]["Global.text_score"] == 0.3 and merged[0]["Det.limit_side_len"] == 1280 and "Det.limit_type" not in merged[0]
    assert ocr._params({})[0] == {}, "不传参数时全部用引擎默认值"


# ─────────── 人脸库 ───────────

@test
def face_gallery_round_trip():
    assert face._key("  张三 ") == "张三" and face._key("Ａｂｃ") == "Abc"
    ctx = {"data_dir": None}
    with tempfile.TemporaryDirectory() as tmp:
        ctx = {"data_dir": tmp}
        assert face.load_gallery(ctx)["people"] == {}
        rng = np.random.default_rng(0)
        a1, a2 = (v / np.linalg.norm(v) for v in (rng.random(128), rng.random(128)))
        b = rng.random(128)
        b /= np.linalg.norm(b)
        face.save_gallery(ctx, {"version": 1, "people": {"甲": {"name": "甲", "templates": [a1, a2], "note": None}, "乙": {"name": "乙", "templates": [b], "note": "x"}}})
        loaded = face.load_gallery(ctx)
        assert set(loaded["people"]) == {"甲", "乙"} and len(loaded["people"]["甲"]["templates"]) == 2
        assert abs(face.similarity(loaded["people"]["甲"]["templates"][0], a1) - 1) < 1e-5
        assert face._match(a1, loaded, 0.363) == ("甲", 1.0) and face._match(b, loaded, 0.363)[0] == "乙"
        unrelated = rng.standard_normal(128)  # 零均值随机向量与库里的向量近似正交
        assert face._match(unrelated, loaded, 0.363)[0] is None, "无关向量不应匹配到任何人"
        assert face._match(-a1, loaded, 0.363)[0] is None, "方向相反的向量相似度为负"
        assert face._match(a1, loaded, 1.01)[0] is None, "阈值高于相似度时判为未登记"
        summary = face.gallery_summary(loaded)
        assert [p["name"] for p in summary] == ["乙", "甲"] and summary[0]["samples"] == 1
        text = Path(face.gallery_path(ctx)).read_text(encoding="utf-8")
        assert "templates" in text and len(json.loads(text)["people"]) == 2
        # 文件损坏时当作空库
        Path(face.gallery_path(ctx)).write_text("{not json", encoding="utf-8")
        assert face.load_gallery(ctx)["people"] == {}


# ─────────── 部署脚本的解码与后处理 ───────────

def load_kit():
    import importlib.util

    spec = importlib.util.spec_from_file_location("yolo_infer", HERE.parent / "runtime" / "kit" / "yolo_infer.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@test
def kit_decodes_three_layouts():
    kit = load_kit()
    raw = np.zeros((1, 6, 40), dtype=np.float32)  # 2 个类别
    raw[0, 0:4, 3] = [32, 32, 16, 16]
    raw[0, 4, 3] = 0.2  # 低于阈值
    raw[0, 0:4, 7] = [64, 64, 20, 20]
    raw[0, 5, 7] = 0.9
    raw[0, 0:4, 9] = [64, 64, 20, 20]  # 与第 7 列同类别、完全重叠，应被 NMS 压掉
    raw[0, 5, 9] = 0.8
    raw[0, 0:4, 11] = [200, 200, 30, 30]  # 类别 0，不与类别 1 的框互相压制
    raw[0, 4, 11] = 0.7
    boxes, scores, ids = kit.decode(raw, conf=0.25, iou=0.45)
    assert len(boxes) == 2 and ids.tolist() == [1, 0] and np.allclose(scores, [0.9, 0.7]), (boxes, scores, ids)
    assert boxes[0].tolist() == [54.0, 54.0, 74.0, 74.0]
    # 不同类别的框即使重叠也互不压制
    raw[0, 4, 9] = 0.85
    assert len(kit.decode(raw, conf=0.25, iou=0.45)[0]) == 3
    # [1, M, 6]：每行 x1 y1 x2 y2 置信度 类别，多余的位置全是 0
    rows = np.zeros((1, 5, 6), dtype=np.float32)
    rows[0, 0] = [10, 10, 50, 50, 0.95, 2]
    rows[0, 1] = [60, 60, 90, 90, 0.2, 1]  # 置信度低于阈值
    rows[0, 2:] = 0  # 内嵌 NMS 的多余位置
    boxes, scores, ids = kit.decode(rows, conf=0.25, iou=0.45)
    assert boxes.tolist() == [[10, 10, 50, 50]] and ids.tolist() == [2]
    # 坐标是 0–1 比例的输出（ST Edge AI 这种）：只缩放坐标的 4 行，置信度不动。
    scaled = raw.copy()
    scaled[0, 0:4] /= 320
    normalized = kit.decode(scaled, conf=0.25, iou=0.45, normalized=True, size=(320, 320))
    assert normalized[0][0].tolist() == [54.0, 54.0, 74.0, 74.0] and np.allclose(normalized[1], [0.9, 0.85, 0.7])
    auto = kit.decode(scaled, conf=0.25, iou=0.45, size=(320, 320))
    assert auto[0][0].tolist() == [54.0, 54.0, 74.0, 74.0], "坐标全部不超过 1.5 时自动按比例换算"
    unscaled = kit.decode(scaled, conf=0.25, iou=0.45)
    assert np.allclose(unscaled[0][0], [0.16875, 0.16875, 0.23125, 0.23125]), "不传尺寸时保持原样"
    assert len(kit.decode(np.zeros((1, 6, 40), dtype=np.float32), 0.25, 0.45)[0]) == 0
    try:
        kit.decode(np.zeros((2, 6, 40), dtype=np.float32), 0.25, 0.45)
    except ValueError:
        pass
    else:
        raise AssertionError("batch>1 的输出应当明确拒绝")


@test
def kit_letterbox_round_trip():
    kit = load_kit()
    image = np.full((270, 480, 3), 114, dtype=np.uint8)
    blob, ratio, pad = kit.prepare(image, (640, 640))
    assert blob.shape == (1, 3, 640, 640) and blob.dtype == np.float32 and blob.min() >= 0 and blob.max() <= 1
    assert abs(ratio - 640 / 480) < 1e-9 and pad == (0.0, 140.0)
    # 用一个不贴边的框：贴边的框会被后面的裁剪掩盖住「忘了除以缩放比」这类错误。
    boxes = np.array([[64, 236, 320, 380], [0, 140, 640, 500]], dtype=float)
    restored = kit.scale_boxes(boxes, ratio, pad, image.shape)
    assert np.allclose(restored, [[48, 72, 240, 180], [0, 0, 480, 270]]), restored
    small = np.zeros((50, 50, 3), dtype=np.uint8)
    blob, ratio, pad = kit.prepare(small, (64, 64))
    assert blob.shape == (1, 3, 64, 64) and abs(ratio - 1.28) < 1e-9
    nms_boxes = np.array([[0, 0, 10, 10], [1, 1, 11, 11], [0, 0, 10, 10], [20, 20, 30, 30]], dtype=float)
    packed = np.column_stack([nms_boxes, [0.9, 0.8, 0.7, 0.6], [0, 0, 1, 1]])
    keep = kit.nms(packed, packed[:, 4], 0.45)
    assert sorted(keep.tolist()) == [0, 2, 3], keep  # 同类别的重叠框只留一个，不同类别互不压制


@test
def kit_reads_metadata_and_openvino_dir():
    kit = load_kit()
    if not HAVE_ONNX:
        return
    with tempfile.TemporaryDirectory() as tmp:
        graph = helper.make_graph([helper.make_node("Identity", ["images"], ["output0"])], "g", [helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 640, 640])], [helper.make_tensor_value_info("output0", TensorProto.FLOAT, [1, 84, 8400])])
        model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
        helper.set_model_props(model, {"names": "{0: 'person', 1: 'bicycle'}", "imgsz": "[640, 640]", "end2end": "False", "args": "{'nms': None}"})
        path = Path(tmp) / "m.onnx"
        onnx.save(model, str(path))
        names, imgsz, end2end = kit.read_metadata(path)
        assert names == ["person", "bicycle"] and imgsz == (640, 640) and end2end is False
        from vision.export import _layout_of

        assert _layout_of(path) == "raw"
        for args, expected in (("{'nms': True}", "embedded_nms"), ("{'nms': False}", "end2end")):
            helper.set_model_props(model, {"args": args, "end2end": "True" if expected == "end2end" else "False"})
            onnx.save(model, str(path))
            assert _layout_of(path) == expected, args
        assert evaluate.embedded_nms(path) is (expected == "embedded_nms")


@test
def env_prepare_and_require():
    with tempfile.TemporaryDirectory() as tmp:
        env.prepare(tmp)
        assert os.environ["YOLO_CONFIG_DIR"] == str(Path(tmp) / "ultralytics")
        assert os.environ["YOLO_AUTOINSTALL"] == "false" and os.environ["YOLO_OFFLINE"] == "true" and os.environ["ULTRALYTICS_SAFE_LOAD"] == "1"
        error = raises(env.require, "definitely_not_a_module_xyz")
        assert "definitely_not_a_module_xyz" in error.message and "vision_setup" in error.hint
        env.require("cv2", "numpy")
    info = env.torch_info()
    assert set(info) >= {"cuda", "cuda_version", "devices"} and isinstance(info["cuda"], bool)
    catalog = env.export_catalog()
    assert {"onnx", "openvino", "rknn"} <= set(catalog) and catalog["onnx"]["arguments"]


def main():
    failed = 0
    for fn in TESTS:
        try:
            fn()
            print(f"  ok  {fn.__name__}")
        except Exception:
            failed += 1
            print(f"FAIL  {fn.__name__}\n{traceback.format_exc()}")
    print(f"\n{'FAILED' if failed else 'ALL PASSED'}: {len(TESTS) - failed}/{len(TESTS)}" + ("" if HAVE_ONNX else "（没装 onnx，跳过了依赖它的检查）"))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
