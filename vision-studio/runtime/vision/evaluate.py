"""模型评估：在验证集上算 mAP 等指标，整理成每个类别的精度 / 召回 / AP 和漏检、误检情况。"""
from __future__ import annotations

import time
from pathlib import Path

from . import env
from .common import UserError, display_path, utc_now, write_json


def metrics_payload(metrics, names) -> dict:
    """DetMetrics → 可序列化结构。names 是「类别序号 → 名称」。"""
    box = metrics.box
    per_class = []
    confusion = metrics.confusion_matrix.matrix if getattr(metrics, "confusion_matrix", None) is not None else None
    counts = getattr(metrics, "nt_per_class", None)
    class_index = getattr(box, "ap_class_index", None)
    for i, cid in enumerate([] if class_index is None else list(class_index)):
        cid = int(cid)
        p, r, ap50, ap = box.class_result(i)
        entry = {
            "class_id": cid,
            "name": str(names.get(cid, cid)),
            "precision": round(float(p), 4),
            "recall": round(float(r), 4),
            "ap50": round(float(ap50), 4),
            "ap": round(float(ap), 4),
        }
        if counts is not None and cid < len(counts):
            entry["instances"] = int(counts[cid])
        if confusion is not None and confusion.shape[0] > max(cid, 0) + 1:
            background = confusion.shape[1] - 1
            entry["missed"] = int(confusion[cid, background])  # 真值是该类、被判成背景：漏检
            entry["false_positives"] = int(confusion[background, cid])  # 背景被判成该类：误检
        per_class.append(entry)
    values = metrics.results_dict
    speed = {k: round(float(v), 2) for k, v in (metrics.speed or {}).items() if float(v) > 0}
    return {
        "map50": round(float(values.get("metrics/mAP50(B)", box.map50)), 4),
        "map50_95": round(float(values.get("metrics/mAP50-95(B)", box.map)), 4),
        "map75": round(float(box.map75), 4),
        "precision": round(float(values.get("metrics/precision(B)", box.mp)), 4),
        "recall": round(float(values.get("metrics/recall(B)", box.mr)), 4),
        "per_class": per_class,
        "ms_per_image": speed,
    }


def embedded_nms(model_path: Path) -> bool:
    """ONNX 导出时是否把 NMS 和置信度阈值固化进了模型（这样的模型不适合用来量 mAP）。"""
    if model_path.suffix.lower() != ".onnx" or not model_path.is_file():
        return False
    try:
        import ast

        import onnx

        props = {p.key: p.value for p in onnx.load(str(model_path), load_external_data=False).metadata_props}
        export_args = ast.literal_eval(props.get("args", "{}"))
        return isinstance(export_args, dict) and export_args.get("nms") is True
    except Exception:
        return False


def diagnose(metrics: dict) -> list[str]:
    """把指标翻译成人能读的结论和下一步。"""
    notes = []
    if metrics["map50"] < 0.3:
        notes.append("mAP50 偏低（低于 0.3）：先看验证集预览和混淆矩阵，多半是标注有误、类别不一致，或每个类别的图片太少。")
    elif metrics["map50"] < 0.6:
        notes.append("mAP50 中等（0.3–0.6）：可以试用更大的模型（如 s 或 m）、加大 epochs，或补充不同场景的图片。")
    else:
        notes.append(f"mAP50 为 {metrics['map50']:.3f}，整体可用；下面几条是需要单独处理的类别。")
    gaps = [c for c in metrics["per_class"] if c["ap50"] < 0.5]
    for cls in sorted(gaps, key=lambda c: c["ap50"])[:6]:
        detail = []
        if cls.get("instances") is not None and cls["instances"] < 30:
            detail.append(f"验证集里只有 {cls['instances']} 个样本")
        if cls.get("missed", 0) > 0 and cls.get("missed", 0) >= 0.5 * max(1, cls.get("instances") or 1):
            detail.append(f"漏检多（{cls['missed']} 个）")
        if cls.get("false_positives", 0) > max(3, cls.get("missed", 0)):
            detail.append(f"误检多（{cls['false_positives']} 个）")
        if cls["recall"] < 0.5 and cls["precision"] >= 0.6:
            detail.append("召回低：目标偏小、遮挡多，或这类样本不够")
        if cls["precision"] < 0.5 and cls["recall"] >= 0.6:
            detail.append("精度低：容易和背景或相似类别混淆")
        notes.append(f"类别「{cls['name']}」AP50 只有 {cls['ap50']:.3f}" + (f"：{'；'.join(detail)}" if detail else ""))
    if not gaps and metrics["per_class"]:
        notes.append("所有类别的 AP50 都在 0.5 以上。")
    return notes


def run(args, ctx, progress):
    from ultralytics import YOLO

    from .detect import _device, _trained_imgsz

    model_path = Path(args["model"])
    data = Path(args["data"])
    try:
        model = YOLO(str(model_path))
    except Exception as error:
        raise UserError(f"模型加载失败：{display_path(model_path, args.get('workspace'))}", f"{type(error).__name__}: {str(error)[:300]}") from error
    if model.task not in {"detect", "segment"}:
        raise UserError(f"这个模型是 {model.task} 任务，不是目标检测模型。")
    out_dir = Path(args["out_dir"])
    names = {int(k): str(v) for k, v in model.names.items()}
    device = _device(args.get("device"))
    imgsz = args.get("imgsz") or _trained_imgsz(model)
    kwargs = {
        "data": str(data),
        "split": args.get("split") or "val",
        "batch": int(args.get("batch") or 8),
        "device": device,
        "plots": True,
        "project": str(out_dir),
        "name": "eval",
        "exist_ok": True,
        "verbose": False,
    }
    if imgsz:
        kwargs["imgsz"] = int(imgsz)
    progress.update("评估中", f"{display_path(model_path, args.get('workspace'))} · {kwargs['split']} 集")
    started = time.perf_counter()
    try:
        metrics = model.val(**kwargs)
    except UserError:
        raise
    except Exception as error:
        raise UserError("评估没有跑完。", f"{type(error).__name__}: {str(error)[:400]}") from error
    payload = metrics_payload(metrics, names)
    payload["seconds"] = round(time.perf_counter() - started, 2)
    notes = diagnose(payload)
    if embedded_nms(model_path):
        notes.insert(0, "这个模型导出时内嵌了 NMS 和置信度阈值，低置信度的候选在模型里已被丢弃，算出的 mAP 偏低；要比较精度请用原始 .pt 或未内嵌 NMS 的导出。")
    save_dir = Path(str(metrics.save_dir))
    plots = {p.name: display_path(p, args.get("workspace")) for p in sorted(save_dir.glob("*.png"))} if save_dir.is_dir() else {}
    samples = {p.name: display_path(p, args.get("workspace")) for p in sorted(save_dir.glob("val_batch*_pred.jpg"))[:4]}
    result = {
        "model": display_path(model_path, args.get("workspace")),
        "data_yaml": display_path(data, args.get("workspace")),
        "split": kwargs["split"],
        "imgsz": kwargs.get("imgsz"),
        "device": device or ("cuda:0" if env.torch_info()["cuda"] else "cpu"),
        "metrics": payload,
        "plots": plots,
        "prediction_samples": samples,
        "notes": notes,
        "generated_at": utc_now(),
    }
    result["result_file"] = display_path(write_json(out_dir / "result.json", result), args.get("workspace"))
    return result
