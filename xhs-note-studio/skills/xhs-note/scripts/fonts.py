#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""xhs-note 可选字体：下载、检查、生成 @font-face。

用法：
  zcode-python fonts.py list [--dir 目录]
  zcode-python fonts.py install [--dir 目录] [--only wenkai,xiaolai,smiley]

只依赖 Python 3.8+ 标准库。三款字体都是 SIL Open Font License 1.1，可以随作品商用：
字体文件不放进插件，第一次用 install 下载到 工作区/xhs-notes/_fonts/（或 --dir 指定的目录）。
没装字体时渲染器会回退到系统字体（楷体、雅黑），风格照样能用，只是手写感弱一些。
退出码：0 正常；2 参数错误；3 有字体没装上。
"""
import argparse
import hashlib
import io
import json
import os
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

FONTS = [
    {"id": "wenkai", "family": "XHS WenKai", "name": "霞鹜文楷", "role": "楷体，手写感的标题和正文",
     "file": "LXGWWenKai-Regular.ttf",
     "url": "https://github.com/lxgw/LxgwWenKai/releases/download/v1.530/LXGWWenKai-Regular.ttf",
     "min_bytes": 20_000_000, "license": "OFL-1.1", "source": "https://github.com/lxgw/LxgwWenKai"},
    {"id": "xiaolai", "family": "XHS Hand", "name": "小赖字体", "role": "手写体，便签、手账、随手记",
     "file": "Xiaolai-Regular.ttf",
     "url": "https://github.com/lxgw/kose-font/releases/download/v3.126/Xiaolai-Regular.ttf",
     "min_bytes": 18_000_000, "license": "OFL-1.1", "source": "https://github.com/lxgw/kose-font"},
    {"id": "smiley", "family": "XHS Display", "name": "得意黑", "role": "标题展示体，大字报封面",
     "file": "SmileySans-Oblique.ttf",
     "url": "https://github.com/atelier-anchor/smiley-sans/releases/download/v2.0.1/smiley-sans-v2.0.1.zip",
     "member": "SmileySans-Oblique.ttf",
     "min_bytes": 1_000_000, "license": "OFL-1.1", "source": "https://github.com/atelier-anchor/smiley-sans"},
]
MANIFEST = "fonts.json"
UA = "xhs-note-studio/0.3 (ZCode plugin; downloads open-licensed fonts for rendering)"


def default_dir():
    root = os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()
    return Path(os.environ.get("XHS_NOTE_FONT_DIR") or Path(root) / "xhs-notes" / "_fonts")


def font_path(font, font_dir):
    return Path(font_dir) / font["file"]


def magic_ok(path):
    """看文件头判断是不是字体文件：TrueType、CFF OpenType 或 WOFF2。"""
    try:
        head = Path(path).read_bytes()[:4]
    except OSError:
        return False
    return head in (b"\x00\x01\x00\x00", b"true", b"OTTO", b"wOF2", b"wOFF")


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def font_status(font_dir):
    """每款字体装没装。返回 [{...font, installed, path, bytes}]。"""
    out = []
    for font in FONTS:
        p = font_path(font, font_dir)
        ok = p.is_file() and p.stat().st_size >= font["min_bytes"] and magic_ok(p)
        item = dict(font, installed=bool(ok), path=str(p))
        if p.is_file():
            item["bytes"] = p.stat().st_size
        out.append(item)
    return out


def fetch(url, timeout):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def install(font_dir, only=None, timeout=120):
    font_dir = Path(font_dir)
    font_dir.mkdir(parents=True, exist_ok=True)
    results = []
    for font in FONTS:
        if only and font["id"] not in only:
            continue
        target = font_path(font, font_dir)
        if target.is_file() and target.stat().st_size >= font["min_bytes"] and magic_ok(target):
            results.append(dict(font, ok=True, path=str(target), bytes=target.stat().st_size, already=True))
            continue
        try:
            if font.get("member"):
                data = _from_zip(font, timeout)
            else:
                data = fetch(font["url"], timeout)
            if len(data) < font["min_bytes"]:
                raise RuntimeError("下载到的文件只有 %d 字节，比预期小" % len(data))
            tmp = target.with_suffix(target.suffix + ".part")
            tmp.write_bytes(data)
            if not magic_ok(tmp):
                tmp.unlink()
                raise RuntimeError("下载到的内容不是字体文件（可能是错误页）")
            tmp.replace(target)
            results.append(dict(font, ok=True, path=str(target), bytes=len(data), already=False))
        except Exception as exc:  # 下载失败不该中断其它字体，原因带回给调用的人
            results.append(dict(font, ok=False, error=str(exc)))
    done = [r for r in results if r["ok"]]
    manifest = font_dir / MANIFEST
    keep = {}
    if manifest.is_file():
        try:
            keep = {k: v for k, v in json.loads(manifest.read_text(encoding="utf-8")).items() if k in {f["id"] for f in FONTS}}
        except (OSError, ValueError):
            keep = {}
    for r in done:
        keep[r["id"]] = {"family": r["family"], "name": r["name"], "file": Path(r["path"]).name,
                         "bytes": r["bytes"], "license": r["license"], "source": r["source"],
                         "sha256": sha256(r["path"]), "installedAt": time.strftime("%Y-%m-%dT%H:%M:%S")}
    installed_ids = {r["id"] for r in done}
    keep = {k: v for k, v in keep.items() if k in installed_ids and font_path(next(f for f in FONTS if f["id"] == k), font_dir).is_file()}
    manifest.write_text(json.dumps(keep, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return results


def _from_zip(font, timeout):
    """得意黑只提供 zip：下载到内存，取出 member 指定的那个文件（找不到就取同名的 .otf）。"""
    data = fetch(font["url"], timeout)
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        names = zf.namelist()
        want = font["member"].lower()
        hit = [n for n in names if n.lower().endswith("/" + want) or n.lower() == want]
        if not hit:
            alt = want.rsplit(".", 1)[0] + ".otf"
            hit = [n for n in names if n.lower().endswith("/" + alt) or n.lower() == alt]
        if not hit:
            raise RuntimeError("压缩包里没有 %s，只有：%s" % (font["member"], "、".join(names[:8])))
        return zf.read(hit[0])


def font_css(font_dir):
    """给渲染器用：已装字体的 @font-face，以及没装的字体 id。"""
    css, missing = [], []
    for item in font_status(font_dir):
        if item["installed"]:
            url = Path(item["path"]).resolve().as_uri()
            css.append("@font-face{font-family:'%s';src:url('%s') format('truetype');font-display:block}"
                       % (item["family"], url))
        else:
            missing.append(item["id"])
    return "\n".join(css), missing


def main(argv=None):
    try:
        sys.stdout.reconfigure(errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="xhs-note 的可选字体：查看、下载")
    ap.add_argument("command", nargs="?", default="list", choices=["list", "install"])
    ap.add_argument("--dir", help="字体目录，默认 工作区/xhs-notes/_fonts")
    ap.add_argument("--only", help="只处理这几款：wenkai,xiaolai,smiley")
    ap.add_argument("--timeout", type=int, default=120, help="每个下载的最长等待秒数")
    args = ap.parse_args(argv)
    font_dir = Path(args.dir).resolve() if args.dir else default_dir()
    known = [f["id"] for f in FONTS]
    only = None
    if args.only:
        only = [x.strip() for x in args.only.split(",") if x.strip()]
        for x in only:
            if x not in known:
                print(json.dumps({"ok": False, "error": "--only 里没有 %s，可选：%s" % (x, "、".join(known))}, ensure_ascii=False))
                return 2
    if args.command == "list":
        rows = font_status(font_dir)
        print(json.dumps({"dir": str(font_dir), "installed": [r["id"] for r in rows if r["installed"]],
                          "missing": [r["id"] for r in rows if not r["installed"]],
                          "fonts": [{"id": r["id"], "name": r["name"], "family": r["family"], "role": r["role"],
                                     "installed": r["installed"], "bytes": r.get("bytes"), "license": r["license"]} for r in rows]},
                         ensure_ascii=False, indent=2))
        return 0
    results = install(font_dir, only, args.timeout)
    print(json.dumps({"dir": str(font_dir),
                      "installed": [{"id": r["id"], "name": r["name"], "bytes": r.get("bytes"), "already": r.get("already", False)} for r in results if r["ok"]],
                      "failed": [{"id": r["id"], "name": r["name"], "error": r["error"]} for r in results if not r["ok"]]},
                     ensure_ascii=False, indent=2))
    return 3 if any(not r["ok"] for r in results) else 0


if __name__ == "__main__":
    sys.exit(main())
