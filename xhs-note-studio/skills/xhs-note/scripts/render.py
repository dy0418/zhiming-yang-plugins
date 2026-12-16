#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""xhs-note 渲染器：把 deck.json 渲染成 1242×1660 的小红书图文 PNG，并给出检测报告。

用法：
  zcode-python render.py <deck.json> [--out 输出目录] [--scale 1|2] [--only 1,3,5]
                        [--browser 浏览器路径] [--keep-build]

只依赖 Python 3.8+ 标准库，外加本机任一 Chromium 内核浏览器（Chrome / Edge / Chromium）。
标准输出是一个 JSON 报告，同一份报告也会写进 <输出目录>/report.json（终端乱码时读它）。
退出码：0 = 全部页面出图（仍可能有告警，看报告）；2 = deck 写错或环境缺浏览器；3 = 有页面渲染失败。
"""
import argparse
import glob
import html
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parent / "assets"
W, H = 1242, 1660                      # 小红书 3:4 的推荐尺寸
TYPE_LABEL = {"cover": "封面", "content": "内页", "end": "结尾"}
# 每种页面能用的版式，和 plan、lint 共用 assets/layouts.json 这一份。封面和内页的新版式换的是骨架（大字报、备忘录、对话……），不只是配色。
LAYOUTS = {"cover": (), "content": (), "end": ()}
SPARSE_LAYOUTS = ()
# 用到可选字体的字体族：缺字体时提醒一次
OPTIONAL_FONT_FAMILIES = {"hand": "xiaolai", "kai": "wenkai", "display": "smiley"}
# 发布前建议自查的词在 assets/lint-rules.json 的 banned 里（和 lint 共用），见 load_banned()。只是提醒，是否保留由作者判断。


class DeckError(Exception):
    """deck.json 写错了，或环境不满足；消息直接给修改的人看。"""


# ---------------------------------------------------------------- 读文件
def load_json(path, what):
    try:
        raw = Path(path).read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise DeckError("无法读取%s：%s" % (what, exc))
    try:
        return json.loads(raw)
    except ValueError as exc:
        raise DeckError("%s 不是合法 JSON：%s（注意：不能有注释和多余的逗号）" % (what, exc))


def load_assets():
    try:
        return {name: (ASSETS / name).read_text(encoding="utf-8") for name in ("template.html", "card.css", "card.js")}
    except OSError as exc:
        raise DeckError("模板文件缺失：%s" % exc)


def load_layouts():
    """版式清单（assets/layouts.json）。读不了就用内置的一份，保证渲染器自己也能跑。"""
    fallback = {
        "cover": ["big-title", "photo", "split", "grid", "poster", "number", "headline", "split-title", "sticky", "note", "chat"],
        "content": ["points", "cards", "steps", "compare", "quote", "photo-text", "text",
                    "table", "stats", "checklist", "clip", "timeline", "callout", "note", "chat"],
        "end": ["end", "end-note"],
        "sparse": ["quote", "photo-text", "callout", "stats", "chat", "clip", "timeline"],
    }
    try:
        data = load_json(ASSETS / "layouts.json", "layouts.json")
        out = {k: tuple(data[k]) for k in ("cover", "content", "end")}
        if not all(out.values()):
            raise ValueError("版式清单不能为空")
        return out, tuple(data.get("sparse", fallback["sparse"]))
    except (DeckError, KeyError, TypeError, ValueError):
        return {k: tuple(v) for k, v in fallback.items() if k != "sparse"}, tuple(fallback["sparse"])


LAYOUTS, SPARSE_LAYOUTS = load_layouts()


def load_banned():
    """合规自查词，和 lint 共用 assets/lint-rules.json 里的 banned（[类别, 词]）。"""
    data = load_json(ASSETS / "lint-rules.json", "lint-rules.json")
    rows = data.get("banned") if isinstance(data, dict) else None
    if not isinstance(rows, list) or not rows:
        raise DeckError("lint-rules.json 里的 banned 不能为空")
    out = []
    for row in rows:
        if isinstance(row, list) and len(row) == 2 and all(isinstance(x, str) and x.strip() for x in row):
            out.append((row[0], row[1]))
    if not out:
        raise DeckError("lint-rules.json 里的 banned 格式不对，每项应是 [类别, 词]")
    return out


def load_fonts():
    """可选字体的 @font-face（fonts.py 负责下载）。fonts.py 不在或读不了时当作没装，不影响渲染。"""
    try:
        spec = importlib.util.spec_from_file_location("xhs_fonts", HERE / "fonts.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod.font_css(mod.default_dir())
    except Exception:
        return "", sorted(OPTIONAL_FONT_FAMILIES.values())


# ---------------------------------------------------------------- 风格
def merge_style(base, override):
    """把 override 叠在 base 上；palette / font 两项按字段合并，其余整体替换。"""
    out = dict(base)
    for key, val in override.items():
        if key in ("palette", "font") and isinstance(val, dict) and isinstance(out.get(key), dict):
            out[key] = dict(out[key], **val)
        else:
            out[key] = val
    return out


def resolve_style(spec, lib, where):
    styles = {s["id"]: s for s in lib["styles"]}
    if spec is None or spec == "":
        spec = "cream"
    if isinstance(spec, str):
        if spec not in styles:
            raise DeckError("%s的风格 %r 不存在，内置风格：%s" % (where, spec, "、".join(styles)))
        return merge_style(lib["defaults"], styles[spec])
    if isinstance(spec, dict):
        base_id = spec.get("base") or "cream"
        if base_id not in styles:
            raise DeckError("%s的风格 base %r 不存在，内置风格：%s" % (where, base_id, "、".join(styles)))
        return merge_style(merge_style(lib["defaults"], styles[base_id]), {k: v for k, v in spec.items() if k != "base"})
    raise DeckError("%s的 style 只能是风格 id（字符串）或带覆盖项的对象" % where)


# ---------------------------------------------------------------- 校验与整理
def page_type(page, i):
    layout = page.get("layout")
    if page.get("type"):
        t = page["type"]
        if t not in LAYOUTS:
            raise DeckError("第 %d 页的 type %r 无效，只能是 %s" % (i + 1, t, "、".join(LAYOUTS)))
        if layout and layout not in LAYOUTS[t]:
            raise DeckError("第 %d 页：版式 %r 不能用于%s页，可用：%s"
                            % (i + 1, layout, TYPE_LABEL[t], "、".join(LAYOUTS[t])))
        return t, layout or ("big-title" if t == "cover" else "end" if t == "end" else "points")
    hits = [t for t, names in LAYOUTS.items() if layout in names]
    if len(hits) == 1:
        return hits[0], layout
    if len(hits) > 1:
        raise DeckError("第 %d 页：版式 %r 既能做封面也能做内页，请写明 type（cover 或 content）" % (i + 1, layout))
    raise DeckError("第 %d 页缺少 type（cover / content / end），或 layout %r 无效" % (i + 1, layout))


def to_url(src, base_dir):
    s = str(src).strip()
    if re.match(r"^(https?:|data:|file:)", s, re.I):
        return s, None
    p = Path(s)
    if not p.is_absolute():
        p = base_dir / p
    p = p.resolve()
    return p.as_uri(), (None if p.is_file() else p)


def normalize_images(deck, base_dir, nums=None):
    """把相对路径转成 file:// 地址；返回不存在的本地图片。"""
    missing = []
    nums = nums or list(range(1, len(deck["pages"]) + 1))
    for i, page in enumerate(deck["pages"]):
        specs = []
        if page.get("image") is not None:
            specs.append(("image", page["image"]))
        specs += [("images", s, k) for k, s in enumerate(page.get("images") or [])]
        for spec in specs:
            url, miss = to_url(spec[1].get("src", "") if isinstance(spec[1], dict) else spec[1], base_dir)
            if isinstance(spec[1], dict):
                spec[1]["src"] = url
            elif len(spec) == 3:
                page["images"][spec[2]] = url
            else:
                page[spec[0]] = url
            if miss:
                missing.append({"page": nums[i], "path": str(miss)})
    return missing


