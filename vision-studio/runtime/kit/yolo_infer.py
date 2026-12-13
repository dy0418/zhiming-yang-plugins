#!/usr/bin/env python3
"""Ultralytics YOLO 检测模型的独立推理示例：不依赖 ultralytics，只需要 numpy、opencv 和 onnxruntime（OpenVINO 模型另需 openvino）。

按输出张量形状自动识别三种导出布局：
  - 原始输出 [1, 4+类别数, N]   需要 NMS（导出时不带 nms 参数的默认布局，YOLOv8 / YOLO11 / YOLO26 都有）
  - 端到端   [1, M, 6]          免 NMS（YOLO26 用 nms=False 导出），每行 x1, y1, x2, y2, 置信度, 类别
  - 内嵌 NMS [1, M, 6]          同上，多余的行全为 0

用法：
  python yolo_infer.py 模型文件 图片 [--conf 0.25] [--iou 0.45] [--out 结果.jpg] [--runs 20] [--threads 4]
  模型文件可以是 .onnx，或 OpenVINO 导出目录（或目录里的 .xml）。
"""
from __future__ import annotations

import argparse
import ast
import sys
import time
from pathlib import Path

import cv2
import numpy as np

STRIDE = 32
COLORS = [(232, 92, 72), (46, 155, 245), (108, 199, 110), (160, 96, 232), (245, 190, 60), (70, 205, 210), (250, 130, 200), (140, 140, 140)]


# ── 读图与预处理 ──

def imread(path, color=True):
    """用 numpy 中转一下，中文路径在 Windows 上 cv2.imread 读不了。"""
    data = np.fromfile(str(path), dtype=np.uint8)
    image = cv2.imdecode(data, cv2.IMREAD_COLOR if color else cv2.IMREAD_GRAYSCALE)
    if image is None:
        raise ValueError(f"无法读取图片：{path}")
    return image


def imwrite(path, image):
    ok, buffer = cv2.imencode(Path(path).suffix if Path(path).suffix else ".jpg", image)
    if not ok:
        raise ValueError(f"无法编码图片：{path}")
    buffer.tofile(str(path))


def letterbox(image, new_shape, color=(114, 114, 114)):
    """等比缩放并补边到 new_shape（宽, 高），与 Ultralytics 的预处理一致。返回 (图, 缩放比, 补边量(dw, dh))。"""
    height, width = image.shape[:2]
    target_w, target_h = new_shape
    ratio = min(target_w / width, target_h / height)
    unpad_w, unpad_h = round(width * ratio), round(height * ratio)
    dw, dh = (target_w - unpad_w) / 2, (target_h - unpad_h) / 2
    top, bottom = round(dh - 0.1), round(dh + 0.1)
    left, right = round(dw - 0.1), round(dw + 0.1)
    if (width, height) != (unpad_w, unpad_h):
        image = cv2.resize(image, (unpad_w, unpad_h), interpolation=cv2.INTER_LINEAR)
    return cv2.copyMakeBorder(image, top, bottom, left, right, cv2.BORDER_CONSTANT, value=color), ratio, (dw, dh)


def prepare(image, shape):
    """BGR 图 → 模型输入：补边、转 RGB、归一化到 0–1、HWC→CHW、加 batch 维。"""
    blob, ratio, pad = letterbox(image, shape)
    blob = cv2.cvtColor(blob, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    return blob.transpose(2, 0, 1)[None], ratio, pad


def scale_boxes(boxes, ratio, pad, shape):
    """把补边图上的坐标换回原图，并裁到图内。"""
    boxes = boxes.copy()
    boxes[:, [0, 2]] -= pad[0]
    boxes[:, [1, 3]] -= pad[1]
    boxes[:, :4] /= ratio
    boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, shape[1])
    boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, shape[0])
    return boxes


# ── 后处理 ──

