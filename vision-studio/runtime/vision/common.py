"""公共基础：错误类型、图片读写（兼容中文路径与手机照片方向）、列表、标注绘制、JSON 与进度。"""
from __future__ import annotations

import datetime as _dt
import json
import math
import os
import re
import sys
import unicodedata
from pathlib import Path

import numpy as np

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}
VIDEO_EXT = {".mp4", ".avi", ".mov", ".mkv", ".webm", ".m4v", ".wmv", ".mpg", ".mpeg", ".m2ts"}
PDF_EXT = {".pdf"}
MAX_IMAGE_PIXELS = 120_000_000  # 单张上限 1.2 亿像素，再大的先缩图
PALETTE = [
    (232, 92, 72), (46, 155, 245), (108, 199, 110), (160, 96, 232), (245, 190, 60),
    (70, 205, 210), (250, 130, 200), (140, 140, 140), (30, 120, 90), (200, 120, 40),
]


class UserError(Exception):
    """已经写成「原因 + 下一步」的错误：MCP 层原样转述给 Agent。"""

    def __init__(self, message: str, hint: str | None = None):
        super().__init__(message)
        self.message = message
        self.hint = hint


# ── 路径 ──

_workspace = None


def set_workspace(path) -> None:
    """登记当前工作区。之后 display_path 不传 workspace 也按它换算相对路径。"""
    global _workspace
    _workspace = path


def slug(value: str, max_len: int = 48) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).strip()
    text = re.sub(r'[\\/:*?"<>|\s]+', "-", text).strip(".-")
    return text[:max_len].rstrip(".-") or "item"


def display_path(path, workspace=None) -> str:
    """给 Agent 看的路径：工作区内给相对路径，工作区外给绝对路径。"""
    workspace = workspace or _workspace
    try:
        if not workspace:
            return str(path)
        rel = Path(path).resolve().relative_to(Path(workspace).resolve())
        return rel.as_posix() or "."
    except Exception:
        return str(path)


def ensure_dir(path) -> Path:
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    return path


def kind_of(path: Path) -> str:
    if path.is_dir():
        return "dir"
    ext = path.suffix.lower()
    if ext in IMAGE_EXT:
        return "image"
    if ext in VIDEO_EXT:
        return "video"
    if ext in PDF_EXT:
        return "pdf"
    return "other"


def list_files(path: Path, exts, recursive: bool = False, limit: int | None = None) -> list[Path]:
    """按名称排序的普通文件列表；跳过隐藏文件、符号链接目录和 `~$` 之类的临时文件。"""
    path = Path(path)
    if path.is_file():
        return [path] if path.suffix.lower() in exts else []
    it = path.rglob("*") if recursive else path.iterdir()
    found = []
    for item in it:
        try:
            name_ok = item.name and not item.name.startswith((".", "~$", "._")) and item.suffix.lower() in exts
            if name_ok and item.is_file() and not item.is_symlink():
                found.append(item)
        except OSError:
            continue
    if limit is not None and len(found) > limit:
        return sorted(found)[:limit]
    return sorted(found)


# ── JSON ──

def jsonable(value, _depth: int = 0):
    """转成可严格 JSON 序列化的结构：numpy 标量与数组、Path、集合、非有限浮点。"""
    if _depth > 24:
        return None
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating,)):
        value = float(value)
    if isinstance(value, (int, float)):
        return value if isinstance(value, int) or math.isfinite(value) else None
    if isinstance(value, (np.bool_,)):
        return bool(value)
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, dict):
        return {str(k): jsonable(v, _depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple, set, np.ndarray)):
        return [jsonable(v, _depth + 1) for v in (value.tolist() if isinstance(value, np.ndarray) else value)]
    if isinstance(value, bytes):
        return f"<{len(value)} bytes>"
    return str(value)


def write_json(path, data) -> Path:
    path = Path(path)
    ensure_dir(path.parent)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(jsonable(data), ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)
    return path