def all_text(value):
    """递归取出 deck 里所有字符串，供敏感词扫描。"""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            for s in all_text(v):
                yield s
    elif isinstance(value, list):
        for v in value:
            for s in all_text(v):
                yield s


def scan_banned(deck, banned, nums=None):
    hits, seen = [], set()
    nums = nums or list(range(1, len(deck["pages"]) + 1))
    copy = deck.get("copy") or {}
    zones = [("文案标题", copy.get("titles") or copy.get("title")), ("文案正文", copy.get("body")),
             ("话题标签", copy.get("tags")), ("置顶评论", copy.get("pin"))]
    zones += [("备选封面 %s" % n if isinstance(n, str) else "第 %d 页" % n,
               {k: v for k, v in p.items() if k not in ("image", "images", "style")})
              for n, p in zip(nums, deck["pages"])]
    for where, value in zones:
        text = "\n".join(all_text(value)).lower()
        for kind, word in banned:
            if word.lower() in text and (where, word) not in seen:
                seen.add((where, word))
                hits.append({"kind": kind, "word": word, "where": where})
    return hits


def safe_name(s, fallback):
    s = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", str(s or "")).strip(" ._")
    return s[:24] or fallback


# ---------------------------------------------------------------- 渲染
def candidate_browsers():
    out, env = [], os.environ
    if sys.platform == "win32":
        if env.get("LOCALAPPDATA"):
            la = Path(env["LOCALAPPDATA"])
            out += [la / p for p in ("Google/Chrome/Application/chrome.exe", "Chromium/Application/chrome.exe",
                                     "Microsoft/Edge/Application/msedge.exe")]
        for var in ("ProgramFiles", "ProgramFiles(x86)"):
            if env.get(var):
                out += [Path(env[var]) / p for p in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe",
                                                     "Chromium/Application/chrome.exe")]
    elif sys.platform == "darwin":
        apps = [("Google Chrome", "Google Chrome"), ("Microsoft Edge", "Microsoft Edge"),
                ("Chromium", "Chromium"), ("Brave Browser", "Brave Browser")]
        out += [root / name / "Contents/MacOS" / exe for root in (Path("/Applications"), Path.home() / "Applications")
                for name, exe in apps]
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"):
        found = shutil.which(name)
        if found:
            out.append(Path(found))
    return [p for p in out if p.is_file()]