def nms(boxes, scores, iou_threshold):
    """按类别做非极大值抑制：把不同类别的框错开一个足够大的偏移，一次 NMS 就不会跨类别互相压掉。"""
    if len(boxes) == 0:
        return np.zeros(0, dtype=int)
    class_ids = boxes[:, 5] if boxes.shape[1] > 5 else np.zeros(len(boxes))
    offset = class_ids * (boxes[:, :4].max() + 1)
    x1, y1, x2, y2 = (boxes[:, i] + offset for i in range(4))
    areas = (x2 - x1) * (y2 - y1)
    order = scores.argsort()[::-1]
    keep = []
    while order.size:
        i = order[0]
        keep.append(i)
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        iou = inter / (areas[i] + areas[order[1:]] - inter + 1e-9)
        order = order[1:][iou <= iou_threshold]
    return np.array(keep, dtype=int)


def _unnormalize(boxes, size):
    """ST Edge AI 这类导出的坐标是 0–1 的比例而不是像素，按模型输入尺寸放大。"""
    boxes[:, [0, 2]] *= size[0]
    boxes[:, [1, 3]] *= size[1]
    return boxes


def decode(output, conf, iou, max_det=300, normalized=False, size=None):
    """模型输出 → (框 x1y1x2y2, 置信度, 类别)。三种布局自动识别，见文件头。

    normalized=True 表示坐标是 0–1 的比例（ST Edge AI 导出），需要给出输入尺寸 size=(宽, 高) 来换算；
    不指定时按数值判断：原始布局的坐标全部不超过 1.5 就当作比例。
    """
    out = np.asarray(output, dtype=np.float32)
    if out.ndim == 3 and out.shape[0] == 1:
        out = out[0]
    else:
        raise ValueError(f"不认识的输出形状：{out.shape}（目前只支持 batch=1 的检测模型）")
    if out.shape[-1] == 6:  # 端到端或内嵌 NMS：每行 x1 y1 x2 y2 置信度 类别
        rows = out[out[:, 4] >= conf]
        order = rows[:, 4].argsort()[::-1][:max_det]
        boxes = rows[order, :4].copy()
        if normalized and size:
            boxes = _unnormalize(boxes, size)
        return boxes, rows[order, 4], rows[order, 5].astype(int)
    if out.ndim == 2 and out.shape[0] < out.shape[1]:  # 原始输出：(4+类别数, N)
        out = out.T
    else:
        raise ValueError(f"不认识的输出形状：{output.shape}")
    boxes = np.concatenate((out[:, :2] - out[:, 2:4] / 2, out[:, :2] + out[:, 2:4] / 2), axis=1)  # cx cy w h → x1 y1 x2 y2
    if size and (normalized or float(np.abs(boxes).max()) <= 1.5):
        boxes = _unnormalize(boxes, size)
    class_ids = out[:, 4:].argmax(axis=1)
    scores = out[:, 4:].max(axis=1)
    keep = scores >= conf
    boxes, scores, class_ids = boxes[keep], scores[keep], class_ids[keep]
    if len(scores) > max_det:
        top = scores.argsort()[::-1][:max_det]
        boxes, scores, class_ids = boxes[top], scores[top], class_ids[top]
    if len(scores) > 30000:  # 先粗筛，免得 NMS 太慢
        top = scores.argsort()[::-1][:30000]
        boxes, scores, class_ids = boxes[top], scores[top], class_ids[top]
    packed = np.concatenate((boxes, scores[:, None], class_ids[:, None]), axis=1)
    keep = nms(packed, scores, iou)
    return boxes[keep], scores[keep], class_ids[keep]


# ── 模型信息与推理后端 ──