def read_json(path, default=None):
    path = Path(path)
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def utc_now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def round1(values):
    return [round(float(v), 1) for v in values]


# ── 图片读写 ──

def _orient(img, code):
    import cv2
    if code == 2:
        return cv2.flip(img, 1)
    if code == 3:
        return cv2.rotate(img, cv2.ROTATE_180)
    if code == 4:
        return cv2.flip(img, 0)
    if code == 5:
        return cv2.transpose(img)
    if code == 6:
        return cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
    if code == 7:
        return cv2.flip(cv2.transpose(img), -1)
    if code == 8:
        return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return img


def imread(path, apply_exif: bool = True):
    """读成 BGR。OpenCV 的 imread 在 Windows 上不支持中文路径，所以走 imdecode；手机照片按 EXIF 方向转正。

    解码时显式关掉 OpenCV 自带的 EXIF 转向（它和下面的手动转向叠加会转成 180°），方向统一由 _orient 处理。
    """
    import cv2
    path = Path(path)
    try:
        data = np.fromfile(path, dtype=np.uint8)
    except OSError as error:
        raise UserError(f"读不到图片：{path}") from error
    img = cv2.imdecode(data, cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    if img is None:
        raise UserError(f"无法解码图片（不是受支持的 JPG / PNG / BMP / WebP / TIFF，或文件已损坏）：{path}")
    if apply_exif:
        code = exif_orientation(path)
        if code:
            img = _orient(img, code)
    return img


def exif_orientation(path) -> int | None:
    try:
        from PIL import Image

        with Image.open(path) as im:
            code = im.getexif().get(0x0112)
        return code if isinstance(code, int) and code in (2, 3, 4, 5, 6, 7, 8) else None
    except Exception:
        return None


def imwrite(path, img) -> Path:
    """按扩展名编码写盘（同样是为了中文路径）。"""
    import cv2
    path = Path(path)
    ensure_dir(path.parent)
    ok, buffer = cv2.imencode(path.suffix if path.suffix else ".jpg", img)
    if not ok:
        raise UserError(f"图片编码失败（不支持的扩展名？）：{path.name}")
    buffer.tofile(path)
    return path


def shrink(img, max_side: int | None):
    """长边超过 max_side 时等比缩小，返回 (图片, 缩放系数)。"""
    import cv2
    if not max_side or max(img.shape[:2]) <= max_side:
        return img, 1.0
    scale = max_side / max(img.shape[:2])
    resized = cv2.resize(img, (max(1, round(img.shape[1] * scale)), max(1, round(img.shape[0] * scale))), interpolation=cv2.INTER_AREA)
    return resized, scale


# ── 字体与标注 ──

_FONT_CANDIDATES = {
    "win32": [
        "C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/msyhbd.ttc", "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/Deng.ttf", "C:/Windows/Fonts/simsun.ttc", "C:/Windows/Fonts/arial.ttf",
    ],
    "darwin": [
        "/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc", "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/Library/Fonts/Arial.ttf",
    ],
}
_FONT_CANDIDATES["default"] = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf", "/usr/share/fonts/truetype/droid/DroidSansFallback.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/dejavu/DejaVuSans.ttf",
]
_ASCII_ONLY = ("arial", "dejavu", "liberationsans", "helvetica")
_font_file = None
_font_cache: dict = {}


def find_font_file() -> str | None:
    """找一个能显示中文的系统字体；找不到就退到 matplotlib 自带的 DejaVu（只能显示西文）。"""
    global _font_file
    if _font_file is not None:
        return _font_file or None
    candidates = list(_FONT_CANDIDATES.get(sys.platform, _FONT_CANDIDATES["default"]))
    try:
        from matplotlib import get_data_path

        candidates.append(os.path.join(get_data_path(), "fonts", "ttf", "DejaVuSans.ttf"))
    except Exception:
        pass
    _font_file = next((c for c in candidates if os.path.isfile(c)), "")
    return _font_file or None


def ascii_only_font() -> bool:
    name = os.path.basename(find_font_file() or "").lower()
    return any(key in name for key in _ASCII_ONLY)


