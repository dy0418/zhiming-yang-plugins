# 把 LaTeX 公式批量渲染成透明背景的 PNG（matplotlib mathtext），由 build-courseware.mjs 调用。
# 输入（标准输入，JSON）：{"color": "#1B2430", "items": [{"latex": "x=\\frac{1}{2}"}, ...]}
# 输出（标准输出，JSON）：{"results": [{"ok": true, "w": 917, "h": 311, "png": "<base64>"}, {"ok": false, "error": "原因"}, ...]}
# 统一按 100pt、300dpi 渲染，放置时再按目标字号缩放。只依赖 matplotlib 和 Pillow。

import base64
import io
import json
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from PIL import Image

matplotlib.rcParams["mathtext.fontset"] = "stix"
matplotlib.rcParams["mathtext.default"] = "it"
BASE_PT = 100.0
DPI = 300.0


def render(latex, color):
    fig = plt.figure(figsize=(0.01, 0.01), dpi=DPI)
    fig.text(0, 0, f"${latex}$", fontsize=BASE_PT, color=color)
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=DPI, transparent=True, bbox_inches="tight", pad_inches=0.02)
    plt.close(fig)
    data = buf.getvalue()
    w, h = Image.open(io.BytesIO(data)).size
    return {"ok": True, "w": w, "h": h, "png": base64.b64encode(data).decode("ascii")}


def main():
    req = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    color = req.get("color", "#000000")
    results = []
    for item in req.get("items", []):
        try:
            results.append(render(item["latex"], color))
        except Exception as error:  # 单条公式出错不影响其余公式，调用方会对出错的公式改用文字
            results.append({"ok": False, "error": str(error)[:400]})
    json.dump({"results": results}, sys.stdout)


if __name__ == "__main__":
    main()
