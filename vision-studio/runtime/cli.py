"""运行时入口。MCP 服务这样启动它：

    python -I -u cli.py --request 请求.json --response 响应.json --progress 进度.json

- 请求文件是 JSON：{"command": 命令名, "args": {...}, "context": {"workspace", "data_dir", ...}}
- 结果写进响应文件：{"ok": true, "data": {...}} 或 {"ok": false, "error": {"message", "hint"}}
- 标准输出只放诊断：第三方库的 print 全部转进 stderr，和协议无关。
"""

import argparse
import json
import os
import sys
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # -I 模式下脚本目录不会自动进 sys.path


def _write(path: Path, payload: dict) -> None:
    from vision.common import jsonable

    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(jsonable(payload), ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def _decorate(data, request: dict, context: dict) -> None:
    """给结果补上所有命令共有的字段：调用方附带的说明（如模型下载情况）、落盘的结果文件位置。"""
    if not isinstance(data, dict):
        return
    from vision.common import display_path

    workspace = context.get("workspace")
    meta = request.get("meta") or {}
    notes = [str(note) for note in meta.get("notes") or [] if note]
    if notes:
        data["notes"] = notes + [str(note) for note in data.get("notes") or []]
    if meta.get("crops_dir"):
        data.setdefault("crops_dir", display_path(meta["crops_dir"], workspace))
    out_dir = Path(str((request.get("args") or {}).get("out_dir") or ""))
    for key, name in (("result_file", "result.json"), ("report_file", "dataset_report.json")):
        target = out_dir / name
        if str(out_dir) and target.is_file():
            data.setdefault(key, display_path(target, workspace))


def main() -> int:
    parser = argparse.ArgumentParser(description="vision-studio 运行时")
    parser.add_argument("--request", required=True)
    parser.add_argument("--response", required=True)
    parser.add_argument("--progress", required=True)
    options = parser.parse_args()
    response = Path(options.response)
    try:
        for stream in (sys.stdout, sys.stderr):
            stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    sys.stdout = sys.stderr

    try:
        request = json.loads(Path(options.request).read_text(encoding="utf-8"))
        command = request.get("command")
        context = request.get("context") or {}
        data_dir = context.get("data_dir")
        if not data_dir:
            raise RuntimeError("请求里缺少 context.data_dir")
        Path(data_dir).mkdir(parents=True, exist_ok=True)
        from vision import env
        from vision.common import set_workspace

        env.prepare(data_dir)  # 必须早于任何 import cv2 / ultralytics
        set_workspace(context.get("workspace"))  # 之后结果里的路径都按工作区换算成相对路径
        from vision import dispatch

        args = request.get("args") or {}
        data = dispatch(command, args, context, options.progress)
        _decorate(data, request, context)
        _write(response, {"ok": True, "data": data})
        return 0
    except Exception as error:
        from vision.common import UserError

        if isinstance(error, UserError):
            payload = {"message": error.message, "hint": error.hint}
        else:
            traceback.print_exc()
            message = f"{type(error).__name__}: {error}"
            payload = {"message": f"运行时内部错误：{message[:600]}", "hint": "看任务日志末尾的完整堆栈。"}
        try:
            _write(response, {"ok": False, "error": payload})
        except Exception:
            traceback.print_exc()
            return 1
        return 0


if __name__ == "__main__":
    sys.exit(main())