def load_font(size: int):
    from PIL import ImageFont

    path = find_font_file()
    size = max(10, int(size))
    key = (path, size)
    if key not in _font_cache:
        try:
            _font_cache[key] = ImageFont.truetype(path, size) if path else ImageFont.load_default(size=size)
        except Exception:
            _font_cache[key] = ImageFont.load_default()
    return _font_cache[key]


def color_for(index: int):
    return PALETTE[int(index) % len(PALETTE)]


def annotate(img, items, max_side: int = 2000):
    """在副本上画框和标签。items 里每项：box=[x1,y1,x2,y2]（相对传入图片的像素）、label、index（决定颜色）、
    landmarks（可选，[[x,y],...]）。返回 (标注图, 缩放系数)。图太大时先缩小，框和文字大小随之自适应。"""
    import cv2
    from PIL import Image, ImageDraw

    canvas, scale = shrink(img, max_side)
    height, width = canvas.shape[:2]
    thickness = max(2, round(min(height, width) / 320))
    font = load_font(max(14, round(min(height, width) / 36)))
    latin_only = ascii_only_font()
    labels = []
    for item in items:
        x1, y1, x2, y2 = [float(v) * scale for v in item["box"]]
        x1, x2 = max(0, min(x1, width - 1)), max(0, min(x2, width - 1))
        y1, y2 = max(0, min(y1, height - 1)), max(0, min(y2, height - 1))
        color = color_for(int(item.get("index", 0)))
        cv2.rectangle(canvas, (round(x1), round(y1)), (round(x2), round(y2)), color, thickness)
        points = item.get("landmarks")
        if points:
            pts = np.array([[round(float(x) * scale), round(float(y) * scale)] for x, y in points], dtype=np.int32)
            cv2.polylines(canvas, [pts.reshape(-1, 1, 2)], False, color, max(1, thickness // 2))
            for px, py in pts:
                cv2.circle(canvas, (int(px), int(py)), max(2, thickness), color, -1)
        label = str(item.get("label", ""))
        if label and latin_only and not label.isascii():
            label = f"#{int(item.get('index', 0)) + 1}"
        labels.append((x1, y1, label, color))
    if labels:
        pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
        draw = ImageDraw.Draw(pil)
        for x1, y1, label, color in labels:
            if not label:
                continue
            left, top, right, bottom = draw.textbbox((0, 0), label, font=font)
            pad = max(3, thickness)
            box_w, box_h = right - left, bottom - top
            tx, ty = x1 + pad, y1 - box_h - pad * 2
            if ty < 0:
                ty = y1 + pad
            tx = max(0, min(tx, width - box_w - pad * 2))
            draw.rectangle([tx, ty, tx + box_w + pad * 2, ty + box_h + pad * 2], fill=color)
            draw.text((tx + pad - left, ty + pad - top), label, font=font, fill=(255, 255, 255))
        canvas = cv2.cvtColor(np.asarray(pil), cv2.COLOR_RGB2BGR)
    return canvas, scale


# ── 进度 ──

class Progress:
    """把进度写到 progress.json（先写临时文件再替换），MCP 层定时读取。"""

    def __init__(self, path, base: dict):
        self.path = Path(path) if path else None
        self.base = dict(base or {})
        self.last = None
        self.last_at = 0.0

    def update(self, stage: str | None = None, detail: str | None = None, percent: float | None = None, **extra):
        import time

        state = dict(self.base)
        state.update({"stage": stage, "detail": detail, "percent": None if percent is None else round(max(0.0, min(100.0, float(percent))), 1), "updated_at": utc_now()})
        state.update(extra)
        self.last = state
        # 至少间隔 0.25 秒落一次盘，免得批量任务把时间花在写进度上；带新阶段的更新总是立即写。
        now = time.monotonic()
        if self.path is not None and (stage is not None or now - self.last_at >= 0.25):
            self.last_at = now
            write_json(self.path, state)
        return state