def find_browser(explicit):
    for cand in (explicit, os.environ.get("XHS_BROWSER")):
        if cand:
            p = Path(cand)
            if p.is_file():
                return p
            if explicit:
                raise DeckError("--browser 指定的文件不存在：%s" % explicit)
    found = candidate_browsers()
    if not found:
        raise DeckError("没有找到 Chromium 内核浏览器。请安装 Chrome 或 Edge，或用 --browser 指定浏览器可执行文件的路径。")
    return found[0]


def render_page(browser, url, png, profile, scale, timeout):
    args = [str(browser), "--headless", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
            "--no-default-browser-check", "--disable-extensions", "--disable-background-networking",
            "--mute-audio", "--user-data-dir=" + profile, "--window-size=%d,%d" % (W, H),
            "--force-device-scale-factor=%s" % scale, "--virtual-time-budget=5000",
            "--screenshot=" + str(png), "--dump-dom", url]
    try:
        proc = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    except subprocess.TimeoutExpired:
        return None, "浏览器超时未响应"
    except OSError as exc:
        return None, "无法启动浏览器：%s" % exc
    out = proc.stdout.decode("utf-8", "replace")
    m = re.search(r'data-ready="1"[^>]*data-fit="([^"]*)"|data-fit="([^"]*)"[^>]*data-ready="1"', out)
    if not m:
        tail = re.sub(r"\s+", " ", proc.stderr.decode("utf-8", "replace"))[-300:]
        return None, "页面没有渲染完成（浏览器返回码 %s）%s" % (proc.returncode, ("：" + tail) if tail else "")
    return json.loads(html.unescape(m.group(1) or m.group(2))), None


def remove_dir(path, tries=4):
    """浏览器的主进程退出后，子进程可能还占着文件，所以删不掉时稍等再试。"""
    for attempt in range(tries):
        shutil.rmtree(path, ignore_errors=True)
        if not os.path.isdir(path):
            return True
        time.sleep(0.4 * (attempt + 1))
    return False


def sweep_profiles():
    """清掉一小时前的浏览器临时配置目录（上次运行异常中断留下的）。"""
    cutoff = time.time() - 3600
    for old in glob.glob(os.path.join(tempfile.gettempdir(), "xhs-note-chrome-*")):
        try:
            if os.path.getmtime(old) < cutoff:
                shutil.rmtree(old, ignore_errors=True)
        except OSError:
            pass


def build_html(assets, payload, font_css=""):
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    return (assets["template.html"].replace("/*__CARD_CSS__*/", (font_css + "\n" if font_css else "") + assets["card.css"])
            .replace("/*__CARD_JS__*/", assets["card.js"])
            .replace("/*__PAGE_DATA__*/", data))


