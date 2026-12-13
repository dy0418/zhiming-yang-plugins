"""文字识别（OCR）：RapidOCR。自带的多语言模型覆盖简繁中文、英文、日文和拉丁语系；其它文字按需加载对应识别模型。"""
from __future__ import annotations

import re
import time
from pathlib import Path

from . import env
from .common import UserError, annotate, display_path, find_font_file, imwrite, imread, kind_of, list_files, utc_now, write_json

# 非自带模型覆盖的文字 → (模型版本, 模型规格, 语言)。取值来自 RapidOCR 3.10.1 的模型路由表。
LANG_MODELS = {
    "korean": ("PPOCRV5", "MOBILE", "KOREAN"),
    "arabic": ("PPOCRV5", "MOBILE", "ARABIC"),
    "cyrillic": ("PPOCRV5", "MOBILE", "CYRILLIC"),
    "thai": ("PPOCRV5", "MOBILE", "TH"),
    "devanagari": ("PPOCRV5", "MOBILE", "DEVANAGARI"),
    "tamil": ("PPOCRV5", "MOBILE", "TA"),
    "telugu": ("PPOCRV5", "MOBILE", "TE"),
    "greek": ("PPOCRV5", "MOBILE", "EL"),
    "slavic": ("PPOCRV5", "MOBILE", "ESLAV"),
    "georgian": ("PPOCRV4", "MOBILE", "KA"),
}
# 常见写法 → 上表的键；中英日和拉丁语系用自带模型，不需要单独的语言模型。
LANG_ALIASES = {
    "ko": "korean", "kor": "korean", "ar": "arabic", "ru": "cyrillic", "bg": "cyrillic", "uk": "cyrillic", "rs": "cyrillic",
    "th": "thai", "hi": "devanagari", "mr": "devanagari", "ne": "devanagari", "ta": "tamil", "te": "telugu",
    "el": "greek", "eslav": "slavic", "pl": "slavic", "cs": "slavic", "hr": "slavic", "ka": "georgian",
}
BUNDLED_LABEL = "简体中文、繁体中文、英文、日文、拉丁语系（法德西葡越等）"
_engines: dict = {}


def _lang_params(lang: str) -> tuple[dict, str]:
    """返回 (RapidOCR 参数, 语言说明)。空值用自带的多语言模型，不需要下载。"""
    lang = (lang or "").strip().lower()
    if not lang or lang in {"auto", "ch", "zh", "zh-cn", "zh_cn", "zh-tw", "zh_tw", "cht", "chinese_cht", "en", "ja", "jp", "japan", "latin", "vi", "fr", "de", "es", "pt", "it"}:
        return {}, f"自带多语言模型（{BUNDLED_LABEL}）"
    key = LANG_ALIASES.get(lang, lang)
    if key not in LANG_MODELS:
        known = "、".join(sorted(LANG_ALIASES))
        raise UserError(f"不支持的语言代码：{lang}", f"中英日及拉丁语系不传 lang 即可；其它可选：{known}（或 korean、arabic、cyrillic、thai、devanagari、tamil、telugu、greek、slavic、georgian）。")
    from rapidocr import LangRec, ModelType, OCRVersion

    version, model_type, rec = LANG_MODELS[key]
    return (
        {"Rec.ocr_version": OCRVersion[version], "Rec.model_type": ModelType[model_type], "Rec.lang_type": LangRec[rec]},
        f"{LANG_MAPPING_NAME.get(rec, rec)}（首次使用需下载识别模型）",
    )


LANG_MAPPING_NAME = {"KOREAN": "韩文", "ARABIC": "阿拉伯文", "CYRILLIC": "西里尔文（俄语、乌克兰语、保加利亚语等）", "TH": "泰文", "DEVANAGARI": "天城文（印地语、马拉地语、尼泊尔语等）", "TA": "泰米尔文", "TE": "泰卢固文", "EL": "希腊文", "ESLAV": "斯拉夫文（波兰语、捷克语、克罗地亚语等）", "KA": "格鲁吉亚文"}


