"""训练自定义检测模型。训练可能跑几个小时，所以总在后台任务里执行：按批和按轮上报进度，结束后评估 best.pt 并给出诊断。"""
from __future__ import annotations

import csv
import sys
import time
from pathlib import Path

from . import env
from .common import UserError, display_path, utc_now, write_json
from .detect import _device, _load, _trained_imgsz
from .evaluate import diagnose, metrics_payload

# 允许透传给 Ultralytics 的训练参数（与 8.4.235 的配置项对齐）。其余键一律拒绝，拼错的参数不会被静默忽略。
OVERRIDES = {
    "epochs": int, "imgsz": int, "batch": int, "workers": int, "patience": int, "seed": int,
    "optimizer": str, "lr0": float, "lrf": float, "momentum": float, "weight_decay": float, "warmup_epochs": float, "cos_lr": bool,
    "close_mosaic": int, "mosaic": float, "mixup": float, "copy_paste": float, "degrees": float, "translate": float, "scale": float,
    "shear": float, "perspective": float, "hsv_h": float, "hsv_s": float, "hsv_v": float, "flipud": float, "fliplr": float, "bgr": float, "rect": bool, "multi_scale": float,
    "cache": str, "fraction": float, "freeze": int, "amp": bool, "deterministic": bool, "val": bool, "plots": bool, "save_period": int,
}


def _cast(key: str, kind, value):
    label = {int: "整数", float: "小数", bool: "布尔值", str: "字符串"}[kind]
    bad = UserError(f"训练参数 {key} 应该是{label}，收到的是 {value!r}。")
    if kind in (bool, str):
        if not isinstance(value, kind):
            raise bad
        return value
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise bad
    if kind is int and float(value) != int(value):
        raise bad
    return int(value) if kind is int else float(value)


def _overrides(args) -> dict:
    values = {}
    for key, kind in OVERRIDES.items():
        if args.get(key) is not None:
            values[key] = _cast(key, kind, args[key])
    for key, value in (args.get("extra") or {}).items():
        if key not in OVERRIDES:
            raise UserError(f"不支持的训练参数：{key}", f"extra 只接受这些：{'、'.join(sorted(OVERRIDES))}。")
        values[key] = _cast(key, OVERRIDES[key], value)
    return values


def _data_yaml(args) -> Path:
    data = Path(args["data"])
    if data.is_dir():
        found = next((p for p in (data / "data.yaml", data / "dataset.yaml") if p.is_file()), None)
        if found:
            return found
        raise UserError(f"数据集目录里没有 data.yaml：{display_path(data, args.get('workspace'))}", "先用 prepare_dataset 整理数据集，或直接传 data.yaml 的路径。")
    if not data.is_file():
        raise UserError(f"找不到 data.yaml：{display_path(data, args.get('workspace'))}", "先用 prepare_dataset 整理数据集，或直接传 data.yaml 的路径。")
    return data


def _history(run_dir: Path) -> dict | None:
    path = run_dir / "results.csv"
    if not path.is_file():
        return None
    try:
        with path.open(encoding="utf-8", newline="") as handle:
            rows = list(csv.DictReader(handle))
    except OSError:
        return None
    rows = [{k.strip(): v for k, v in row.items()} for row in rows]
    # 续训时，被中断的那一轮往往已经记过一次，接着训又会记一次：同一轮出现多次时以最后一次为准。
    deduped: dict = {}
    epoch_numbers: list[int] = []
    for row in rows:
        try:
            epoch = int(float(row["epoch"]))
        except (KeyError, TypeError, ValueError):
            deduped[f"row-{len(deduped)}"] = row
            epoch_numbers.append(len(epoch_numbers) + 1)
            continue
        if epoch in deduped:
            epoch_numbers.pop()
        deduped[epoch] = row
        epoch_numbers.append(epoch)
    rows = list(deduped.values())

    def column(*names):
        for name in names:
            values = []
            for row in rows:
                try:
                    values.append(float(row[name]))
                except (KeyError, TypeError, ValueError):
                    return None
            return values
        return None

    map95, map50 = column("metrics/mAP50-95(B)", "metrics/mAP50-95"), column("metrics/mAP50(B)", "metrics/mAP50")
    if not map95:
        return None
    best_index = max(range(len(map95)), key=lambda i: map95[i])
    series = {name: column(*names) for name, names in {
        "train_box_loss": ("train/box_loss",), "train_cls_loss": ("train/cls_loss",), "val_box_loss": ("val/box_loss",), "val_cls_loss": ("val/cls_loss",),
        "precision": ("metrics/precision(B)",), "recall": ("metrics/recall(B)",),
    }.items()}
    seconds = column("time")
    return {
        "epochs": len(map95),
        "best_epoch": epoch_numbers[best_index] if best_index < len(epoch_numbers) else best_index + 1,
        "best_map50_95": round(map95[best_index], 4),
        "best_map50": round(map50[best_index], 4) if map50 else None,
        "last_map50_95": round(map95[-1], 4),
        "last_map50": round(map50[-1], 4) if map50 else None,
        "series": {k: [round(v, 4) for v in vals] for k, vals in series.items() if vals},
        "seconds": round(seconds[-1], 1) if seconds and seconds[-1] > 0 else None,
    }