# ---------------------------------------------------------------- 附属产物
def write_copy(deck, out_dir, n_images):
    c = deck.get("copy") or {}
    notes = []
    raw_titles = c.get("titles") if c.get("titles") is not None else ([c.get("title")] if c.get("title") else [])
    titles = [str(t).strip() for t in raw_titles if str(t).strip()]
    body = str(c.get("body") or "").strip()
    tags = list(dict.fromkeys(str(t).strip().lstrip("#") for t in (c.get("tags") or []) if str(t).strip()))
    pin = str(c.get("pin") or "").strip()
    if not titles:
        notes.append("文案缺少标题（copy.title 或 copy.titles）")
    elif len(titles[0]) > 20:
        notes.append("首选标题 %d 字，超过小红书 20 字上限，会被截断" % len(titles[0]))
    if not body:
        notes.append("文案缺少正文（copy.body）")
    elif len(body) > 1000:
        notes.append("正文 %d 字，超过小红书 1000 字上限" % len(body))
    if not tags:
        notes.append("文案缺少话题标签（copy.tags）")
    elif len(tags) > 10:
        notes.append("话题标签 %d 个，建议控制在 10 个以内" % len(tags))
    if c:
        lines = ["# 小红书文案｜%s" % (deck.get("meta", {}).get("title") or ""), "",
                 "> 配图 %d 张在 `images/`，按文件名顺序上传。" % n_images, ""]
        if titles:
            lines += ["## 标题（%d 字）" % len(titles[0])] + ["%d. %s" % (i + 1, t) for i, t in enumerate(titles)] + [""]
        if body:
            lines += ["## 正文（%d 字）" % len(body), body, ""]
        if tags:
            lines += ["## 话题标签（%d 个）" % len(tags), " ".join("#" + t for t in tags), ""]
        if pin:
            lines += ["## 置顶评论（可选）", pin, ""]
        (out_dir / "文案.md").write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    return notes, bool(c)


PREVIEW = """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>预览</title>
<style>
body{margin:0;padding:32px;background:#1c1c1e;color:#ddd;font:14px/1.5 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
h1{font-size:16px;font-weight:600;margin:0 0 8px}h2{font-size:13px;font-weight:600;color:#aaa;margin:28px 0 14px}
.grid{display:flex;flex-wrap:wrap;gap:24px}
figure{margin:0;width:310px}img{display:block;width:100%;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,.4)}
figcaption{margin-top:8px;color:#999;font-size:12px}
</style></head><body><h1>__TITLE__</h1><h2>正文配图 · 按文件名顺序上传</h2><div class="grid">__CARDS__</div>__ALT__</body></html>"""


def write_preview(out_dir, items, alt_items, title):
    def grid(captions):
        return "\n".join(
            '<figure><a href="%s" target="_blank"><img src="%s" alt=""></a><figcaption>%s</figcaption></figure>'
            % (html.escape(rel), html.escape(rel), html.escape(cap)) for rel, cap in captions)
    alt = ""
    if alt_items:
        alt = '<h2>备选封面 · 任选一张替换第 1 张</h2><div class="grid">%s</div>' % grid(alt_items)
    doc = (PREVIEW.replace("__TITLE__", html.escape(title)).replace("__CARDS__", grid(items))
           .replace("__ALT__", alt))
    (out_dir / "preview.html").write_text(doc, encoding="utf-8")


# ---------------------------------------------------------------- 主流程
def parse_only(text, main_total, alt_count):
    """--only 接受正文页码（与文件名一致，如 1,3 或 2-4）和备选封面的字母（B、C）。"""
    if not text:
        return list(range(1, main_total + 1)) + [c for c in "BCDEFGH"[:alt_count]]
    picked = []
    for part in re.split(r"[,\s，、]+", text.strip()):
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            if not (a.strip().isdigit() and b.strip().isdigit()):
                raise DeckError("--only 的格式应为 1,3,5 或 2-4")
            picked += list(range(int(a), int(b) + 1))
        elif part.isdigit():
            picked.append(int(part))
        elif len(part) == 1 and part.upper() in "BCDEFGH"[:alt_count]:
            picked.append(part.upper())
        else:
            raise DeckError("--only 应为正文页码（如 1,3 或 2-4）或备选封面字母（如 B）")
    picked = sorted(set(p for p in picked if isinstance(p, str) or 1 <= p <= main_total),
                    key=lambda p: (isinstance(p, str), str(p)))
    if not picked:
        raise DeckError("--only 里没有有效的页码")
    return picked