def _engine(params: dict):
    key = tuple(sorted((k, str(v)) for k, v in params.items()))
    if key not in _engines:
        from rapidocr import RapidOCR

        base = {"Global.log_level": "warning"}
        font = find_font_file()
        if font:
            base["Global.font_path"] = font  # 给它一个本机字体，免得首次运行时联网下载
        _engines[key] = RapidOCR(params={**base, **params})
    return _engines[key]


def _params(args) -> tuple[dict, str]:
    params, label = _lang_params(args.get("lang") or "")
    if args.get("text_score") is not None:
        params["Global.text_score"] = float(args["text_score"])
    if args.get("max_side"):
        params["Global.max_side_len"] = int(args["max_side"])
    if args.get("det_side_len"):
        params["Det.limit_side_len"] = int(args["det_side_len"])
    if args.get("det_limit_type"):
        params["Det.limit_type"] = str(args["det_limit_type"])
    return params, label


def _recognize(engine, img):
    result = engine(img)
    if result is None or result.txts is None or len(result.txts) == 0:
        return [], result
    boxes = result.boxes.tolist() if result.boxes is not None else []
    lines = [
        {
            "text": str(text),
            "score": round(float(score), 4),
            "box": [[round(float(x), 1), round(float(y), 1)] for x, y in box],
        }
        for box, text, score in zip(boxes, result.txts, result.scores)
    ]
    return lines, result


def _one(engine, img, stem: str, out_dir: Path, args) -> dict:
    lines, result = _recognize(engine, img)
    record = {
        "lines": lines,
        "text": "\n".join(line["text"] for line in lines),
        "line_count": len(lines),
        "avg_score": round(sum(line["score"] for line in lines) / len(lines), 4) if lines else None,
        "ms": round(float(result.elapse) * 1000, 1) if result is not None and result.elapse else None,
    }
    if lines and args.get("annotate", True):
        items = []
        for i, line in enumerate(lines):
            xs = [p[0] for p in line["box"]]
            ys = [p[1] for p in line["box"]]
            label = line["text"] if len(line["text"]) <= 16 else line["text"][:15] + "…"
            items.append({"box": [min(xs), min(ys), max(xs), max(ys)], "index": i, "label": label})
        imwrite(out_dir / "annotated" / f"{stem}.jpg", annotate(img, items)[0])
    if args.get("save_text", True):
        target = out_dir / "text" / f"{stem}.txt"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(record["text"] + ("\n" if record["text"] else ""), encoding="utf-8")
    return record


def _parse_pages(spec, total: int) -> list[int]:
    if spec in (None, "", "all"):
        return list(range(1, total + 1))
    text = str(spec)
    if re.fullmatch(r"\s*\d+\s*-\s*\d+\s*", text):
        a, b = (int(v) for v in text.split("-"))
        return list(range(max(1, a), min(total, b) + 1))
    if re.fullmatch(r"[\d,\s]+", text):
        return sorted({int(v) for v in text.replace(",", " ").split() if 1 <= int(v) <= total})
    raise UserError(f"pages 写法不对：{text}", "页码可以写 \"1-3\"、\"1,3,5\" 或留空表示全部。")


def _pdf_pages(path: Path, args):
    env.require("pypdfium2")
    import pypdfium2

    scale = float(args.get("pdf_scale") or 2.0)
    try:
        pdf = pypdfium2.PdfDocument(str(path))
    except Exception as error:
        raise UserError(f"无法打开 PDF：{display_path(path, args.get('workspace'))}", f"{type(error).__name__}: {str(error)[:200]}") from error
    pages = _parse_pages(args.get("pages"), len(pdf))
    limit = int(args.get("max_pages") or 200)
    if len(pages) > limit:
        pages = pages[:limit]
    images = []
    for number in pages:
        page = pdf[number - 1]
        bitmap = page.render(scale=scale)
        pil = bitmap.to_pil().convert("RGB")
        import numpy as np

        images.append((number, np.asarray(pil)[:, :, ::-1].copy()))
        page.close()
    pdf.close()
    return images