def _diagnose(history: dict | None, metrics: dict, epochs_requested: int, stopped_early: bool, device: str) -> list[str]:
    notes = diagnose(metrics)
    if not history or history["epochs"] < 2:
        return notes
    total = history["epochs"]
    best = history["best_epoch"]
    tail = max(1, total // 5)
    recent = history["series"].get("val_box_loss") or []
    if stopped_early:
        notes.append(f"训练提前在第 {total} 轮停止（计划 {epochs_requested} 轮）：连续多轮没有提升，best.pt 是第 {best} 轮的权重。")
    if best <= total - tail and not stopped_early:
        notes.append(f"最好的结果出现在第 {best} 轮，之后 {total - best} 轮没有再提升：这份数据大致训到头了，再加轮数帮助不大。")
    if len(recent) >= 4:
        lowest = min(recent)
        if recent[-1] > lowest * 1.25 and best < total:
            notes.append("验证集损失在后段回升、训练损失仍在下降：有过拟合迹象。可以加数据、加强增广（mosaic、mixup），或减少 epochs；best.pt 保存的是最优点。")
    return notes


def _next_steps(metrics: dict, best: Path, data: Path, workspace) -> list[str]:
    return [
        f"用自训模型识别：detect_objects(model=\"{display_path(best, workspace)}\", source=…)，imgsz 用训练时的尺寸。",
        f"对比精度：evaluate_detector(model=\"{display_path(best, workspace)}\", data=\"{display_path(data, workspace)}\")。",
        "导出部署：export_model(model=best.pt, format=\"onnx\")，再按目标平台选择格式（见部署指南）。",
    ]


def _progress(run_dir: Path) -> tuple[int | None, int]:
    """（计划的轮数, 已完成的轮数）。计划轮数从 args.yaml 读，已完成轮数是 results.csv 的行数。"""
    planned = None
    try:
        import yaml

        planned = int((yaml.safe_load((run_dir / "args.yaml").read_text(encoding="utf-8")) or {}).get("epochs") or 0) or None
    except (OSError, ValueError, TypeError):
        pass
    history = _history(run_dir)
    return planned, history["epochs"] if history else 0


def run(args, ctx, progress):
    from ultralytics import YOLO

    data = _data_yaml(args)
    run_dir = Path(args["run_dir"])
    workspace = args.get("workspace")
    resume = bool(args.get("resume"))
    started = time.perf_counter()
    if resume:
        last = run_dir / "weights" / "last.pt"
        if not last.is_file():
            raise UserError(f"没有找到可以续训的权重：{display_path(last, workspace)}", "resume 需要上次训练目录里的 weights/last.pt（至少训练完一轮才会有）。")
        planned, done = _progress(run_dir)
        # 实测：对已经跑完的训练执行 resume，库不会报错，而是用默认参数从头重训并覆盖原目录里的结果。所以在这里拦下。
        if planned and done >= planned:
            raise UserError(
                f"这次训练已经完成（{done}/{planned} 轮），没有可以续训的内容。",
                f"想在它的基础上继续训练：不要带 resume，把 model 设为 {display_path(run_dir / 'weights' / 'best.pt', workspace)}，重新设置 epochs，作为新一轮训练。",
            )
        progress.update("恢复训练", f"从第 {done + 1} 轮接着训（共 {planned or '?'} 轮）")
        model = YOLO(str(last))
        # 续训时把目录也带上，产物一定落回原训练目录。
        train_kwargs = {"resume": True, "project": str(run_dir.parent), "name": run_dir.name, "exist_ok": True}
    else:
        progress.update("加载模型", display_path(args["model"], workspace))
        model = _load(args["model"])
        cuda = env.torch_info()["cuda"]
        overrides = _overrides(args)
        train_kwargs = {
            "data": str(data),
            "project": str(run_dir.parent),
            "name": run_dir.name,
            "exist_ok": True,
            "device": _device(args.get("device")) or ("0" if cuda else "cpu"),
            "epochs": 100,
            "patience": 30,
            "batch": -1 if cuda else 8,
            "workers": 0 if sys.platform == "win32" else 8,
            "verbose": False,
        }
        imgsz = overrides.get("imgsz") or _trained_imgsz(model) or 640
        overrides["imgsz"] = int(imgsz)
        train_kwargs.update(overrides)
    requested = int(train_kwargs.get("epochs") or 0)

    def on_epoch(trainer):
        metrics = trainer.metrics or {}
        epochs = int(trainer.epochs)
        done = int(trainer.epoch) + 1
        progress.update(
            "训练中",
            f"第 {done}/{epochs} 轮完成",
            done / epochs * 100,
            epoch=done,
            epochs=epochs,
            map50=round(float(metrics["metrics/mAP50(B)"]), 4) if "metrics/mAP50(B)" in metrics else None,
            map50_95=round(float(metrics["metrics/mAP50-95(B)"]), 4) if "metrics/mAP50-95(B)" in metrics else None,
        )

    def on_batch(trainer):
        epochs = int(trainer.epochs)
        batches = max(1, int(getattr(trainer, "nb", 1) or 1))
        done = int(trainer.epoch) + min(1.0, int(getattr(trainer, "batch_i", 0)) / batches)
        progress.update("训练中", f"第 {int(trainer.epoch) + 1}/{epochs} 轮，第 {int(getattr(trainer, 'batch_i', 0))}/{batches} 批", done / epochs * 100, epoch=int(trainer.epoch) + 1, epochs=epochs)

    model.add_callback("on_fit_epoch_end", on_epoch)
    model.add_callback("on_train_batch_end", on_batch)
    try:
        model.train(**train_kwargs)
    except UserError:
        raise
    except Exception as error:
        raise UserError(
            "训练没有跑完。",
            f"{type(error).__name__}: {str(error)[:400]}\n常见原因：显存不够（把 batch 调小，或换更小的模型）、数据集路径不对（看 data.yaml）、图片损坏。",
        ) from error

    trainer = getattr(model, "trainer", None)
    save_dir = Path(str(getattr(trainer, "save_dir", run_dir)))
    best = Path(str(getattr(trainer, "best", ""))) if getattr(trainer, "best", None) else save_dir / "weights" / "best.pt"
    last = Path(str(getattr(trainer, "last", ""))) if getattr(trainer, "last", None) else save_dir / "weights" / "last.pt"
    if not best.is_file():
        best = save_dir / "weights" / "best.pt"
    if not best.is_file():
        raise UserError("训练结束了，但没有找到 weights/best.pt。", "看任务日志确认训练是否在第一轮之前就中断了。")
    history = _history(save_dir)
    completed = history["epochs"] if history else requested
    if resume:
        requested = planned or completed  # 续训沿用原训练计划的轮数
    stopped_early = bool(requested and completed < requested)

    progress.update("评估最佳权重", display_path(best, workspace), 99)
    names = {int(k): str(v) for k, v in model.names.items()}
    # 以训练器实际使用的参数为准：续训时这些参数来自上次的记录，而不是这次调用传入的。
    trained = getattr(trainer, "args", None)
    used_imgsz = getattr(trained, "imgsz", None) or train_kwargs.get("imgsz")
    used_device = getattr(trained, "device", None) or train_kwargs.get("device")
    eval_kwargs = {"data": str(data), "split": "val", "batch": 8, "plots": False, "project": str(save_dir), "name": "eval", "exist_ok": True, "verbose": False}
    if used_imgsz:
        eval_kwargs["imgsz"] = int(used_imgsz)
    try:
        metrics = metrics_payload(YOLO(str(best)).val(**eval_kwargs), names)
    except Exception as error:  # 评估失败不该让一次成功的训练白跑，降级成提示
        metrics = None
        print(f"[vision] post-train evaluation failed: {type(error).__name__}: {error}", file=sys.stderr)
    payload = {
        "run_dir": display_path(save_dir, workspace),
        "weights": {"best": display_path(best, workspace), "last": display_path(last, workspace) if last.is_file() else None},
        "data_yaml": display_path(data, workspace),
        "model": display_path(args["model"], workspace) if args.get("model") else f"续训 {display_path(last, workspace)}",
        "device": str(used_device or ("cuda:0" if env.torch_info()["cuda"] else "cpu")),
        "imgsz": used_imgsz,
        "epochs_requested": requested,
        "epochs_completed": completed,
        "stopped_early": stopped_early,
        "resumed": resume,
        "classes": [names[k] for k in sorted(names)],
        "metrics": metrics,
        "history": history,
        "plots": {p.name: display_path(p, workspace) for p in sorted(save_dir.glob("*.png"))},
        "prediction_samples": {p.name: display_path(p, workspace) for p in sorted(save_dir.glob("val_batch*_pred.jpg"))[:4]},
        "seconds": round(time.perf_counter() - started, 1),
        "next_steps": _next_steps(metrics, best, data, workspace),
        "generated_at": utc_now(),
    }
    if metrics:
        payload["notes"] = _diagnose(history, metrics, requested, stopped_early, payload["device"])
    write_json(save_dir / "result.json", {key: value for key, value in payload.items()})
    payload["result_file"] = display_path(save_dir / "result.json", workspace)
    progress.update(None, None, 100)
    return payload
