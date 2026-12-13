"""视觉识别工作台的运行时：由 MCP 服务以 ``python -I -u cli.py`` 方式启动，一次调用执行一条命令。

约定见 ``cli.py``：参数从请求文件读入，结果写到响应文件；标准输出只放诊断，不承载协议。
"""
from __future__ import annotations

import importlib

from .common import UserError, Progress

# 命令名 → (模块, 函数)。环境体检不在这里：MCP 层自己探测 Python 和依赖。
COMMANDS = {
    "detect": ("detect", "run"),
    "ocr": ("ocr", "run"),
    "face_detect": ("face", "run_detect"),
    "face_enroll": ("face", "run_enroll"),
    "face_recognize": ("face", "run_recognize"),
    "face_verify": ("face", "run_verify"),
    "face_forget": ("face", "run_forget"),
    "dataset_prepare": ("dataset", "run"),
    "train": ("train", "run"),
    "evaluate": ("evaluate", "run"),
    "export": ("export", "run"),
    "benchmark": ("benchmark", "run"),
}


def dispatch(command: str, args: dict, context: dict, progress_path) -> dict:
    """执行一条命令。用到重依赖的模块在这里才导入，所以 ``env.prepare()`` 一定排在它们前面。"""
    if command not in COMMANDS:
        raise UserError(f"未知的命令：{command}", f"可用命令：{'、'.join(sorted(COMMANDS))}。")
    module_name, function = COMMANDS[command]
    module = importlib.import_module(f".{module_name}", __package__)
    progress = Progress(progress_path, {"command": command})
    return getattr(module, function)(args or {}, context or {}, progress)