def read_metadata(model_path):
    """从 ONNX 的元数据或 OpenVINO 的 metadata.yaml 里读类别名、输入尺寸、是否端到端。"""
    path = Path(model_path)
    names, imgsz, end2end = None, None, None
    if path.suffix.lower() == ".onnx":
        import onnx

        props = {p.key: p.value for p in onnx.load(str(path), load_external_data=False).metadata_props}
        if props.get("names"):
            parsed = ast.literal_eval(props["names"])
            names = [parsed[k] for k in sorted(parsed)] if isinstance(parsed, dict) else list(parsed)
        if props.get("imgsz"):
            shape = ast.literal_eval(props["imgsz"])
            imgsz = (int(shape[1]), int(shape[0])) if len(shape) == 2 else (int(shape[-1]), int(shape[-2]))
        end2end = props.get("end2end") == "True"
    else:
        import yaml

        with open(path.parent / "metadata.yaml", encoding="utf-8") as handle:
            props = yaml.safe_load(handle) or {}
        names = props.get("names")
        if isinstance(names, dict):
            names = [names[k] for k in sorted(names)]
        shape = props.get("imgsz")
        if shape:
            imgsz = (int(shape[1]), int(shape[0])) if len(shape) == 2 else (int(shape[-1]), int(shape[-2]))
        export_args = props.get("args") or {}
        end2end = bool(export_args.get("nms") is False)
    return names, imgsz, end2end


class Model:
    """统一的 run(blob) 接口，底层是 onnxruntime 或 openvino。threads 指定计算线程数；不指定用运行库的默认值。"""

    def __init__(self, path, device="cpu", threads=None):
        self.path = Path(path)
        if self.path.is_dir():  # OpenVINO 导出的是一个目录，里面有 .xml 和 .bin
            xmls = sorted(self.path.glob("*.xml"))
            if not xmls:
                raise ValueError(f"这个目录里没有 .xml：{self.path}")
            self.path = xmls[0]
        suffix = self.path.suffix.lower()
        if suffix == ".onnx":
            import onnxruntime as ort

            options = ort.SessionOptions()
            options.log_severity_level = 3
            if threads:
                options.intra_op_num_threads = int(threads)  # 实测：线程数不当会明显变慢，小模型上并非越多越好
            providers = ["CPUExecutionProvider"]
            if device.startswith("cuda"):
                if not any("CUDA" in p for p in ort.get_available_providers()):
                    raise RuntimeError("当前 onnxruntime 不支持 CUDA：请安装 onnxruntime-gpu，或使用 --device cpu")
                providers.insert(0, "CUDAExecutionProvider")
            self.session = ort.InferenceSession(str(self.path), options, providers=providers)
            self.input_name = self.session.get_inputs()[0].name
            input_shape = self.session.get_inputs()[0].shape
            self.dynamic = not all(isinstance(d, int) and d > 0 for d in input_shape[2:])
            self.input_size = None if self.dynamic else (int(input_shape[3]), int(input_shape[2]))
            self.backend = "onnxruntime"
        elif suffix == ".xml":
            import openvino as ov

            config = {"INFERENCE_NUM_THREADS": int(threads)} if threads else {}
            compiled = ov.Core().compile_model(str(self.path), "GPU" if device.startswith("cuda") else device.upper(), config)
            self.session = compiled
            self.input_name = None
            self.output = compiled.outputs[0]
            lengths, dynamic = [], False
            for dim in compiled.inputs[0].partial_shape:
                try:
                    lengths.append(int(dim.get_length()))
                except TypeError:  # 动态维度没有固定长度
                    lengths.append(None)
                    dynamic = True
            self.dynamic = dynamic or len(lengths) < 2
            self.input_size = None if self.dynamic else (lengths[-1], lengths[-2])
            self.backend = "openvino"
        else:
            raise ValueError("模型文件需要是 .onnx，或 OpenVINO 导出目录里的 .xml")
        names, imgsz, _ = read_metadata(self.path)
        self.names = names or []
        self.metadata_size = imgsz
        self.normalized = "stedgeai" in self.path.name.lower()

    def run(self, blob):
        if self.backend == "onnxruntime":
            return self.session.run(None, {self.input_name: blob})[0]
        return np.asarray(self.session(blob)[self.output])


