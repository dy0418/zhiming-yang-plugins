"""与第三方库运行环境有关的准备。``prepare()`` 必须在 import ultralytics / cv2 之前调用。"""
from __future__ import annotations

import os
import shutil
from pathlib import Path

from .common import UserError


def prepare(data_dir) -> None:
    config = Path(data_dir) / "ultralytics"
    os.environ["YOLO_CONFIG_DIR"] = str(config)  # 配置、字体都收进插件数据目录，不碰用户的全局 Ultralytics 设置
    os.environ["YOLO_AUTOINSTALL"] = "false"  # 缺依赖时直接报错，由 vision_setup 决定装什么
    os.environ["YOLO_OFFLINE"] = "true"  # 不做联网检查和同步
    os.environ["YOLO_VERBOSE"] = "false"
    os.environ["ULTRALYTICS_SAFE_LOAD"] = "1"  # .pt 用白名单方式加载：来源不明的权重不能当代码执行
    _seed_font(config / "Ultralytics" / "Arial.ttf")
    _quiet_opencv()


def _seed_font(target: Path) -> None:
    """训练画图时会去找 Arial.ttf，找不到就联网下载（先连 GitHub，连不上要白等超时）。用本机字体顶上。"""
    if target.is_file() and target.stat().st_size > 100_000:
        return
    sources = ["C:/Windows/Fonts/arial.ttf"]
    try:
        from matplotlib import get_data_path

        sources.append(os.path.join(get_data_path(), "fonts", "ttf", "DejaVuSans.ttf"))
    except Exception:
        pass
    source = next((s for s in sources if os.path.isfile(s)), None)
    if source:
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        except OSError:
            pass


def _quiet_opencv() -> None:
    try:
        import cv2

        cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
    except Exception:
        pass


def torch_info() -> dict:
    try:
        import torch

        devices = [torch.cuda.get_device_name(i) for i in range(torch.cuda.device_count())]
        (torch.ones((64, 64)) @ torch.ones((64, 64))).sum().item()  # 线程池懒初始化：不先算一下，读到的线程数不可靠
        info = {"cuda": bool(devices), "cuda_version": torch.version.cuda, "devices": devices, "threads": torch.get_num_threads()}
        try:
            from ultralytics.utils import NUM_THREADS

            # Ultralytics 一导入就把 OMP_NUM_THREADS 设成 1（降低训练时的 CPU 占用），所以 PyTorch 初始只有 1 个线程；
            # 它在每次 CPU 推理前会把线程数调回 NUM_THREADS，实际推理用的是后者。
            info["inference_threads"] = NUM_THREADS
        except Exception:
            pass
        return info
    except Exception as error:
        return {"cuda": False, "cuda_version": None, "devices": [], "error": f"{type(error).__name__}: {error}"[:200]}


def export_catalog() -> dict:
    """已安装版本支持的导出格式（直接读库里的表，不靠文档）：格式名 → 这一行。"""
    from ultralytics.engine.exporter import export_formats

    table = export_formats()
    rows = {}
    for i in range(1, len(table["Argument"])):
        rows[table["Argument"][i]] = {
            "format": table["Argument"][i],
            "label": table["Format"][i],
            "suffix": table["Suffix"][i],
            "cpu": bool(table["CPU"][i]),
            "gpu": bool(table["GPU"][i]),
            "arguments": list(table["Arguments"][i]),
            "env": table["Env"][i],
        }
    return rows


def require(*names: str) -> None:
    """按需检查可选依赖，没装时给出可照做的提示，而不是一句 ModuleNotFoundError。"""
    from importlib.util import find_spec

    missing = [name for name in names if find_spec(name) is None]
    if missing:
        raise UserError(
            f"这个功能需要还没安装的依赖：{'、'.join(missing)}。",
            "用 vision_setup 的 packages 参数安装（例如 packages=[\"openvino\"]），装完再试。",
        )
