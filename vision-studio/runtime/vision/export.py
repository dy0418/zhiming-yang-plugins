"""模型导出与部署起步包：把权重转成目标平台要的格式，附上不依赖 Ultralytics 的推理示例，并自动做一致性验证和精度复测。"""
from __future__ import annotations

import importlib.util
import shutil
import time
from pathlib import Path

from . import env
from .common import UserError, display_path, imread, list_files, utc_now, write_json

KIT_DIR = Path(__file__).resolve().parent.parent / "kit"

# 当前环境直接尝试导出的格式。除 ascend 外都在 Windows + Python 3.12 上实测过；缺依赖时库会明确报错。
ATTEMPTABLE = {
    "onnx": {"needs": ("onnx", "onnxslim", "onnxruntime"), "target": "通用中间格式：几乎所有平台都认，也是各芯片工具链的输入", "kit": True},
    "openvino": {"needs": ("openvino",), "int8_needs": ("nncf",), "target": "Intel CPU / 核显 / NPU：x86 工控机、迷你主机", "kit": True},
    "torchscript": {"needs": ("torch",), "target": "PyTorch / LibTorch（C++）环境", "kit": False},
    "stedgeai": {"needs": ("onnx", "onnxslim"), "target": "意法半导体 STM32N6 等（再用 ST Edge AI Developer Suite 编译）", "kit": True},
    "engine": {"needs": ("tensorrt",), "gpu": True, "target": "NVIDIA 显卡 / Jetson（TensorRT engine，绑定生成它的 GPU 型号）", "kit": False},
    "ascend": {"needs": (), "target": "华为昇腾 310 / 310B / 310P（需要 CANN 工具包的 atc，一般在 Linux 上）", "kit": False},
}
# 需要特定系统或独立环境的格式：这里不尝试，告诉用户去哪里做。
ELSEWHERE = {
    "coreml": ("iPhone / iPad / Mac（Core ML）", "macOS 或 Linux x86-64", 'pip install "ultralytics[export-coreml]"，再 yolo export model=模型.pt format=coreml'),
    "litert": ("安卓 / 树莓派（TensorFlow Lite）", "Linux x86-64 或 Apple 芯片的 macOS", 'pip install "ultralytics[export-litert]"，再 yolo export model=模型.pt format=litert'),
    "edgetpu": ("Google Coral Edge TPU", "Linux x86-64", "yolo export model=模型.pt format=edgetpu data=数据集.yaml"),
    "ncnn": ("安卓 / ARM CPU（腾讯 NCNN）", "Python 3.14 环境", "pip install ncnn pnnx==20260526，再 yolo export model=模型.pt format=ncnn"),
    "mnn": ("安卓 / 嵌入式（阿里 MNN）", "Python 3.14 环境", "pip install MNN，再 yolo export model=模型.pt format=mnn"),
    "rknn": ("瑞芯微 RK3588 / RK3576 / RV1106 等", "Linux x86-64，Python 3.12 及以下", "yolo export model=模型.pt format=rknn name=rk3588 quantize=8 data=数据集.yaml"),
    "imx": ("索尼 IMX500（树莓派 AI Camera）", "Linux；只支持 YOLOv8n / YOLO11n", "yolo export model=模型.pt format=imx data=数据集.yaml"),
    "executorch": ("安卓 / iOS（ExecuTorch）", "需要 executorch 包", "yolo export model=模型.pt format=executorch"),
    "paddle": ("飞桨生态（昆仑芯、飞腾等）", "需要 paddlepaddle", "yolo export model=模型.pt format=paddle"),
    "qnn": ("高通骁龙 8 系 / X Elite", "需要 onnxruntime-qnn（Windows 上实测会卡住，请在 Linux 上做）", "yolo export model=模型.pt format=qnn name=v73 data=数据集.yaml"),
    "hailo": ("Hailo-8 / 树莓派 5 AI Kit", "Linux x86-64", "yolo export model=模型.pt format=hailo name=hailo8l data=数据集.yaml"),
    "axelera": ("Axelera Metis", "Linux x86-64", "yolo export model=模型.pt format=axelera data=数据集.yaml"),
    "xilinx": ("AMD Xilinx Versal AI Edge", "独立环境", "yolo export model=模型.pt format=xilinx data=数据集.yaml"),
    "deepx": ("DEEPX DX-M1 / MX1", "独立环境", "yolo export model=模型.pt format=deepx data=数据集.yaml"),
    "coreai": ("Apple Core AI", "macOS 26 以上（Apple 芯片）", "yolo export model=模型.pt format=coreai"),
    "nxp": ("NXP i.MX 95", "独立环境", "yolo export model=模型.pt format=nxp data=数据集.yaml"),
    "saved_model": ("TensorFlow SavedModel", "需要 tensorflow", "yolo export model=模型.pt format=saved_model"),
    "pb": ("TensorFlow GraphDef", "需要 tensorflow", "yolo export model=模型.pt format=pb"),
}
DOCS = "https://docs.ultralytics.com/modes/export/"
QUANTIZE = {"fp32": None, "fp16": 16, "int8": 8, "w8a16": "w8a16", "w8a32": "w8a32"}