def run(args):
    if not 0.5 <= args.scale <= 3:
        raise DeckError("--scale 应在 0.5 到 3 之间")
    deck_path = Path(args.deck).resolve()
    deck = load_json(deck_path, "deck")
    if not isinstance(deck, dict):
        raise DeckError("deck 最外层必须是一个对象")
    pages = deck.get("pages")
    if not isinstance(pages, list) or not pages:
        raise DeckError("deck.pages 必须是非空数组")
    if any(not isinstance(p, dict) for p in pages):
        raise DeckError("deck.pages 的每一项都必须是对象")
    lib = load_json(ASSETS / "styles.json", "styles.json")
    for i, page in enumerate(pages):
        page["_type"], page["_layout"] = page_type(page, i)
    styles = [resolve_style(p.get("style", (deck.get("meta") or {}).get("style")), lib, "第 %d 页" % (i + 1))
              for i, p in enumerate(pages)]

    out_dir = Path(args.out).resolve() if args.out else deck_path.parent
    images_dir, build_dir = out_dir / "images", out_dir / "_build"
    alt_dir = images_dir / "备选封面"
    images_dir.mkdir(parents=True, exist_ok=True)
    build_dir.mkdir(parents=True, exist_ok=True)
    # 备选封面（"alt": true）不占页码、不进上传序列，单独放在 images/备选封面/
    alts = [bool(p.get("alt")) and p["_type"] == "cover" for p in pages]
    if any(p.get("alt") and not a for a, p in zip(alts, pages)):
        raise DeckError('"alt": true 只能用在封面页上')
    main_total = alts.count(False)
    nums, cnt, spares = [], 0, iter("BCDEFGH")             # 每页对外显示的编号：正文页码或备选字母
    for a in alts:
        if a:
            nums.append(next(spares, "Z"))
        else:
            cnt += 1
            nums.append(cnt)
    selected = parse_only(args.only, main_total, alts.count(True))
    if len(selected) == main_total + alts.count(True):      # 整套重渲染时清掉上一版多出来的页
        for old in images_dir.glob("*.png"):
            if re.match(r"^\d{2}-.+\.png$", old.name):
                old.unlink()
        for old in alt_dir.glob("*.png") if alt_dir.is_dir() else []:
            old.unlink()

    missing = normalize_images(deck, deck_path.parent, nums)
    assets = load_assets()
    font_css, missing_fonts = load_fonts()
    browser = find_browser(args.browser)
    sweep_profiles()
    profile = tempfile.mkdtemp(prefix="xhs-note-chrome-")
    files = [                                                  # 每一页的输出位置，先算好，预览页按实际存在的文件来列
        "images/备选封面/%s-%s.png" % (nums[i], safe_name(p.get("name"), "封面")) if alts[i] else
        "images/%02d-%s.png" % (nums[i], safe_name(p.get("name"), TYPE_LABEL[p["_type"]]))
        for i, p in enumerate(pages)]
    order = 0
    entries, failed = [], []
    try:
        for i, page in enumerate(pages):
            num, rel = nums[i], files[i]
            if not alts[i] and page["_type"] == "content":
                order += 1
            if num not in selected:
                continue
            if alts[i]:
                alt_dir.mkdir(parents=True, exist_ok=True)
            html_path, png = build_dir / ("p%02d.html" % (i + 1)), out_dir / rel
            payload = {"deck": {"meta": deck.get("meta") or {}}, "style": styles[i], "page": page,
                       "index": (num - 1) if not alts[i] else 0, "total": main_total, "order": order}
            html_path.write_text(build_html(assets, payload, font_css), encoding="utf-8")
            fit, err = render_page(browser, html_path.resolve().as_uri(), png, profile, args.scale, 60)
            entry = {"n": num, "file": rel, "type": page["_type"], "layout": page["_layout"],
                     "k": None, "fill": None, "title": None, "overflow": False, "hx": [], "orphans": [], "broken": []}
            if alts[i]:
                entry["alt"] = True
            if err or not png.is_file():
                failed.append(num)
                entry["error"] = err or "没有生成图片"
            else:
                entry.update({k: fit.get(k) for k in ("k", "fill", "title", "overflow", "hx", "orphans", "broken")})
            entries.append(entry)
    finally:
        remove_dir(profile)
    if not args.keep_build and not failed:
        shutil.rmtree(build_dir, ignore_errors=True)

    copy_notes, has_copy = write_copy(deck, out_dir, main_total)
    on_disk = [i for i in range(len(pages)) if (out_dir / files[i]).is_file()]
    write_preview(out_dir,
                  [(files[i], "%02d %s · %s" % (nums[i], TYPE_LABEL[pages[i]["_type"]], pages[i]["_layout"]))
                   for i in on_disk if not alts[i]],
                  [(files[i], "备选 %s · %s" % (nums[i], pages[i]["_layout"])) for i in on_disk if alts[i]],
                  (deck.get("meta") or {}).get("title") or deck_path.stem)
    warnings, suggestions = [], []
    for m in missing:
        warnings.append("%s的图片不存在：%s" % ("备选封面 %s" % m["page"] if isinstance(m["page"], str) else "第 %d 页" % m["page"], m["path"]))
    for e in entries:
        n, k = e["n"], e["k"] or 1
        at = "备选封面 %s" % n if e.get("alt") else "第 %d 页" % n
        if "error" in e:
            warnings.append("%s渲染失败：%s" % (at, e["error"]))
        elif e["overflow"]:
            warnings.append("%s内容超出画面，请删减文字" % at)
        elif k < 0.85:
            warnings.append("%s字号缩到 %d%%，建议删减文字" % (at, round(k * 100)))
        if e["hx"]:
            warnings.append("%s有文字超出宽度（%s），请缩短标题或加换行" % (at, "、".join(e["hx"])))
        if e.get("orphans"):
            suggestions.append("%s有孤字行（%s）：自动换行把词切开了，最后一行只剩一两个字。在词与词之间加 \\n 手动断行"
                               % (at, "、".join(e["orphans"])))
        if e["broken"]:
            warnings.append("%s有 %d 张图片加载失败，检查路径" % (at, len(e["broken"])))
        if "error" not in e and e["type"] == "content" and e["layout"] not in SPARSE_LAYOUTS and (e["fill"] or 0) < 0.55:
            suggestions.append("%s内容偏少（只占版心 %d%%），可补充要点或与相邻页合并" % (at, round(e["fill"] * 100)))
    compliance = scan_banned(deck, load_banned(), nums)
    if compliance:
        suggestions.append("发布前建议自查这些词：" + "、".join(
            "%s（%s，%s）" % (h["word"], h["kind"], h["where"]) for h in compliance))
    suggestions += copy_notes
    used_fams = {v for s in styles for v in ((s.get("font") or {}).get("title"), (s.get("font") or {}).get("body")) if v}
    lack = sorted({OPTIONAL_FONT_FAMILIES[f] for f in used_fams if f in OPTIONAL_FONT_FAMILIES and OPTIONAL_FONT_FAMILIES[f] in missing_fonts})
    if lack:
        suggestions.append("这套笔记用到了手写体或展示体，但本机没装可选字体（缺：%s），现在显示的是系统回退字体。"
                           "运行 zcode-python scripts/fonts.py install 装上后重新渲染，手写感才出得来" % "、".join(lack))
    report = {
        "ok": not failed, "clean": not failed and not warnings and not suggestions,
        "deck": str(deck_path), "out": str(out_dir), "images": str(images_dir), "browser": str(browser),
        "count": main_total, "alts": [nums[i] for i in range(len(pages)) if alts[i]],
        "rendered": [e["n"] for e in entries],
        "failed": failed, "pages": entries,
        "warnings": warnings, "suggestions": suggestions, "compliance": compliance,
        "fonts": {"missing": missing_fonts},
        "copy": "文案.md" if has_copy else None, "preview": "preview.html",
    }
    (out_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main(argv=None):
    try:
        sys.stdout.reconfigure(errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="把 xhs-note 的 deck.json 渲染成小红书图文 PNG")
    ap.add_argument("deck", help="deck.json 路径")
    ap.add_argument("--out", help="输出目录，默认与 deck.json 同级")
    ap.add_argument("--scale", type=float, default=1.0, help="清晰度倍率，1 = 1242×1660（默认），2 = 2484×3320")
    ap.add_argument("--only", help="只渲染这些页，如 1,3 或 2-4（1 起，含封面）")
    ap.add_argument("--browser", help="浏览器可执行文件路径")
    ap.add_argument("--keep-build", action="store_true", help="保留每页的中间 HTML，便于排查")
    args = ap.parse_args(argv)
    try:
        report = run(args)
    except DeckError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        return 2
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 3 if report["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