def detect(model, image, conf=0.25, iou=0.45):
    """一张 BGR 图 → 原图坐标下的 (框, 置信度, 类别序号)。动态输入的模型按元数据尺寸或长边 640 送入。"""
    size = model.input_size or model.metadata_size or (640, 640)
    if model.dynamic:
        height, width = image.shape[:2]
        scale = min(size[0] / width, size[1] / height)
        size = (max(STRIDE, int(round(width * scale / STRIDE)) * STRIDE), max(STRIDE, int(round(height * scale / STRIDE)) * STRIDE))
    blob, ratio, pad = prepare(image, size)
    boxes, scores, class_ids = decode(model.run(blob), conf, iou, normalized=model.normalized, size=size)
    return scale_boxes(boxes, ratio, pad, image.shape), scores, class_ids


def draw(image, boxes, scores, class_ids, names):
    canvas = image.copy()
    thickness = max(2, round(min(canvas.shape[:2]) / 320))
    for box, score, class_id in zip(boxes, scores, class_ids):
        color = COLORS[int(class_id) % len(COLORS)]
        x1, y1, x2, y2 = (int(round(v)) for v in box)
        cv2.rectangle(canvas, (x1, y1), (x2, y2), color, thickness)
        label = f"{names[int(class_id)] if int(class_id) < len(names) else int(class_id)} {score:.2f}"
        if not label.isascii():  # cv2.putText 画不了中文，非 ASCII 类别名只画序号
            label = f"#{int(class_id)} {score:.2f}"
        (tw, th), baseline = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.5, max(1, thickness // 2))
        y = max(y1, th + baseline + 6)
        cv2.rectangle(canvas, (x1, y - th - baseline - 6), (x1 + tw + 6, y), color, -1)
        cv2.putText(canvas, label, (x1 + 3, y - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), max(1, thickness // 2), cv2.LINE_AA)
    return canvas


def main(argv=None):
    parser = argparse.ArgumentParser(description="YOLO 检测模型独立推理示例")
    parser.add_argument("model", help=".onnx 文件，或 OpenVINO 导出目录里的 .xml")
    parser.add_argument("image", help="要识别的图片")
    parser.add_argument("--conf", type=float, default=0.25, help="置信度阈值，默认 0.25")
    parser.add_argument("--iou", type=float, default=0.45, help="NMS 的 IoU 阈值（端到端模型不使用），默认 0.45")
    parser.add_argument("--out", help="把画了框的结果存到这个路径")
    parser.add_argument("--device", default="cpu", help="cpu 或 cuda（需要 GPU 版 onnxruntime / openvino）")
    parser.add_argument("--threads", type=int, default=0, help="计算线程数，默认用运行库的默认值。延迟不理想时试试 4、8 等值")
    parser.add_argument("--runs", type=int, default=0, help="额外重复推理次数，用来测延迟")
    args = parser.parse_args(argv)

    image = imread(args.image)
    model = Model(args.model, args.device, args.threads or None)
    boxes, scores, class_ids = detect(model, image, args.conf, args.iou)
    for box, score, class_id in zip(boxes, scores, class_ids):
        name = model.names[int(class_id)] if int(class_id) < len(model.names) else int(class_id)
        print(f"{name} {score:.3f} [{', '.join(f'{v:.0f}' for v in box)}]")
    if not len(boxes):
        print("没有检测到目标")
    if args.runs > 0:
        blob, _, _ = prepare(image, model.input_size or model.metadata_size or (640, 640))
        model.run(blob)  # 预热
        started = time.perf_counter()
        for _ in range(args.runs):
            model.run(blob)
        print(f"纯推理耗时：{(time.perf_counter() - started) / args.runs * 1000:.1f} ms/次（{model.backend}，不含预处理和后处理）")
    if args.out:
        imwrite(args.out, draw(image, boxes, scores, class_ids, model.names))
        print(f"结果图已保存：{args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
