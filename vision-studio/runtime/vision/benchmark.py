"""测速：在本机测模型的延迟和帧率。数字只代表本机；目标设备上请用部署包里的 yolo_infer.py --runs 实测。"""
from __future__ import annotations

import os
import platform
import statistics
import time
from pathlib import Path

from . import env
from .common import UserError, display_path, imread, utc_now, write_json


def _stats(values: list[float]) -> dict:
    if not values:
        return {}
    avg = statistics.fmean(values)
    ordered = sorted(values)
    return {
        "avg_ms": round(avg, 2),
        "p50_ms": round(statistics.median(values), 2),
        "p95_ms": round(ordered[min(len(ordered) - 1, int(0.95 * len(ordered)))], 2),
        "min_ms": round(ordered[0], 2),
        "fps": round(1000 / avg, 1) if avg else None,
        "runs": len(values),
    }


def _machine() -> dict:
    info = env.torch_info()
    return {
        "cpu": platform.processor() or os.environ.get("PROCESSOR_IDENTIFIER") or platform.machine(),
        "gpu": info["devices"] or None,
        "cuda": info["cuda"],
        "torch_threads": info.get("inference_threads") or info.get("threads"),
        "python": platform.python_version(),
        "system": f"{platform.system()} {platform.release()}",
    }


def _pure_inference_capable(path: Path) -> bool:
    suffix = path.suffix.lower()
    return suffix == ".onnx" or suffix == ".xml" or (path.is_dir() and any(path.glob("*.xml")))


def run(args, ctx, progress):
    from ultralytics.utils import ASSETS

    from .detect import _device, _load, _trained_imgsz

    model_path = Path(args["model"])
    out_dir = Path(args["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    model = _load(model_path)
    imgsz = int(args.get("imgsz") or _trained_imgsz(model) or 640)
    warmup = max(1, min(int(args.get("warmup") or 10), 100))
    runs = max(3, min(int(args.get("runs") or 50), 1000))
    device = _device(args.get("device")) or ("0" if env.torch_info()["cuda"] else "cpu")
    image = imread(Path(ASSETS) / "bus.jpg")
    machine = _machine()

    # 端到端：Ultralytics 的完整流程，含预处理和 NMS 等后处理。
    progress.update("端到端测速", f"预热 {warmup} 次")
    times: list[float] = []
    breakdown: dict[str, list[float]] = {"preprocess": [], "inference": [], "postprocess": []}
    try:
        for _ in range(warmup):
            model.predict(image, imgsz=imgsz, device=device, verbose=False)
        for i in range(runs):
            progress.update("端到端测速", f"{i + 1}/{runs}", (i + 1) / runs * 50)
            started = time.perf_counter()
            result = model.predict(image, imgsz=imgsz, device=device, verbose=False)[0]
            times.append((time.perf_counter() - started) * 1000)
            for key in breakdown:
                if result.speed and result.speed.get(key) is not None:
                    breakdown[key].append(float(result.speed[key]))
    except UserError:
        raise
    except Exception as error:
        raise UserError("测速没有跑完。", f"{type(error).__name__}: {str(error)[:300]}") from error

    payload: dict = {
        "model": display_path(model_path, args.get("workspace")),
        "model_mb": round(model_path.stat().st_size / 1048576, 2) if model_path.is_file() else None,
        "imgsz": imgsz,
        "device": str(device),
        "machine": machine,
        "end_to_end": {**_stats(times), "breakdown_ms": {k: round(statistics.fmean(v), 2) for k, v in breakdown.items() if v}},
        "notes": [
            "这是本机的数字，batch=1，测试图 1080×810。目标设备（Jetson、瑞芯微、手机等）请把部署包拷过去，用 yolo_infer.py --runs 实测。",
            f"本机 PyTorch 用了 {machine['torch_threads']} 个 CPU 线程；线程数不同，CPU 上的数字不能直接比较。",
        ],
        "generated_at": utc_now(),
    }

    # 纯模型推理：只跑网络前向，不含预处理和后处理，更接近设备上只剩算子耗时的情况。
    if _pure_inference_capable(model_path):
        from .export import _load_kit

        try:
            kit = _load_kit()
            pure = kit.Model(model_path, "cpu" if device == "cpu" else "cuda")
            size = pure.input_size or pure.metadata_size or (imgsz, imgsz)
            blob, _, _ = kit.prepare(image, size)
            for _ in range(warmup):
                pure.run(blob)
            model_times = []
            for i in range(runs):
                progress.update("纯模型测速", f"{i + 1}/{runs}", 50 + (i + 1) / runs * 50)
                started = time.perf_counter()
                pure.run(blob)
                model_times.append((time.perf_counter() - started) * 1000)
            payload["model_only"] = {**_stats(model_times), "backend": pure.backend, "input_shape": [int(v) for v in blob.shape], "note": "只含网络前向，不含图像预处理和 NMS 等后处理"}
        except Exception as error:
            payload["model_only"] = {"error": f"{type(error).__name__}: {str(error)[:200]}"}

    write_json(out_dir / "result.json", payload)
    progress.update(None, None, 100)
    return payload