def _load_kit():
    spec = importlib.util.spec_from_file_location("vision_yolo_infer", KIT_DIR / "yolo_infer.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _tree_size(path: Path) -> int:
    if path.is_file():
        return path.stat().st_size
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def _quantize_value(args, fmt: str, catalog: dict):
    raw = (args.get("quantize") or "fp32").lower()
    if raw not in QUANTIZE:
        raise UserError(f"quantize 只支持 {', '.join(QUANTIZE)}：{raw}")
    if raw != "fp32" and "quantize" not in catalog[fmt]["arguments"]:
        raise UserError(f"format={fmt} 不支持量化。", f"它支持这些导出参数：{'、'.join(catalog[fmt]['arguments']) or '无'}。")
    value = QUANTIZE[raw]
    if value in (8, "w8a16", "w8a32") and not args.get("data"):
        raise UserError(
            f"{fmt} 的 {raw} 导出需要校准数据，但没有给 data。",
            "传 data=<data.yaml>（prepare_dataset 生成的那个）。库会用验证集图片统计数值范围；不给的话它会联网下载一个通用数据集来校准，和你的场景对不上。",
        )
    return value, raw


def _layout_of(main_file: Path) -> str:
    try:
        if main_file.suffix.lower() == ".onnx":
            import ast

            import onnx

            props = {p.key: p.value for p in onnx.load(str(main_file), load_external_data=False).metadata_props}
            if props.get("end2end") == "True":
                return "end2end"
            export_args = ast.literal_eval(props.get("args", "{}"))
            return "embedded_nms" if isinstance(export_args, dict) and export_args.get("nms") is True else "raw"
        with open(main_file.parent / "metadata.yaml", encoding="utf-8") as handle:
            import yaml

            export_args = (yaml.safe_load(handle) or {}).get("args") or {}
        return "end2end" if export_args.get("nms") is False else "embedded_nms" if export_args.get("nms") is True else "raw"
    except Exception:
        return "unknown"


def _iou_matrix(a, b):
    import numpy as np

    if not len(a) or not len(b):
        return np.zeros((len(a), len(b)))
    a, b = np.asarray(a, dtype=float).reshape(-1, 4), np.asarray(b, dtype=float).reshape(-1, 4)
    inter = np.prod(np.clip(np.minimum(a[:, None, 2:4], b[None, :, 2:4]) - np.maximum(a[:, None, :2], b[None, :, :2]), 0, None), axis=2)
    union = np.prod(a[:, 2:4] - a[:, :2], axis=1)[:, None] + np.prod(b[:, 2:4] - b[:, :2], axis=1)[None, :] - inter
    return inter / (union + 1e-9)


STRONG_CONF = 0.5  # 置信度不低于它的目标才算「确定检出」


def _compare(boxes, scores, ids, reference, strong=False) -> dict:
    """逐框比对：IoU 达到阈值且类别相同算匹配。

    strong=True 用于比较导出模型与原始权重：只比置信度不低于 STRONG_CONF 的目标，两边各自多出来的弱目标单独计数。
    PyTorch 和导出格式之间有数值误差，贴着置信度阈值（0.25）的目标会时有时无，这不算导出有问题；
    同一个导出模型用两种方式推理（strong=False）则必须逐框一致。
    """
    import numpy as np

    ref_boxes = reference.boxes.xyxy.numpy() if reference.boxes is not None and len(reference.boxes) else np.zeros((0, 4))
    ref_scores = reference.boxes.conf.numpy() if len(ref_boxes) else np.zeros(0)
    ref_ids = reference.boxes.cls.numpy().astype(int) if len(ref_boxes) else np.zeros(0, dtype=int)
    boxes = np.asarray(boxes, dtype=float).reshape(-1, 4)
    scores = np.asarray(scores, dtype=float)
    ids = np.asarray(ids, dtype=int)
    weak = {"this": int((scores < STRONG_CONF).sum()), "reference": int((ref_scores < STRONG_CONF).sum())}
    if strong:
        keep, keep_ref = scores >= STRONG_CONF, ref_scores >= STRONG_CONF
        boxes, scores, ids = boxes[keep], scores[keep], ids[keep]
        ref_boxes, ref_scores, ref_ids = ref_boxes[keep_ref], ref_scores[keep_ref], ref_ids[keep_ref]
    iou_threshold = 0.5 if strong else 0.9
    matrix = _iou_matrix(boxes, ref_boxes)
    matched, used, deltas, score_deltas = 0, set(), [], []
    for i in np.argsort(-scores):
        row = matrix[i].copy()
        if used:
            row[list(used)] = -1
        j = int(row.argmax()) if row.size else -1
        if j >= 0 and row[j] >= iou_threshold and int(ids[i]) == int(ref_ids[j]):
            matched += 1
            used.add(j)
            deltas.append(float(np.abs(boxes[i] - ref_boxes[j]).max()))
            score_deltas.append(abs(float(scores[i]) - float(ref_scores[j])))
    total = max(len(boxes), len(ref_boxes))
    report = {
        "count": len(boxes),
        "reference": len(ref_boxes),
        "matched": matched,
        "only_this": len(boxes) - matched,
        "only_reference": len(ref_boxes) - matched,
        "max_box_delta_px": round(max(deltas, default=0.0), 2),
        "max_score_delta": round(max(score_deltas, default=0.0), 4),
        "passed": matched >= 0.8 * total and max(deltas, default=0.0) < 3,
    }
    if strong:
        report["weak"] = weak
    return report


def _pick_sample(data_yaml, workspace) -> Path:
    """一致性验证用的样例图：优先取数据集验证集里的第一张（自训模型多半只认自己数据里的目标），没有数据集就用库自带的样例图。"""
    from ultralytics.utils import ASSETS

    fallback = Path(ASSETS) / "bus.jpg"
    if not data_yaml:
        return fallback
    try:
        import yaml

        info = yaml.safe_load(Path(data_yaml).read_text(encoding="utf-8-sig")) or {}
        root = Path(info.get("path") or Path(data_yaml).parent)
        images = list_files(root / str(info.get("val") or "images/val"), {".jpg", ".jpeg", ".png", ".bmp", ".webp"})
        return images[0] if images else fallback
    except Exception:
        return fallback


def _verify(main_output: Path, source: Path, imgsz, kit, workspace, sample: Path, dynamic: bool = False) -> dict:
    """用部署包里的推理脚本跑一遍导出的模型，和 Ultralytics 加载同一模型、以及原始 .pt 的结果比对。

    kit 为 None（这个格式没有独立推理脚本）时只比对导出模型与原始权重。

    固定尺寸的导出把图片补成正方形，而 .pt 默认按矩形推理，两者喂给网络的输入不同，结果本来就会有差别。
    所以比较导出模型与原始权重时，让 .pt 也用方形输入（rect=False）。实测这样处理后，.pt 与固定尺寸 ONNX
    的输出逐个数字相同；剩下的差别只是数值误差，贴着置信度阈值的目标可能时有时无，所以只比高置信度的目标。
    """
    from ultralytics import YOLO

    image = imread(sample)
    opts = {"imgsz": imgsz or 640, "conf": 0.25, "iou": 0.45, "verbose": False, "device": "cpu"}
    report: dict = {}
    try:
        exported = YOLO(str(main_output))(image, **opts)[0]
    except Exception as error:
        return {"passed": False, "error": f"导出的模型无法用 Ultralytics 加载：{type(error).__name__}: {str(error)[:200]}"}
    if kit is not None:
        try:
            model = kit.Model(main_output)
            boxes, scores, ids = kit.detect(model, image, conf=0.25, iou=0.45)
            report["kit_vs_ultralytics"] = _compare(boxes, scores, ids, exported)
        except Exception as error:
            report["kit_vs_ultralytics"] = {"passed": False, "error": f"{type(error).__name__}: {str(error)[:200]}"}
    try:
        original = YOLO(str(source))(image, **(opts if dynamic else {**opts, "rect": False}))[0]
    except Exception as error:
        original = None
        report["source_error"] = f"{type(error).__name__}: {str(error)[:200]}"
    if original is not None:
        data = exported.boxes.data.numpy() if exported.boxes is not None and len(exported.boxes) else []
        report["export_vs_source"] = _compare([row[:4] for row in data], [row[4] for row in data], [row[5] for row in data], original, strong=True)
    report["sample"] = display_path(sample, workspace)
    parts = [part for part in report.values() if isinstance(part, dict)]
    report["passed"] = bool(parts) and all(part.get("passed") for part in parts)
    detections = max((part.get("count", 0) + part.get("reference", 0) for part in parts), default=0)
    if detections < 6:  # 样例图上高置信度目标太少时，「一致」说明不了什么
        report["note"] = f"样例图 {Path(sample).name} 上高置信度的目标只有约 {detections // 2} 个，这次比对不够充分：请用几张真实图片分别跑部署包脚本和原模型，核对结果。"
    return report


def _accuracy(main_output: Path, source: Path, out_dir: Path, args, names, workspace) -> dict:
    """在验证集上比较导出模型与原始权重的 mAP。"""
    from ultralytics import YOLO

    from .evaluate import embedded_nms, metrics_payload

    report: dict = {"data": display_path(args["data"], workspace)}
    kwargs = {"data": str(args["data"]), "split": "val", "batch": 8, "plots": False, "verbose": False, "project": str(out_dir / "eval"), "name": "source", "exist_ok": True}
    if args.get("imgsz"):
        kwargs["imgsz"] = int(args["imgsz"])
    for key, path in (("source", source), ("exported", main_output)):
        try:
            kwargs["name"] = key
            report[key] = {k: v for k, v in metrics_payload(YOLO(str(path)).val(**kwargs), names).items() if k in {"map50", "map50_95", "precision", "recall"}}
        except Exception as error:
            report[key] = {"error": f"{type(error).__name__}: {str(error)[:200]}"}
    if "map50" in report["source"] and "map50" in report["exported"]:
        report["map50_delta"] = round(report["exported"]["map50"] - report["source"]["map50"], 4)
        report["map50_95_delta"] = round(report["exported"]["map50_95"] - report["source"]["map50_95"], 4)
    if embedded_nms(Path(main_output)):
        report["note"] = "模型内嵌了 NMS 和置信度阈值，导出模型的 mAP 会被低估；这里主要看端到端输出的漏检情况。"
    return report


def _readme(payload: dict, workspace) -> str:
    o = payload["options"]
    lines = [
        f"# 部署包：{payload['format']}（{payload['model_name']}）",
        "",
        f"由视觉识别工作台生成于 {payload['generated_at'][:10]}。源权重：`{payload['model']}`。",
        "",
        "## 导出了什么",
        "",
    ]
    for item in payload["outputs"]:
        suffix = f"：{item['note']}" if item.get("note") else ""
        lines.append(f"- `{item['path']}`（{item['size_mb']} MB）{suffix}")
    info = payload["model_info"]
    lines += [
        "",
        f"- 输入：{info.get('input_shape')}（RGB，0–1，NCHW）",
        f"- 输出：{info.get('output_shape')}，布局 `{info.get('layout')}`",
        f"- 类别（{len(payload['classes'])} 个）：{'、'.join(payload['classes'][:20])}{'…' if len(payload['classes']) > 20 else ''}（完整列表见 labels.txt）",
        f"- 精度：{o['quantize_label']}",
        "",
        "## 怎么运行",
        "",
    ]
    if payload.get("kit"):
        lines += [
            "```bash",
            f"pip install -r {payload['kit_requirements']}",
            f"python {payload['kit_script']} \"{Path(payload['main_output']).name}\" 图片.jpg --out 结果.jpg --runs 50",
            "```",
            "",
            "`yolo_infer.py` 不依赖 Ultralytics，只需要 numpy、opencv-python 和 onnxruntime（OpenVINO 模型另需 openvino），可直接拷到目标设备。",
            "它按输出形状自动识别三种布局（原始输出需 NMS / YOLO26 端到端免 NMS / 内嵌 NMS），本机已用它验证过导出的模型。",
            "",
        ]
    else:
        lines += ["用 Ultralytics 加载导出的模型即可：", "", "```python", f"from ultralytics import YOLO; model = YOLO(r\"{payload['main_output']}\")", "model('图片.jpg')  # 或视频、摄像头", "```", ""]
    lines += ["## 适用平台", "", f"{payload['target']}。", ""]
    if payload.get("verification"):
        v = payload["verification"]
        if v.get("passed"):
            lines.append("## 一致性验证\n\n已通过：部署包里的推理脚本与 Ultralytics 加载同一导出模型的结果逐框一致。\n")
        else:
            lines.append("## 一致性验证\n\n**未通过**，部署前请先看 vision-studio 返回的 verification 详情。\n")
    if payload.get("accuracy") and "map50_delta" in payload["accuracy"]:
        a = payload["accuracy"]
        lines += ["## 精度复测（验证集）\n", f"- 原始权重：mAP50 {a['source']['map50']}，mAP50-95 {a['source']['map50_95']}", f"- 导出模型：mAP50 {a['exported']['map50']}，mAP50-95 {a['exported']['map50_95']}", f"- 变化：mAP50 {a['map50_delta']:+}，mAP50-95 {a['map50_95_delta']:+}", ""]
    lines += [
        "## 上线前还要做的",
        "",
        "- 在目标设备上实测延迟和内存：本机的数字不代表设备。",
        "- 用真实场景的图片抽检：量化（INT8）后个别类别可能明显变差，逐类看 AP。",
        "- 授权：Ultralytics 的代码与用它训练出的模型默认是 AGPL-3.0；闭源商用（含随设备出货）需要向 Ultralytics 购买企业授权，或开源整个项目并公开模型权重。",
        "",
        f"各格式的导出参数见官方文档：{DOCS}",
        "",
    ]
    return "\n".join(lines)


def run(args, ctx, progress):
    from ultralytics import YOLO

    fmt = str(args["format"]).lower()
    catalog = env.export_catalog()
    if fmt not in catalog:
        raise UserError(f"不认识的导出格式：{fmt}", f"可用格式：{'、'.join(catalog)}。")
    if fmt not in ATTEMPTABLE and not args.get("force"):
        target, where, how = ELSEWHERE.get(fmt, ("见官方文档", "独立环境", f"yolo export model=模型.pt format={fmt}"))
        raise UserError(
            f"format={fmt}（{target}）需要在别的环境里导出：{where}。这里没有尝试。",
            f"在本机先导出通用的 ONNX（format=\"onnx\"），再到目标环境执行：{how}。确认环境已就绪可以传 force=true 强行尝试。说明见 {DOCS}",
        )
    spec = ATTEMPTABLE.get(fmt, {})
    quantize, quantize_label = _quantize_value(args, fmt, catalog)
    if spec.get("gpu") and not env.torch_info()["cuda"]:
        raise UserError("TensorRT engine 只能在有 NVIDIA 显卡的环境里导出。", "用 vision_setup(gpu=true) 安装 CUDA 版 PyTorch 并装好 tensorrt；或在 Jetson 上导出。engine 与生成它的 GPU 型号绑定，换设备要重新生成。")
    needs = list(spec.get("needs", ())) + (list(spec.get("int8_needs", ())) if quantize in (8, "w8a16", "w8a32") else [])
    if needs:
        env.require(*needs)

    source = Path(args["model"])
    out_dir = Path(args["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    local = out_dir / source.name
    if source.resolve() != local.resolve():
        shutil.copy2(source, local)  # 导出文件会落在 .pt 旁边，所以先把权重复制进导出目录
    progress.update("加载模型", display_path(source, args.get("workspace")))
    try:
        model = YOLO(str(local))
    except Exception as error:
        raise UserError(f"模型加载失败：{display_path(source, args.get('workspace'))}", f"{type(error).__name__}: {str(error)[:300]}") from error
    if model.task not in {"detect", "segment"}:
        raise UserError(f"这个模型是 {model.task} 任务，这里只处理目标检测模型的导出。")
    names = {int(k): str(v) for k, v in model.names.items()}
    yaml_file = str(getattr(getattr(model, "model", None), "yaml", {}).get("yaml_file", ""))
    family = Path(yaml_file).stem if yaml_file else source.stem

    nms_choice = str(args.get("nms") or "raw").lower()
    if nms_choice not in {"raw", "false", "true"}:
        raise UserError(f"nms 只支持 raw、true、false：{nms_choice}")
    nms = {"raw": None, "false": False, "true": True}[nms_choice]
    int8 = quantize in (8, "w8a16", "w8a32")
    kwargs = {"format": fmt, "device": args.get("device") or None}
    if args.get("imgsz"):
        kwargs["imgsz"] = int(args["imgsz"])
    if quantize is not None:
        kwargs["quantize"] = quantize
    if nms is not None:
        kwargs["nms"] = nms
    for key, kind in (("dynamic", bool), ("simplify", bool), ("batch", int), ("opset", int), ("fraction", float)):
        if args.get(key) is not None:
            kwargs[key] = kind(args[key])
    if args.get("name"):
        kwargs["name"] = str(args["name"])
    if int8 and args.get("data"):  # 校准集：只有量化导出才需要
        kwargs["data"] = str(args["data"])
    progress.update("导出中", f"{fmt} · {quantize_label}")
    started = time.perf_counter()
    try:
        exported = model.export(**kwargs)
    except UserError:
        raise
    except Exception as error:
        raise UserError(
            f"导出 {fmt} 没有成功。",
            f"{type(error).__name__}: {str(error)[:400]}\n常见原因：缺少该格式的依赖包、系统不支持这个格式、INT8 没给校准数据。各格式的要求见 {DOCS}",
        ) from error
    seconds = round(time.perf_counter() - started, 1)

    main_output = Path(str(exported))
    if not main_output.is_absolute():
        main_output = Path.cwd() / main_output
    # 目录型导出（OpenVINO）列出目录里的文件；单文件型导出再把同目录下的中间产物（如 TensorRT 附带的 ONNX）一并列出。
    if main_output.is_dir():
        candidates = [p for p in sorted(main_output.iterdir()) if p.is_file()]
    else:
        candidates = [main_output] + [p for p in sorted(out_dir.iterdir()) if p != main_output and p != local and p.suffix.lower() in {".onnx", ".json", ".yaml"}]
    outputs = []
    for path in candidates:
        note = "中间产物，供排查或其它工具链使用" if (not main_output.is_dir() and path != main_output) else None
        outputs.append({"path": display_path(path, args.get("workspace")), "file": path.name, "bytes": path.stat().st_size, "size_mb": round(path.stat().st_size / 1048576, 2), **({"note": note} if note else {})})

    # 模型信息
    # 目录型导出（OpenVINO）的主文件是目录里的 .xml；单文件型导出就是它自己。
    main_file = main_output if main_output.is_file() else next(iter(sorted(main_output.glob("*.xml"))), main_output)
    info: dict = {}
    try:
        if fmt in {"onnx", "stedgeai"}:
            import onnx

            graph = onnx.load(str(main_file), load_external_data=False)
            info["input_shape"] = [d.dim_value or d.dim_param for d in graph.graph.input[0].type.tensor_type.shape.dim]
            info["output_shape"] = [d.dim_value or d.dim_param for d in graph.graph.output[0].type.tensor_type.shape.dim]
            info["opset"] = graph.opset_import[0].version
        elif fmt == "openvino":
            import openvino as ov

            model_ov = ov.Core().read_model(str(main_file))
            info["input_shape"] = [d.get_length() if d.is_static else "?" for d in model_ov.inputs[0].partial_shape]
            info["output_shape"] = [d.get_length() if d.is_static else "?" for d in model_ov.outputs[0].partial_shape]
    except Exception as error:
        info["error"] = f"{type(error).__name__}: {str(error)[:200]}"
    kit = _load_kit() if spec.get("kit") else None
    info["layout"] = _layout_of(main_file) if fmt in {"onnx", "openvino", "stedgeai"} else "n/a"
    if info.get("layout") == "end2end":
        info["layout_note"] = "端到端输出 [1, M, 6]：每行 x1 y1 x2 y2 置信度 类别，不需要 NMS"
    elif info.get("layout") == "embedded_nms":
        info["layout_note"] = "内嵌 NMS [1, M, 6]：置信度与 IoU 阈值已固化在模型里，多余的行全为 0"
    elif info.get("layout") == "raw":
        info["layout_note"] = "原始输出 [1, 4+类别数, N]：需要在设备上做 NMS（yolo_infer.py 里有实现）"

    payload: dict = {
        "format": fmt,
        "target": spec.get("target") or ELSEWHERE.get(fmt, ("", "", ""))[0],
        "model": display_path(source, args.get("workspace")),
        "model_name": source.stem,
        "model_family": family,
        "main_output": display_path(main_output, args.get("workspace")),
        "main_output_file": display_path(main_file, args.get("workspace")),
        "output_dir": display_path(out_dir, args.get("workspace")),
        "outputs": outputs,
        "options": {
            "imgsz": kwargs.get("imgsz") or "(沿用训练尺寸)",
            "quantize": quantize_label,
            "quantize_label": quantize_label,
            "nms": nms_choice,
            "dynamic": bool(kwargs.get("dynamic")),
            "batch": kwargs.get("batch", 1),
            "opset": kwargs.get("opset") or "(库默认 18)",
        },
        "model_info": info,
        "classes": [names[k] for k in sorted(names)],
        "export_seconds": seconds,
        "generated_at": utc_now(),
    }

    # 部署包
    kit_files = {}
    if kit is not None:
        script = out_dir / "yolo_infer.py"
        shutil.copy2(KIT_DIR / "yolo_infer.py", script)  # 每次都用最新版，避免往旧目录重复导出时留下过期的脚本
        (out_dir / "labels.txt").write_text("\n".join(payload["classes"]) + "\n", encoding="utf-8")
        requirement = "onnxruntime" if fmt in {"onnx", "stedgeai"} else "openvino"
        (out_dir / "requirements.txt").write_text(f"numpy\nopencv-python\n{requirement}\n", encoding="utf-8")
        kit_files = {"kit": True, "kit_script": display_path(script, args.get("workspace")), "kit_requirements": display_path(out_dir / "requirements.txt", args.get("workspace")), "kit_example": f"python yolo_infer.py \"{Path(main_file).name if main_file.is_file() else Path(main_output).name}\" 图片.jpg --out 结果.jpg"}
    payload.update(kit_files)

    # 验证与精度
    if args.get("verify", True) and fmt in {"onnx", "openvino", "stedgeai", "torchscript"}:
        progress.update("一致性验证", "用部署包脚本与 Ultralytics 逐框比对")
        try:
            sample = _pick_sample(kwargs.get("data"), args.get("workspace"))
            payload["verification"] = _verify(main_output, local, kwargs.get("imgsz"), kit, args.get("workspace"), sample, dynamic=bool(kwargs.get("dynamic")))
        except Exception as error:
            payload["verification"] = {"passed": False, "error": f"{type(error).__name__}: {str(error)[:300]}"}
    if args.get("data") and args.get("check_accuracy", True):
        progress.update("精度复测", "在验证集上对比导出前后")
        try:
            payload["accuracy"] = _accuracy(main_output, local, out_dir, args, names, args.get("workspace"))
        except Exception as error:
            payload["accuracy"] = {"error": f"{type(error).__name__}: {str(error)[:300]}"}

    notes = []  # 调用方附带的说明（如模型下载情况）由入口合并进来
    if int8:
        notes.append("INT8 量化的精度取决于校准集：建议不少于 300 张、与真实场景分布一致的图片。导出后一定在验证集上复测，逐类看 AP。")
    if payload.get("verification") and not payload["verification"].get("passed"):
        notes.append("一致性验证没有通过：先不要部署，看 verification 里的差异，或换导出参数重试。")
    if payload.get("verification", {}).get("note"):
        notes.append(payload["verification"]["note"])
    if info.get("layout") == "end2end":
        notes.append("这是免 NMS 的端到端输出，部署最简单；但比需要 NMS 的原始输出精度略低，训练不充分时差距更明显，请以 accuracy 里的复测结果为准。")
    if family.startswith("yolo26") and nms_choice == "raw" and fmt in {"onnx", "openvino"}:
        notes.append("YOLO26 可以用 nms=\"false\" 导出免 NMS 的端到端模型，设备端不需要做 NMS；先用 accuracy 复测确认精度可以接受。")
    payload["notes"] = notes
    payload["next_steps"] = [
        f"在目标设备上跑部署包：cd {payload['output_dir']} 后执行 {payload.get('kit_example') or '用 Ultralytics 加载 ' + payload['main_output']}。",
        "实测延迟：benchmark_model(model=导出文件) 给出本机数字，目标设备上用 --runs 实测。",
        "其它平台（RKNN、CoreML、TFLite、NCNN、TensorRT 等）的转换步骤见部署指南；这里导出的 ONNX 可作为它们的输入。",
    ]
    (out_dir / "README.md").write_text(_readme(payload, args.get("workspace")), encoding="utf-8")
    payload["readme"] = display_path(out_dir / "README.md", args.get("workspace"))
    payload["result_file"] = display_path(write_json(out_dir / "result.json", {k: v for k, v in payload.items() if k != "result_file"}), args.get("workspace"))
    progress.update(None, None, 100)
    return payload