def run(args, ctx, progress):
    source = Path(args["source"])
    out_dir = Path(args["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    env.require("rapidocr")
    params, lang_label = _params(args)
    progress.update("初始化 OCR", lang_label)
    try:
        engine = _engine(params)
    except UserError:
        raise
    except Exception as error:
        raise UserError("OCR 引擎初始化失败。", f"{type(error).__name__}: {str(error)[:300]}") from error

    kind = kind_of(source)
    jobs = []  # (标签, 图片路径或数组, 输出文件名主干)
    truncated = None
    if kind == "image":
        jobs.append((source.name, source, source.stem))
    elif kind == "pdf":
        for number, img in _pdf_pages(source, args):
            jobs.append((f"{source.name} 第 {number} 页", img, f"{source.stem}-p{number}"))
    elif kind == "dir":
        limit = min(int(args.get("limit") or 300), 3000)
        files = list_files(source, {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff", ".pdf"}, recursive=bool(args.get("recursive")), limit=limit + 1)
        if len(files) > limit:
            files = files[:limit]
            truncated = limit
        if not files:
            raise UserError(f"文件夹里没有图片或 PDF：{display_path(source, args.get('workspace'))}", "支持 JPG、PNG、BMP、WebP、TIFF、PDF。")
        for path in files:
            if path.suffix.lower() == ".pdf":
                for number, img in _pdf_pages(path, args):
                    jobs.append((f"{path.name} 第 {number} 页", img, f"{path.stem}-p{number}"))
            else:
                jobs.append((path.name, path, path.stem))
    else:
        raise UserError(f"不支持的输入：{display_path(source, args.get('workspace'))}", "source 可以是一张图片、一个 PDF、或一个装图片 / PDF 的文件夹。")

    records = []
    started = time.perf_counter()
    for i, (label, item, stem) in enumerate(jobs, 1):
        progress.update("识别文字", f"{i}/{len(jobs)} {label}", i / len(jobs) * 100)
        records.append(_one(engine, imread(item) if isinstance(item, Path) else item, stem, out_dir, args))
    elapsed = round(time.perf_counter() - started, 2)

    labels = [job[0] for job in jobs]
    all_text = "\n\n".join(f"## {label}\n{rec['text']}" for label, rec in zip(labels, records) if rec["text"])
    (out_dir / "all_text.txt").write_text(all_text, newline="\n", encoding="utf-8")
    scores = [line["score"] for rec in records for line in rec["lines"]]
    pages_with_text = sum(1 for r in records if r["lines"])
    summary = {
        "items": len(records),
        "pages_with_text": pages_with_text,
        "lines": len(scores),
        "chars": sum(len(line["text"]) for rec in records for line in rec["lines"]),
        "avg_score": round(sum(scores) / len(scores), 4) if scores else None,
        "low_confidence_lines": sum(1 for s in scores if s < 0.6),
        "seconds": elapsed,
        "language": lang_label,
        "truncated": truncated,
    }
    data = {
        "source": display_path(source, args.get("workspace")),
        "items": [{"file": label, **rec} for label, rec in zip(labels, records)],
        "text": all_text,
        "summary": summary,
        "annotated_dir": display_path(out_dir / "annotated", args.get("workspace")) if args.get("annotate", True) and pages_with_text else None,
        "text_dir": display_path(out_dir / "text", args.get("workspace")),
        "all_text_file": display_path(out_dir / "all_text.txt", args.get("workspace")),
        "generated_at": utc_now(),
    }
    write_json(out_dir / "result.json", data)
    progress.update(None, None, 100)
    return data
